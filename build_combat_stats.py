import argparse
import csv
import io
import json
import os
import re
import sys
import time
from collections import defaultdict
from contextlib import contextmanager
from pathlib import Path

DEFAULT_DATA_DIR = Path(__file__).resolve().parent.parent / "stl-hackathon-2026-grid-starter"
DATA_DIR = Path(os.environ.get("STL_DATA_DIR") or DEFAULT_DATA_DIR)
VAL_DIR = DATA_DIR / "val"
OUT_DIR = Path("data")
OUT_PATH = OUT_DIR / "player_combat.csv"

INVENTORY_KEYS = {"inventory", "weapons", "loadout", "items"}
OP_NAMES = {"operator"}
SNIPER_NAMES = {"operator", "outlaw", "marshal"}


@contextmanager
def open_zst_text(path: Path):
    try:
        from compression import zstd  # Python 3.14+ stdlib
    except ImportError:
        import zstandard
        with open(path, "rb") as raw:
            with zstandard.ZstdDecompressor().stream_reader(raw) as reader:
                with io.TextIOWrapper(reader, encoding="utf-8") as text:
                    yield text
    else:
        with zstd.open(path, "rt", encoding="utf-8") as text:
            yield text


def is_true(val) -> bool:
    return str(val).strip().lower() in {"true", "1", "yes"}


