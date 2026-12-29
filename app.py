import csv
import json
import os
from collections import defaultdict
from pathlib import Path
from flask import Flask, jsonify, render_template, request

app = Flask(__name__)

_env_data_dir = os.environ.get("DATA_DIR", "").strip()
DATA_DIR = Path(_env_data_dir) if _env_data_dir else Path(__file__).resolve().parent / "data"


@app.after_request
def add_noindex_header(response):
    response.headers["X-Robots-Tag"] = "noindex, nofollow"
    return response


@app.route("/health")
def health():
    base = str(DATA_DIR)
    required = ("lookup.json", "player_games.csv", "player_combat.csv")
    files = {name: os.path.isfile(os.path.join(base, name)) for name in required}
    data_loaded = files["lookup.json"] and files["player_games.csv"]
    return {
        "status": "ok" if data_loaded else "degraded",
        "data_loaded": data_loaded,
        "has_combat": files["player_combat.csv"],
        "files": files,
    }, (200 if data_loaded else 503)


# Load Phase 1 index once at startup
with open(DATA_DIR / "lookup.json", encoding="utf-8-sig") as f:
    LOOKUP = json.load(f)

PLAYER_MAP = {p["player_id"]: p for p in LOOKUP["players"]}
ROWS_BY_PLAYER_MAP: dict[tuple[str, str], list[dict[str, str]]] = defaultdict(list)

with open(DATA_DIR / "player_games.csv", newline="", encoding="utf-8-sig") as f:
    for row in csv.DictReader(f):
        ROWS_BY_PLAYER_MAP[(row["player_id"], row["map"].lower())].append(row)

# Optionally load Phase 2B combat & sniper telemetry keyed by (series_id, game_id, player_id)
COMBAT_PATH = DATA_DIR / "player_combat.csv"
COMBAT_BY_KEY: dict[tuple[str, str, str], dict[str, int | str]] = {}
COMBAT_LOADED = False


def to_int(val: str | None) -> int:
    try:
        return int(float(val or 0))
    except ValueError:
        return 0


