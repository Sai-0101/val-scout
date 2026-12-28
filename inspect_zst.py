import io
import json
import os
import sys
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

DEFAULT_DATA_DIR = Path(__file__).resolve().parent.parent / "stl-hackathon-2026-grid-starter"
DATA_DIR = Path(os.environ.get("STL_DATA_DIR") or DEFAULT_DATA_DIR)
VAL_DIR = DATA_DIR / "val"
MAX_LINES = 6000


def detect_zstd_backend() -> str:
    try:
        from compression import zstd  # noqa: F401  (Python 3.14+ stdlib)
        return "compression.zstd (stdlib)"
    except ImportError:
        try:
            import zstandard  # noqa: F401
            return "zstandard (pip)"
        except ImportError:
            return "MISSING"


@contextmanager
def open_zst_text(path: Path):
    try:
        from compression import zstd
    except ImportError:
        import zstandard
        with open(path, "rb") as raw:
            with zstandard.ZstdDecompressor().stream_reader(raw) as reader:
                with io.TextIOWrapper(reader, encoding="utf-8") as text:
                    yield text
    else:
        with zstd.open(path, "rt", encoding="utf-8") as text:
            yield text


def trim(obj, depth: int = 0, max_depth: int = 4):
    """Shrink nested JSON objects so sample output stays readable."""
    if depth >= max_depth:
        if isinstance(obj, dict):
            return f"<dict keys={list(obj.keys())[:10]}>"
        if isinstance(obj, list):
            return f"<list len={len(obj)}>"
        return obj
    if isinstance(obj, dict):
        return {k: trim(v, depth + 1, max_depth) for k, v in list(obj.items())[:14]}
    if isinstance(obj, list):
        return [trim(v, depth + 1, max_depth) for v in obj[:2]]
    if isinstance(obj, str) and len(obj) > 80:
        return obj[:77] + "..."
    return obj


def collect_inventory_names(obj, names: set[str]) -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in {"inventory", "weapons", "items", "loadout"} and isinstance(v, (dict, list)):
                extract_names(v, names)
            else:
                collect_inventory_names(v, names)
    elif isinstance(obj, list):
        for item in obj:
            collect_inventory_names(item, names)


def extract_names(node, names: set[str]) -> None:
    if isinstance(node, dict):
        if "name" in node and isinstance(node["name"], str):
            names.add(node["name"])
        for v in node.values():
            extract_names(v, names)
    elif isinstance(node, list):
        for item in node:
            extract_names(item, names)


def find_sample_player(state_obj) -> dict | None:
    if not isinstance(state_obj, dict):
        return None
    games = state_obj.get("games") or []
    for g in games:
        for t in g.get("teams") or []:
            players = t.get("players") or []
            if players:
                return players[0]
    return None


def main() -> None:
    backend = detect_zstd_backend()
    print(f"Python: {sys.version.split()[0]}")
    print(f"Zstd backend: {backend}")
    print(f"VAL_DIR: {VAL_DIR} (exists={VAL_DIR.exists()})")

    if backend == "MISSING":
        print("Install fallback with: pip install zstandard")
        return
    if not VAL_DIR.exists():
        print("VAL_DIR not found. Set $env:STL_DATA_DIR first.")
        return

    all_zst = sorted(VAL_DIR.rglob("*.zst"))
    event_zst = [p for p in all_zst if "events_" in p.name]
    print(f"Found {len(all_zst)} total .zst files ({len(event_zst)} matching events_*)")

    if not all_zst:
        print("No .zst files inside VAL_DIR yet (check git sparse-checkout or repo contents).")
        return

    sample_file = event_zst[0] if event_zst else all_zst[0]
    print(f"Inspecting: {sample_file.relative_to(DATA_DIR)} ({sample_file.stat().st_size / 1024:.1f} KB)")

    first_keys = None
    event_types: Counter[str] = Counter()
    rollback_hits: Counter[str] = Counter()
    kill_sample = None
    ability_sample = None
    round_end_sample = None
    player_sample = None
    player_series_id = None
    item_names: set[str] = set()
    lines_read = 0

    with open_zst_text(sample_file) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            lines_read += 1
            rec = json.loads(line)

            if first_keys is None:
                first_keys = list(rec.keys())

            # Handle both batch wrapper ({"events": [...]}) and single-event lines
            events = rec.get("events") if isinstance(rec.get("events"), list) else [rec]
            for ev in events:
                if not isinstance(ev, dict):
                    continue
                etype = str(ev.get("type", "<no-type>"))
                event_types[etype] += 1

                if "!" in etype or "rollback" in etype.lower() or ev.get("action") == "rollback":
                    rollback_hits[etype] += 1

                low = etype.lower()
                if kill_sample is None and "killed-player" in low:
                    kill_sample = ev
                if ability_sample is None and "ability" in low:
                    ability_sample = ev
                if round_end_sample is None and ("ended-round" in low or "won-round" in low):
                    round_end_sample = ev

                # Look for full seriesState snapshots (on event or wrapper)
                for candidate in (ev.get("seriesState"), rec.get("seriesState")):
                    if isinstance(candidate, dict):
                        if player_sample is None:
                            found = find_sample_player(candidate)
                            if found and any(k in found for k in ("inventory", "weapons", "items", "kills")):
                                player_sample = found
                                player_series_id = candidate.get("id")
                        collect_inventory_names(candidate, item_names)

            # Fallback: check state embedded in target/actor on kill event
            if player_sample is None and kill_sample is not None:
                p_state = (kill_sample.get("actor") or {}).get("state", {})
                if isinstance(p_state, dict) and p_state:
                    player_sample = p_state

            if lines_read >= MAX_LINES:
                break

    print(f"\nLines scanned: {lines_read}")
    print(f"Top-level keys of line 1: {first_keys}")
    print("\nTop 20 event types:")
    for t, c in event_types.most_common(20):
        print(f"  {t}: {c}")

    print(f"\nRollback-like hits: {dict(rollback_hits) if rollback_hits else 'none in sample'}")

    if kill_sample:
        print("\nSample kill event (trimmed):")
        print(json.dumps(trim(kill_sample, max_depth=4), indent=2))

    if round_end_sample:
        print("\nSample round-end event keys:")
        print(list(round_end_sample.keys()), "| actor:", (round_end_sample.get("actor") or {}).get("type"))

    if ability_sample:
        print("\nSample ability event (trimmed):")
        print(json.dumps(trim(ability_sample, max_depth=3), indent=2))

    if player_sample:
        print(f"\nSample player state (series_id={player_series_id}):")
        print(json.dumps(trim(player_sample, max_depth=4), indent=2))

    if item_names:
        print(f"\nUnique item/weapon names seen ({len(item_names)}):")
        print(sorted(item_names))


if __name__ == "__main__":
    main()