"""Recover published records after both the workflow backup and cache expire."""
import json
import sys
from urllib.request import urlopen

import tracker


def restore(snapshot):
    rows = snapshot["items"]
    if not rows:
        raise ValueError("Refusing to restore an empty feed")
    with tracker.connect() as conn:
        if conn.execute("SELECT 1 FROM items LIMIT 1").fetchone():
            raise ValueError("Recovery requires an empty database")
        tracker.save_items(conn, rows)
        for row in rows:
            if row["kind"] != "paper":
                continue
            conn.execute("INSERT INTO paper_metadata VALUES (?, ?, ?, ?, ?, ?)", (
                row["key"], json.dumps(row.get("institutions", [])), row.get("citations"),
                row.get("citation_source") or "", row.get("citation_url") or "", ""))
            conn.executemany("INSERT OR IGNORE INTO paper_companies VALUES (?, ?)",
                             [(row["key"], name) for name in row.get("companies", [])])
        for source in snapshot["sources"]:
            if source.get("last_success"):
                conn.execute("INSERT INTO checkpoints VALUES (?, ?)",
                             (source["name"], source["last_success"]))


if __name__ == "__main__":
    with urlopen(sys.argv[1], timeout=30) as response:
        restore(json.load(response))