def read_csv(rel_path: str) -> list[dict[str, str]]:
    with open(DATA_DIR / rel_path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def load_valid_meta() -> tuple[dict[str, dict[str, dict]], dict[tuple[str, str, str], str]]:
    """Return valid games grouped by series_id -> game_id, and (series_id, game_id, player_id) -> agent."""
    games_by_series: dict[str, dict[str, dict]] = defaultdict(dict)
    valid_session_keys: set[tuple[str, str, str]] = set()

    for g in read_csv("meta/games.csv"):
        if "title" in g and g["title"] != "val":
            continue
        if not is_true(g.get("session_valid")):
            continue
        if "finished" in g and not is_true(g["finished"]):
            continue
        sid = str(g["series_id"])
        gid = str(g["game_id"])
        sess = str(g.get("session", ""))
        valid_session_keys.add((sid, gid, sess))
        games_by_series[sid][gid] = {
            "map": g.get("map", ""),
            "session": sess,
        }

    roster_agent: dict[tuple[str, str, str], str] = {}
    for r in read_csv("meta/rosters.csv"):
        if "title" in r and r["title"] != "val":
            continue
        skey = (str(r["series_id"]), str(r["game_id"]), str(r.get("session", "")))
        if skey not in valid_session_keys:
            continue
        agent = r.get("character_name", "").strip()
        if agent:
            roster_agent[(skey[0], skey[1], str(r["player_id"]))] = agent

    return games_by_series, roster_agent


def extract_series_id(path: Path) -> str:
    m = re.match(r"^events_(.+?)_grid\.jsonl\.zst$", path.name)
    if m:
        return m.group(1)
    m2 = re.match(r"^events_([^_.]+)", path.name)
    return m2.group(1) if m2 else path.stem


def extract_weapons_from_node(node, out: set[str]) -> None:
    if isinstance(node, dict):
        name = node.get("name")
        if isinstance(name, str) and name.strip():
            out.add(name.strip().lower())
        for v in node.values():
            if isinstance(v, (dict, list)):
                extract_weapons_from_node(v, out)
    elif isinstance(node, list):
        for item in node:
            if isinstance(item, str) and item.strip():
                out.add(item.strip().lower())
            else:
                extract_weapons_from_node(item, out)


def extract_player_weapons(player_dict: dict) -> set[str]:
    found: set[str] = set()
    for k in INVENTORY_KEYS:
        if k in player_dict and isinstance(player_dict[k], (dict, list)):
            extract_weapons_from_node(player_dict[k], found)
    return found


def get_int(d: dict, *keys: str) -> int | None:
    for k in keys:
        val = d.get(k)
        if isinstance(val, bool):
            continue
        if isinstance(val, (int, float)):
            return int(val)
    return None


def is_rollback_event(ev: dict, etype: str) -> bool:
    return (
        etype.startswith("!")
        or "!" in etype
        or "rollback" in etype.lower()
        or str(ev.get("action", "")).lower() == "rollback"
    )


def parse_series_file(
    path: Path,
    series_id: str,
    valid_games: dict[str, dict],
    roster_agent: dict[tuple[str, str, str], str],
) -> tuple[list[dict], dict[str, int]]:
    stats = {"rollbacks_skipped": 0, "snapshots_seen": 0, "kills_seen": 0}

    # State-derived totals (preferred)
    ss_players: dict[tuple[str, str], dict] = {}
    ss_rounds: dict[str, int] = {}

    # Event-derived fallback totals
    ev_kills: dict[tuple[str, str], int] = defaultdict(int)
    ev_deaths: dict[tuple[str, str], int] = defaultdict(int)
    ev_assists: dict[tuple[str, str], int] = defaultdict(int)
    ev_rounds_seen: dict[str, set] = defaultdict(set)
    ev_round_counter: dict[str, int] = defaultdict(int)

    # Weapon tracking (distinct round keys per game_id, player_id)
    op_rounds: dict[tuple[str, str], set] = defaultdict(set)
    sniper_rounds: dict[tuple[str, str], set] = defaultdict(set)

    current_game_id: str | None = None
    current_round_key: dict[str, str] = {}

    with open_zst_text(path) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue

            events = rec.get("events") if isinstance(rec.get("events"), list) else [rec]
            wrapper_state = rec.get("seriesState") if isinstance(rec.get("seriesState"), dict) else None

            # Track seriesState snapshots
            states_to_check = []
            if wrapper_state is not None:
                states_to_check.append(wrapper_state)

            for ev in events:
                if not isinstance(ev, dict):
                    continue
                etype = str(ev.get("type", ""))
                if is_rollback_event(ev, etype):
                    stats["rollbacks_skipped"] += 1
                    continue

                ev_state = ev.get("seriesState")
                if isinstance(ev_state, dict):
                    states_to_check.append(ev_state)

                # Detect active game / round transitions
                low = etype.lower()
                target = ev.get("target") if isinstance(ev.get("target"), dict) else {}
                actor = ev.get("actor") if isinstance(ev.get("actor"), dict) else {}

                if "started-game" in low or "ended-game" in low:
                    cand_gid = str(target.get("id") or actor.get("id") or "")
                    if cand_gid in valid_games:
                        current_game_id = cand_gid

                if "started-round" in low and current_game_id:
                    seq = ev.get("sequenceNumber") or target.get("sequenceNumber")
                    if seq is not None:
                        r_key = f"seq:{seq}"
                    else:
                        ev_round_counter[current_game_id] += 1
                        r_key = f"cnt:{ev_round_counter[current_game_id]}"
                    current_round_key[current_game_id] = r_key
                    ev_rounds_seen[current_game_id].add(r_key)

                if "ended-round" in low and current_game_id:
                    r_key = current_round_key.get(current_game_id)
                    if r_key:
                        ev_rounds_seen[current_game_id].add(r_key)

                # Fallback combat tracking from kill events
                if "killed-player" in low and current_game_id:
                    stats["kills_seen"] += 1
                    killer_id = str(actor.get("id") or "")
                    victim_id = str(target.get("id") or "")
                    if killer_id:
                        ev_kills[(current_game_id, killer_id)] += 1
                    if victim_id:
                        ev_deaths[(current_game_id, victim_id)] += 1
                    for assist_node in ev.get("assistants") or []:
                        aid = str((assist_node or {}).get("id") or "")
                        if aid:
                            ev_assists[(current_game_id, aid)] += 1

                    # Check actor/target weapon snapshot if embedded
                    r_key = current_round_key.get(current_game_id)
                    if r_key:
                        for pnode in (actor, target):
                            pid = str(pnode.get("id") or "")
                            pstate = pnode.get("state") if isinstance(pnode.get("state"), dict) else {}
                            weapons = extract_player_weapons(pstate) if pstate else set()
                            if pid and weapons:
                                if weapons & OP_NAMES:
                                    op_rounds[(current_game_id, pid)].add(r_key)
                                if weapons & SNIPER_NAMES:
                                    sniper_rounds[(current_game_id, pid)].add(r_key)

            # Process seriesState snapshots
            for st in states_to_check:
                stats["snapshots_seen"] += 1
                for g in st.get("games") or []:
                    if not isinstance(g, dict):
                        continue
                    gid = str(g.get("id") or "")
                    if gid not in valid_games:
                        continue
                    current_game_id = gid

                    segments = g.get("segments") if isinstance(g.get("segments"), list) else []
                    if segments:
                        ss_rounds[gid] = max(ss_rounds.get(gid, 0), len(segments))
                        last_seg = segments[-1] if isinstance(segments[-1], dict) else {}
                        seg_id = last_seg.get("id") or last_seg.get("sequenceNumber") or len(segments)
                        current_round_key[gid] = f"seg:{seg_id}"
                    elif g.get("sequenceNumber") is not None:
                        current_round_key.setdefault(gid, f"gseq:{g.get('sequenceNumber')}")

                    r_key = current_round_key.get(gid)

                    # Also sum team score as a reliable round-count fallback
                    teams = g.get("teams") or []
                    score_sum = 0
                    has_score = False
                    for t in teams:
                        sc = get_int(t, "score")
                        if sc is not None:
                            score_sum += sc
                            has_score = True
                    if has_score and score_sum > 0:
                        ss_rounds[gid] = max(ss_rounds.get(gid, 0), score_sum)

                    for t in teams:
                        for p in t.get("players") or []:
                            if not isinstance(p, dict):
                                continue
                            pid = str(p.get("id") or "")
                            if not pid:
                                continue

                            kills = get_int(p, "kills")
                            deaths = get_int(p, "deaths")
                            assists = get_int(p, "killAssistsGiven", "assists")
                            if kills is not None or deaths is not None:
                                ss_players[(gid, pid)] = {
                                    "kills": kills or 0,
                                    "deaths": deaths or 0,
                                    "assists": assists or 0,
                                }

                            weapons = extract_player_weapons(p)
                            if r_key and weapons:
                                if weapons & OP_NAMES:
                                    op_rounds[(gid, pid)].add(r_key)
                                if weapons & SNIPER_NAMES:
                                    sniper_rounds[(gid, pid)].add(r_key)

    # Build output rows for every valid (game_id, player_id) we observed
    keys_seen = set(ss_players.keys()) | set(ev_kills.keys()) | set(ev_deaths.keys())
    rows: list[dict] = []

    for gid, pid in sorted(keys_seen):
        if gid not in valid_games:
            continue
        rounds = ss_rounds.get(gid) or len(ev_rounds_seen.get(gid, set()))
        if (gid, pid) in ss_players:
            k = ss_players[(gid, pid)]["kills"]
            d = ss_players[(gid, pid)]["deaths"]
            a = ss_players[(gid, pid)]["assists"]
            source = "series_state"
        else:
            k = ev_kills.get((gid, pid), 0)
            d = ev_deaths.get((gid, pid), 0)
            a = ev_assists.get((gid, pid), 0)
            source = "events_fallback"

        rows.append({
            "series_id": series_id,
            "game_id": gid,
            "player_id": pid,
            "map": valid_games[gid]["map"],
            "agent": roster_agent.get((series_id, gid, pid), ""),
            "rounds": rounds,
            "kills": k,
            "deaths": d,
            "assists": a,
            "op_rounds": len(op_rounds.get((gid, pid), set())),
            "sniper_rounds": len(sniper_rounds.get((gid, pid), set())),
            "stats_source": source,
        })

    return rows, stats


def main() -> None:
    parser = argparse.ArgumentParser(description="Build player_combat.csv from GRID VALORANT .zst logs.")
    parser.add_argument("--limit", type=int, default=0, help="Process only the first N series files (0 = all).")
    args = parser.parse_args()

    if not VAL_DIR.exists():
        sys.exit(f"VAL_DIR not found: {VAL_DIR}\nSet STL_DATA_DIR first.")

    OUT_DIR.mkdir(exist_ok=True)
    games_by_series, roster_agent = load_valid_meta()

    all_zst = sorted(VAL_DIR.rglob("*.zst"))
    event_files = [p for p in all_zst if "events_" in p.name and "ability" not in str(p).lower()]
    if not event_files:
        sys.exit(f"No events_*.zst files found under {VAL_DIR}")

    if args.limit > 0:
        event_files = event_files[: args.limit]

    print(f"Python {sys.version.split()[0]} | Processing {len(event_files)} file(s) from {VAL_DIR}")
    t0 = time.time()

    fields = [
        "series_id", "game_id", "player_id", "map", "agent",
        "rounds", "kills", "deaths", "assists",
        "op_rounds", "sniper_rounds", "stats_source",
    ]
    total_rows = 0
    matched_series = 0
    source_counts: dict[str, int] = defaultdict(int)
    total_op_hits = 0
    total_rollbacks = 0
    sample_rows: list[dict] = []

    with open(OUT_PATH, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()

        for idx, path in enumerate(event_files, start=1):
            sid = extract_series_id(path)
            valid_games = games_by_series.get(sid)
            if not valid_games:
                continue
            matched_series += 1

            rows, st = parse_series_file(path, sid, valid_games, roster_agent)
            total_rollbacks += st["rollbacks_skipped"]

            for r in rows:
                writer.writerow(r)
                total_rows += 1
                source_counts[r["stats_source"]] += 1
                total_op_hits += r["op_rounds"]
                if len(sample_rows) < 5:
                    sample_rows.append(r)

            if idx % 25 == 0 or idx == len(event_files):
                elapsed = time.time() - t0
                print(f"[{idx}/{len(event_files)}] matched={matched_series} rows={total_rows} elapsed={elapsed:.1f}s")

    print(f"\nWrote {total_rows} rows -> {OUT_PATH}")
    print(f"Sources: {dict(source_counts)} | rollbacks skipped: {total_rollbacks} | total op_round hits: {total_op_hits}")
    if sample_rows:
        print("Sample rows:")
        for r in sample_rows:
            print(" ", r)


if __name__ == "__main__":
    main()