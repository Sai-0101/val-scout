
# VAL-SCOUT

Cross-season VALORANT opponent scouting and predicted team composition web app built with **Flask** and **vanilla JavaScript** for the **Cloud9 x JetBrains: Sky's The Limit Hackathon 2026**.

Select an opponent team (or build a custom 5-player lineup), pick a map, and filter by season or patch to pull agent pick rates, win rates, historical team stints, a non-duplicate predicted enemy composition, and optional combat/Operator telemetry—all running locally without exposing restricted hackathon data.

---

## Key Features

- **Full Searchable Roster & Team Builder** — Searches across all loaded teams (with aliases) and players (with recent team and alias tags). Selecting a team auto-fills its 5-player lineup; swapping any player flags that slot as a manual **Override**.
- **Predicted Non-Duplicate Enemy Comp** — Uses an exact backtracking solver to pick the highest-coverage, highest-pick-share unique 5-agent composition (tie-broken by win rate and game count), resolving agent overlaps, flagging unresolved conflicts, and summarizing role counts (`Duelist`, `Initiator`, `Controller`, `Sentinel`).
- **Cross-Season, Map & Patch Filters** — Filter histories across **All seasons (2025–2026)**, **2025**, **2026**, specific maps, and individual patches with automatic scouting and abortable requests.
- **Individual Agent Pools & Team History** — Displays pick share, games played (`n=...`), W–L record, win rate, last played date, and year-tagged team pills so player transfers remain traceable across seasons.
- **Phase 2B Combat & Sniper Telemetry (Optional)** — When `data/player_combat.csv` is present, enriches each agent pick with **K/D** (handling zero-death games cleanly), **Op %** round share, all-sniper tooltip rates (Operator/Outlaw/Marshal), partial-log counts, and **OP Threat** tags (`>= 10%` Operator rate over at least `2` Op rounds).
- **Shareable Filter State & Export** — Syncs active team, map, season, patch, and slot IDs into URL query parameters, with one-click **Copy Link** and **Copy Scout Summary** actions.
- **Client-Side Agent Icons & Fallback** — Loads portraits and role names from `valorant-api.com` in the browser and falls back cleanly to two-letter monograms when offline or blocked.

---

## Data & Privacy Notice

This project uses match data derived from the restricted **GRID** hackathon starter dataset (`cloud9esports/stl-hackathon-2026-grid-starter`).

- **No raw or derived match data is committed to this repository.**
- `data/`, `stl-hackathon-2026-grid-starter/`, `*.zst`, `*.jsonl`, `*.parquet`, `*.sqlite`, `*.duckdb`, and `*.csv` outputs are excluded via `.gitignore`.
- Running the app locally keeps all hackathon-restricted files off public hosting platforms.

On the full processed local dataset, the app reports `160 teams · 836 players · 13 maps · Combat`.

---

## Tech Stack

- **Backend:** Python 3.13, Flask `3.1.3`
- **Frontend:** Vanilla HTML, CSS, JavaScript (Fetch API)
- **External Assets (Client-Side):** [Valorant-API](https://valorant-api.com/v1/agents?isPlayableCharacter=true) for agent icons and role metadata
- **Development Environment:** PyCharm

---

## Project Structure

```text
val-scout/
├── app.py                  # Flask server, data loader, and JSON API routes
├── requirements.txt        # Python dependencies (flask==3.1.3)
├── build_player_csv.py     # Phase 1 ETL: builds data/lookup.json & data/player_games.csv
├── build_combat_stats.py   # Phase 2B ETL (optional): builds data/player_combat.csv
├── templates/
│   └── index.html          # Main scouting board UI
├── static/
│   ├── app.js              # Comboboxes, comp solver, filters, URL sync, combat badges
│   └── style.css           # Layout, dark UI styling, dropdowns, badges
├── .gitignore              # Blocks .venv/, raw starter files, and data/
└── data/                   # Local only (gitignored) — never commit
    ├── lookup.json
    ├── player_games.csv
    └── player_combat.csv   # Optional (Phase 2B telemetry)
```

---

## Local Setup & Demo

### 1. Clone the repository

```powershell
git clone [https://github.com/Sai-0101/val-scout.git](https://github.com/Sai-0101/val-scout.git)
cd val-scout
```

### 2. Create a virtual environment and install Flask

**Windows (PowerShell):**

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

**macOS / Linux:**

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 3. Prepare local data inside `data/`

Place your generated hackathon files directly inside `val-scout/data/` (kept out of Git):

- `data/lookup.json` *(required)*
- `data/player_games.csv` *(required)*
- `data/player_combat.csv` *(optional — enables K/D, Op %, and OP Threat indicators)*

To rebuild Phase 1 metadata from a local copy of the GRID starter `.zst` dataset:

```powershell
$env:STL_DATA_DIR = "path\to\stl-hackathon-2026-grid-starter"
python build_player_csv.py
```

*(Optionally run `build_combat_stats.py` if present to generate `data/player_combat.csv`.)*

### 4. Run the local server

```powershell
python app.py
```

Open **`http://127.0.0.1:5000/`** in your browser. The header status badge turns green with your loaded team, player, and map counts (plus `· Combat` when `player_combat.csv` is loaded).

---

## API Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /` | Serves the scouting board UI (`templates/index.html`). |
| `GET /api/meta` | Returns `lookup.json` (`teams`, `players`, `maps`, `patches`) along with `has_combat` and `combat_rows`. |
| `GET /api/scout` | Returns filtered per-player agent pools, team histories, and optional combat stats. |

**`/api/scout` query parameters:**

- `map` — Map name (case-insensitive, e.g. `ascent`, `haven`)
- `year` — `all`, `2025`, or `2026`
- `patch` — `all` or a specific patch string (e.g. `10.04`)
- `players` — Comma-separated `player_id` list

---

## Author

Built by **Sai Gajmal** ([@Sai-0101](https://github.com/Sai-0101)) for the Cloud9 x JetBrains: Sky's The Limit Hackathon 2026.
