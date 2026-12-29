# VAL-SCOUT

[![Live Demo](https://img.shields.io/badge/Live_Demo-Open_VAL--SCOUT-ff4655?style=for-the-badge)](https://val-scout.onrender.com/)
[![Abyss Scouting Board](https://img.shields.io/badge/Example_Board-Abyss_Pre--Loaded-1f2937?style=for-the-badge)](https://val-scout.onrender.com/?team=4557&map=abyss&p=145386%2C14939%2C145385%2C112588%2C15106)
[![Health Check](https://img.shields.io/badge/Health-JSON_Status-16a34a?style=for-the-badge)](https://val-scout.onrender.com/health)

Pre-match VALORANT opponent scouting and combat-baseline dashboard built with Flask and historical match data for the **Cloud9 x JetBrains: Sky's The Limit Hackathon 2026**.

---

## Live Preview Links

| View | Link | Description |
| :--- | :--- | :--- |
| **Main App** | [val-scout.onrender.com](https://val-scout.onrender.com/) | Start fresh and pick any team, map, year, or patch |
| **Pre-Loaded Board (`abyss`)** | [Open Abyss Scouting Link](https://val-scout.onrender.com/?team=4557&map=abyss&p=145386%2C14939%2C145385%2C112588%2C15106) | Example shareable deep link with team, map, and 5-player roster pre-selected |
| **Health Status** | [/health](https://val-scout.onrender.com/health) | Confirms `data_loaded`, `has_combat`, and loaded runtime files |

> **Hosting note:** Deployed on Render's free tier—the first load after an idle period typically takes ~30–60 seconds to wake up. Subsequent queries run against in-memory indexes.

---

## Why Pre-Match Only?

Mid-round setups and utility placements shift constantly based on live economy, momentum, and in-game reads—so historical averages there tend to be noisy and unreliable. **VAL-SCOUT** intentionally stays focused on **pre-match team preparation**: expected agent pools, map records, K/D baselines, and Operator/sniper frequency derived from verified historical match states.

## Key Features

- **Roster & Map Scouting:** Select a team and map to see each player's agent pick rates, win/loss splits, last-played dates, and prior teams.
- **Year & Patch Filtering:** Narrow scouting reports down to a specific competitive year or patch via query filters.
- **Combat & Operator Telemetry:** Tracks rounds, kills, deaths, assists, K/D (with zero-death handling via `kd_perfect`), `op_rate_pct`, and `sniper_rate_pct`.
- **Shareable Deep Links:** Encode `team`, `map`, and roster IDs directly in the URL so coaches and analysts can send a pre-loaded scouting board in one link.
- **Production Guardrails:** Sends `X-Robots-Tag: noindex, nofollow` on every response, exposes `/health` for deployment monitoring, and never stores raw hackathon data in this public repository.

---

## Dataset Coverage & Verification

All metrics come from the hackathon starter dataset snapshot, joined strictly in memory at startup on `(series_id, game_id, player_id)`:

| Metric | Verified Value |
| :--- | :--- |
| Series covered | `817` |
| Games covered | `1,983` |
| Matched combat rows (`player_games.csv`) | `19,830 / 19,830` (`100.00%`) |
| Total rows in `player_combat.csv` | `19,879` (`series_state` source; `49` blank-agent zero-stat extras ignored on join) |
| Duplicate / missing keys | `0` duplicates, `0` missing |
| Operator rounds / sniper rounds | `16,290` / `25,754` |
| Players with ≥1 Operator round | `634` |
| Runtime bundle size (uncompressed) | `4.68 MB` (`lookup.json`: `0.19 MB`, `player_games.csv`: `2.75 MB`, `player_combat.csv`: `1.74 MB`) |

*If a team/map pair has no games in this 817-series snapshot, VAL-SCOUT returns empty player agent histories cleanly rather than fabricating estimates.*

---

## API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Renders the scouting web UI (`templates/index.html`) |
| `GET` | `/api/meta` | Returns team/player/map lookup metadata plus `has_combat` and `combat_rows` |
| `GET` | `/api/scout?map=<map>&year=<year|all>&patch=<patch|all>&players=<id1,id2,...>` | Returns per-player agent distributions, win rates, K/D, and Operator/sniper rates |
| `GET` | `/health` | Returns HTTP `200` (`status: ok`) when core files exist in `DATA_DIR`, or `503` (`degraded`) |

---

## Architecture & Data Compliance

Raw match data and derived CSV/JSON bundles are **excluded** from this public repository.

- **`app.py`:** Reads `DATA_DIR` from the environment (falling back to `./data` locally), loads `lookup.json`, `player_games.csv`, and `player_combat.csv` once into memory, attaches `X-Robots-Tag: noindex, nofollow`, and serves Flask routes.
- **`fetch_data.py`:** Stdlib-only bootstrapper used on Render to pull `data_bundle.tar.gz` from a private GitHub repository via a scoped read-only fine-grained token and extract safely into `/tmp/val-scout-data`.
- **`build_combat_stats.py`:** ETL script that compiles `player_combat.csv` from `series_state` match records.

### Key Files

```text
val-scout/
├── app.py                 # Flask server, in-memory index, /api/*, /health, noindex header
├── fetch_data.py          # Runtime bundle fetcher from private repo into DATA_DIR
├── build_combat_stats.py  # Combat & Operator/sniper telemetry ETL script
├── requirements.txt       # Python dependencies (Flask 3.1.3 + Linux-only gunicorn marker)
├── templates/
│   └── index.html         # Frontend scouting dashboard
├── LICENSE                # Open-source repository license
└── README.md
```

---

## Run Locally

Requires Python 3 and your local `data/` folder containing `lookup.json`, `player_games.csv`, and `player_combat.csv`:

```powershell
git clone [https://github.com/Sai-0101/val-scout.git](https://github.com/Sai-0101/val-scout.git)
cd val-scout
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python app.py
```

Open `http://127.0.0.1:5000/` for the dashboard or `http://127.0.0.1:5000/health` to verify data loading.

---

## Production Deployment (Render)

| Setting | Value |
| :--- | :--- |
| **Build Command** | `pip install -r requirements.txt` |
| **Start Command** | `python fetch_data.py && gunicorn app:app --workers 1 --timeout 120` |
| **Required Env Vars** | `DATA_DIR=/tmp/val-scout-data`, `DATA_REPO`, `DATA_GITHUB_TOKEN` (read-only fine-grained token) |
| **Optional Env Vars** | `DATA_BUNDLE_PATH` (default: `data_bundle.tar.gz`), `DATA_BRANCH` (default: `main`) |

`gunicorn` is installed only on non-Windows environments via `gunicorn; sys_platform != "win32"` in `requirements.txt`.

---

## Built With

- **Backend:** Python 3, Flask `3.1.3`, Gunicorn (production Linux)
- **Frontend:** HTML, CSS, JavaScript
- **Data Processing:** Python standard library (`csv`, `json`, `tarfile`, `urllib`)
- **IDE & Workflow:** PyCharm

## License

This project's source code is distributed under the terms in the [`LICENSE`](./LICENSE) file.
