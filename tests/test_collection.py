from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from export_site import export
from restore_feed import restore
import tracker


class CollectionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = dict(name="arXiv", kind="paper", url="https://export.arxiv.org/api/query?max_results=2",
                           paginate=True)
        config = self.root / "sources.json"
        config.write_text(json.dumps([self.source]))
        files = patch.multiple(tracker, DB=self.root / "test.sqlite3", SOURCES=config)
        files.start()
        self.addCleanup(files.stop)

    def page(self, start, ids):
        entries = "".join(f"""<entry><title>Study {id_}</title>
            <author><name>Test Author</name><affiliation>Test University</affiliation></author>
            <published>2025-01-10T00:00:00Z</published>
            <link href="https://arxiv.org/abs/{id_}v2"/></entry>""" for id_ in ids)
        return f"<feed><startIndex>{start}</startIndex><totalResults>3</totalResults>{entries}</feed>".encode()

    @patch("tracker.time.sleep")
    def test_page_recovery_and_version_dedup(self, sleep):
        first = self.page(0, ["2501.00001", "2501.00002"])
        last = self.page(2, ["2501.00003"])
        with patch("tracker.download", side_effect=[b"not XML", first, last]) as fetch:
            rows = tracker.arxiv_pages(self.source, datetime(2025, 1, 11, tzinfo=timezone.utc))
        self.assertIn("start=2", fetch.call_args.args[0])
        self.assertEqual(len(rows), 3)
        with tracker.connect() as conn:
            tracker.save_items(conn, rows)
            tracker.save_items(conn, [dict(rows[0], tag="Daily Papers", votes=25)])
            tracker.save_items(conn, rows)
        feed = tracker.dashboard()
        self.assertEqual(len(feed["items"]), 3)
        self.assertEqual(feed["items"][0]["votes"], 25)
        self.assertEqual(feed["items"][0]["institutions"], ["Test University"])

    def test_failure_preserves_previous_records_and_checkpoint(self):
        row = tracker.item("paper", "Prior", "", "arXiv", "https://arxiv.org/abs/2501.00001", "2025-01-01")
        restore({"items": [row], "sources": [dict(self.source, last_success="2025-01-09T00:00:00+00:00")]})
        with patch("tracker.download", side_effect=OSError("offline")), patch("tracker.refresh_paper_metadata"):
            self.assertFalse(tracker.sync()["arXiv"])
        feed = tracker.dashboard()
        self.assertEqual(feed["items"][0]["title"], "Prior")
        self.assertEqual(feed["sources"][0]["last_success"], "2025-01-09T00:00:00+00:00")
        with self.assertRaises(SystemExit):
            export(self.root / "site")

    def test_partial_batch_is_reported(self):
        with patch("tracker.download", return_value=self.page(0, ["2501.00001"])):
            with self.assertRaises(ValueError):
                tracker.arxiv_pages(self.source, datetime(2025, 1, 11, tzinfo=timezone.utc))

    def test_refresh_preserves_first_seen_and_enriched_context(self):
        row = tracker.item("pr", "Fix GRPO", "Description", "slime", "https://github.com/THUDM/slime/pull/7",
                           "2025-01-10")
        evidence = {"paths": ["src/worker.py"], "maintenance": False}
        with tracker.connect() as conn:
            tracker.save_items(conn, [dict(row, evidence=evidence, first_seen="2025-01-11")])
            tracker.save_items(conn, [dict(row, summary="")])
            self.assertEqual(conn.execute("SELECT seen FROM first_seen").fetchone()[0], "2025-01-11")
            self.assertEqual(json.loads(conn.execute("SELECT details FROM pr_details").fetchone()[0]), evidence)
            self.assertEqual(conn.execute("SELECT summary FROM items").fetchone()[0], "Description")
