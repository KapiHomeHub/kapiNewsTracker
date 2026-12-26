"""Build a static News Tracker site from the local feed database."""

import argparse
import json
from pathlib import Path
import shutil

import tracker


def export(destination):
    snapshot = tracker.dashboard()
    if not snapshot["items"]:
        raise SystemExit("No feed entries to publish; refresh the tracker first.")

    if not any(source.get("ok") for source in snapshot["sources"]):
        raise SystemExit("All sources failed. Keeping the previous site.")
    destination.mkdir(parents=True, exist_ok=True)
    static = tracker.ROOT / "static"
    html = (static / "index.html").read_text(encoding="utf-8")
    html = html.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-mode="static">')
    (destination / "index.html").write_text(html, encoding="utf-8")
    for name in ("app.js", "curation.js", "ranking.js", "library.js", "style.css"):
        shutil.copyfile(static / name, destination / name)
    (destination / "feed.json").write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    (destination / ".nojekyll").touch()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    export(parser.parse_args().destination)