if COMBAT_PATH.exists():
    with open(COMBAT_PATH, newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            key = (str(row["series_id"]), str(row["game_id"]), str(row["player_id"]))
            COMBAT_BY_KEY[key] = {
                "rounds": to_int(row.get("rounds")),
                "kills": to_int(row.get("kills")),
                "deaths": to_int(row.get("deaths")),
                "assists": to_int(row.get("assists")),
                "op_rounds": to_int(row.get("op_rounds")),
                "sniper_rounds": to_int(row.get("sniper_rounds")),
                "stats_source": row.get("stats_source", ""),
            }
    COMBAT_LOADED = bool(COMBAT_BY_KEY)


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/meta")
def api_meta():
    payload = dict(LOOKUP)
    payload["has_combat"] = COMBAT_LOADED
    payload["combat_rows"] = len(COMBAT_BY_KEY)
    return jsonify(payload)


@app.route("/api/scout")
def api_scout():
    map_name = request.args.get("map", "").strip()
    year_filter = request.args.get("year", "all").strip()
    patch_filter = request.args.get("patch", "all").strip()
    raw_players = request.args.get("players", "")
    player_ids = [p.strip() for p in raw_players.split(",") if p.strip()]

    results = []
    for pid in player_ids:
        rows = ROWS_BY_PLAYER_MAP.get((pid, map_name.lower()), [])
        if year_filter != "all":
            rows = [r for r in rows if r["year"] == year_filter]
        if patch_filter != "all":
            rows = [r for r in rows if r["patch"] == patch_filter]

        total_games = len(rows)
        by_agent: dict[str, dict] = {}

        for r in rows:
            ag = r["agent"]
            entry = by_agent.setdefault(ag, {
                "agent": ag,
                "games": 0,
                "wins": 0,
                "losses": 0,
                "teams": {},       # team_name -> last_date_played
                "last_played": "",
                # Phase 2B accumulators
                "combat_games": 0,
                "rounds": 0,
                "kills": 0,
                "deaths": 0,
                "assists": 0,
                "op_rounds": 0,
                "sniper_rounds": 0,
            })
            entry["games"] += 1
            if r["won"] == "1":
                entry["wins"] += 1
            elif r["won"] == "0":
                entry["losses"] += 1
            if r["date"] > entry["last_played"]:
                entry["last_played"] = r["date"]
            prev_team_date = entry["teams"].get(r["team_name"], "")
            if r["date"] > prev_team_date:
                entry["teams"][r["team_name"]] = r["date"]

            combat = COMBAT_BY_KEY.get((str(r["series_id"]), str(r["game_id"]), str(pid)))
            if combat:
                entry["combat_games"] += 1
                entry["rounds"] += int(combat["rounds"])
                entry["kills"] += int(combat["kills"])
                entry["deaths"] += int(combat["deaths"])
                entry["assists"] += int(combat["assists"])
                entry["op_rounds"] += int(combat["op_rounds"])
                entry["sniper_rounds"] += int(combat["sniper_rounds"])

        agents_list = []
        for entry in by_agent.values():
            decided = entry["wins"] + entry["losses"]
            has_c = entry["combat_games"] > 0
            kills = entry["kills"]
            deaths = entry["deaths"]
            rounds = entry["rounds"]
            op_rounds = entry["op_rounds"]
            sniper_rounds = entry["sniper_rounds"]

            if not has_c:
                kd = None
                kd_perfect = False
            elif deaths > 0:
                kd = round(kills / deaths, 2)
                kd_perfect = False
            elif kills > 0:
                kd = round(float(kills), 2)
                kd_perfect = True
            else:
                kd = 0.0
                kd_perfect = False

            op_rate_pct = round((op_rounds / rounds) * 100, 1) if has_c and rounds > 0 else None
            sniper_rate_pct = round((sniper_rounds / rounds) * 100, 1) if has_c and rounds > 0 else None

            agents_list.append({
                "agent": entry["agent"],
                "games": entry["games"],
                "pick_pct": round((entry["games"] / total_games) * 100, 1) if total_games else 0,
                "wins": entry["wins"],
                "losses": entry["losses"],
                "win_pct": round((entry["wins"] / decided) * 100, 1) if decided else None,
                "last_played": entry["last_played"],
                "teams": [
                    {"name": tname, "year": tdate[:4]}
                    for tname, tdate in sorted(entry["teams"].items(), key=lambda x: x[1], reverse=True)
                ],
                # Phase 2B fields (null/0 when player_combat.csv isn't present for those games)
                "combat_games": entry["combat_games"],
                "rounds": rounds if has_c else 0,
                "kills": kills if has_c else None,
                "deaths": deaths if has_c else None,
                "assists": entry["assists"] if has_c else None,
                "kd": kd,
                "kd_perfect": kd_perfect,
                "op_rounds": op_rounds if has_c else 0,
                "op_rate_pct": op_rate_pct,
                "sniper_rounds": sniper_rounds if has_c else 0,
                "sniper_rate_pct": sniper_rate_pct,
            })

        agents_list.sort(key=lambda x: (x["games"], x["win_pct"] or 0), reverse=True)
        pinfo = PLAYER_MAP.get(pid, {"player_id": pid, "name": pid, "other_names": []})

        results.append({
            "player_id": pid,
            "name": pinfo["name"],
            "other_names": pinfo.get("other_names", []),
            "latest_team_name": pinfo.get("latest_team_name", ""),
            "total_games": total_games,
            "agents": agents_list,
        })

    return jsonify({
        "map": map_name,
        "year": year_filter,
        "has_combat": COMBAT_LOADED,
        "players": results,
    })


if __name__ == "__main__":
    app.run(debug=True)