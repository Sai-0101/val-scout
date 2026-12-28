import csv
import json
import os
from collections import defaultdict
from pathlib import Path

DATA_DIR = Path(os.environ["STL_DATA_DIR"])
OUT_DIR = Path("data")
OUT_DIR.mkdir(exist_ok=True)


def read_csv(rel_path: str) -> list[dict[str, str]]:
    with open(DATA_DIR / rel_path, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        return list(reader)


def is_true(val: str | None) -> bool:
    return str(val).strip().lower() in {"true", "1", "yes"}


def main() -> None:
    # 1. Load series metadata (event, stage, scheduled_start)
    series_rows = read_csv("val/series.csv")
    series_map = {r["series_id"]: r for r in series_rows}

    # 2. Load valid, finished VALORANT games keyed by (series_id, game_id, session)
    valid_games: dict[tuple[str, str, str], dict[str, str]] = {}
    maps_seen: set[str] = set()
    patches_seen: set[str] = set()

    for g in read_csv("meta/games.csv"):
        if "title" in g and g["title"] != "val":
            continue
        if not is_true(g.get("session_valid")):
            continue
        if "finished" in g and not is_true(g["finished"]):
            continue
        key = (g["series_id"], g["game_id"], g.get("session", ""))
        valid_games[key] = g
        if g.get("map"):
            maps_seen.add(g["map"])
        if g.get("patch"):
            patches_seen.add(g["patch"])

    # 3. Load player master records keyed strictly by stable player_id
    players_info: dict[str, dict] = {}
    latest_roster_by_team: dict[str, list[dict]] = defaultdict(list)

    for p in read_csv("meta/players.csv"):
        if "title" in p and p["title"] != "val":
            continue
        pid = p["player_id"]
        info = {
            "player_id": pid,
            "name": p["name"],
            "other_names": [n for n in p.get("other_names", "").split(";") if n],
            "latest_team_id": p.get("latest_team_id", ""),
            "latest_team_name": p.get("latest_team_name", ""),
            "last_seen": p.get("last_seen", ""),
        }
        players_info[pid] = info
        if info["latest_team_id"]:
            latest_roster_by_team[info["latest_team_id"]].append(
                {"player_id": pid, "name": info["name"], "last_seen": info["last_seen"]}
            )

    # Keep latest 5-ish active players at the top of each team's dropdown
    for tid, plist in latest_roster_by_team.items():
        plist.sort(key=lambda x: x["last_seen"], reverse=True)

    # 4. Build team lookup list
    teams_out = []
    for t in read_csv("meta/teams.csv"):
        if "title" in t and t["title"] != "val":
            continue
        tid = t["team_id"]
        teams_out.append({
            "team_id": tid,
            "name": t["name"],
            "other_names": [n for n in t.get("other_names", "").split(";") if n],
            "roster": latest_roster_by_team.get(tid, [])[:7],
        })
    teams_out.sort(key=lambda x: x["name"].lower())

    # 5. Join rosters -> valid games -> series metadata
    out_fields = [
        "player_id", "player_name", "team_id", "team_name",
        "series_id", "game_id", "map", "patch", "date", "year",
        "event", "agent", "won",
    ]
    written = 0
    with open(OUT_DIR / "player_games.csv", "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=out_fields)
        writer.writeheader()

        for r in read_csv("meta/rosters.csv"):
            if "title" in r and r["title"] != "val":
                continue
            key = (r["series_id"], r["game_id"], r.get("session", ""))
            g = valid_games.get(key)
            if not g:
                continue
            agent = r.get("character_name", "").strip()
            if not agent:
                continue

            s = series_map.get(r["series_id"], {})
            date_str = (g.get("started_at") or s.get("scheduled_start") or "")[:10]
            winner = g.get("winner_team_id", "")
            won = "" if not winner else ("1" if r["team_id"] == winner else "0")

            pid = r["player_id"]
            canonical_name = players_info.get(pid, {}).get("name", r.get("player_name", ""))

            writer.writerow({
                "player_id": pid,
                "player_name": canonical_name,
                "team_id": r["team_id"],
                "team_name": r.get("team_name", ""),
                "series_id": r["series_id"],
                "game_id": r["game_id"],
                "map": g.get("map", ""),
                "patch": g.get("patch", ""),
                "date": date_str,
                "year": date_str[:4] if len(date_str) >= 4 else "",
                "event": s.get("event", ""),
                "agent": agent,
                "won": won,
            })
            written += 1

    lookup = {
        "teams": teams_out,
        "players": sorted(players_info.values(), key=lambda x: x["name"].lower()),
        "maps": sorted(maps_seen),
        "patches": sorted(patches_seen),
    }
    with open(OUT_DIR / "lookup.json", "w", encoding="utf-8") as f:
        json.dump(lookup, f)

    print(f"Done: {written} player-game rows across {len(maps_seen)} maps, {len(players_info)} players.")


if __name__ == "__main__":
    main()