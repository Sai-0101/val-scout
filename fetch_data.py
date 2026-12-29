import os
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

REQUIRED_FILES = ("lookup.json", "player_games.csv", "player_combat.csv")


def is_ready(data_dir: Path) -> bool:
    return all(
        (data_dir / name).is_file() and (data_dir / name).stat().st_size > 0
        for name in REQUIRED_FILES
    )


def download_bundle(repo: str, bundle_path: str, branch: str, token: str, dest_file: Path) -> None:
    url = f"https://api.github.com/repos/{repo}/contents/{bundle_path}?ref={branch}"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github.raw+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "val-scout-fetch-data",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            dest_file.write_bytes(resp.read())
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")[:300]
        sys.exit(f"[fetch_data] GitHub download failed ({exc.code}) for {url}: {body}")
    except urllib.error.URLError as exc:
        sys.exit(f"[fetch_data] Network error downloading bundle: {exc}")


def safe_extract(archive: Path, data_dir: Path) -> list[str]:
    extracted: list[str] = []
    root = data_dir.resolve()
    with tarfile.open(archive, "r:gz") as tf:
        for member in tf.getmembers():
            if not member.isfile():
                continue
            target = (root / Path(member.name).name).resolve()
            if target.parent != root:
                sys.exit(f"[fetch_data] Blocked unsafe archive member: {member.name}")
            src = tf.extractfile(member)
            if src is None:
                continue
            with src:
                target.write_bytes(src.read())
            extracted.append(target.name)
    return sorted(extracted)


def main() -> None:
    raw_dir = os.environ.get("DATA_DIR", "").strip()
    if not raw_dir:
        sys.exit("[fetch_data] DATA_DIR environment variable is not set.")

    data_dir = Path(raw_dir)
    data_dir.mkdir(parents=True, exist_ok=True)

    if is_ready(data_dir):
        print(f"[fetch_data] All required files already present in {data_dir}; skipping download.")
        return

    repo = os.environ.get("DATA_REPO", "").strip()
    token = os.environ.get("DATA_GITHUB_TOKEN", "").strip()
    bundle_path = os.environ.get("DATA_BUNDLE_PATH", "data_bundle.tar.gz").strip()
    branch = os.environ.get("DATA_BRANCH", "main").strip()

    if not repo or not token:
        sys.exit("[fetch_data] DATA_REPO and DATA_GITHUB_TOKEN must be set when data files are missing.")

    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "data_bundle.tar.gz"
        print(f"[fetch_data] Downloading {repo}:{bundle_path}@{branch}...")
        download_bundle(repo, bundle_path, branch, token, archive)
        extracted = safe_extract(archive, data_dir)

    print(f"[fetch_data] Extracted: {extracted} -> {data_dir}")
    if not is_ready(data_dir):
        missing = [n for n in REQUIRED_FILES if not (data_dir / n).is_file()]
        sys.exit(f"[fetch_data] Missing required file(s) after extract: {missing}")


if __name__ == "__main__":
    main()