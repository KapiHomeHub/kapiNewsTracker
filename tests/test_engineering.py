from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import engineering
import tracker


class EngineeringTests(unittest.TestCase):
    merged = "2025-01-10T12:00:00Z"
    source = dict(name="slime", kind="repo", pulls=True,
                  url="https://github.com/THUDM/slime/releases.atom")

    def test_impact_and_noise(self):
        pr = dict(merged_at=self.merged, title="Fix deadlock during rollout")
        self.assertEqual(engineering.impact(pr), "稳定性修复")
        for changes in (dict(merged_at=None), dict(draft=True), dict(user={"type": "Bot"}),
                        dict(labels=[{"name": "documentation"}]), dict(title="[CI] optimize build"),
                        dict(title="Fix support for colors"), dict(title="Add support for colors")):
            self.assertIsNone(engineering.impact(dict(pr, **changes)))
        for title, reason in [("Add PPO", "算法与框架支持"), ("Fix rollout loss", "训练与推理修复"),
                              ("Drop support for v1", "兼容性变更"), ("Reduce GPU memory", "性能优化")]:
            self.assertEqual(engineering.impact(dict(pr, title=title)), reason)

    @patch("engineering.download")
    def test_paging_and_merge_time(self, download):
        source = engineering.configured_sources([self.source])[1]
        pr = dict(merged_at=self.merged, updated_at="2025-01-10T12:20:00Z", title="Fix OOM",
                  number=7, html_url="https://github.com/THUDM/slime/pull/7")
        old = dict(pr, merged_at="2024-02-01T00:00:00Z")
        download.side_effect = [json.dumps([old] * 50), json.dumps([pr])]
        rows, _, _ = tracker.fetch(source, datetime(2025, 1, 10, 12, 10, tzinfo=timezone.utc))
        self.assertIn("repos/THUDM/slime/pulls?", download.call_args.args[0])
        self.assertIn("page=2", download.call_args.args[0])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["source"], "slime")
        self.assertEqual(rows[0]["title"], "#7 Fix OOM")
        self.assertEqual(rows[0]["tag"], "稳定性修复")
        self.assertIn("12:00:00", rows[0]["published"])

    @patch("engineering.download")
    def test_busy_repository_keeps_latest_pages(self, download):
        pr = dict(merged_at=self.merged, updated_at=self.merged, title="Fix deadlock",
                  html_url="https://github.com/THUDM/slime/pull/1", number=1)
        download.return_value = json.dumps([pr] + [dict(pr, merged_at=None)] * 49)
        records = list(engineering.pull_records(engineering.configured_sources([self.source])[1],
                                                datetime(2025, 1, 10, tzinfo=timezone.utc)))
        self.assertEqual(len(records), 10)
        self.assertEqual(download.call_count, 10)

    @patch("engineering.download")
    def test_model_ownership_and_paper_associations(self, download):
        source = dict(name="Kimi models", kind="model", organization="moonshotai", company="Kimi",
                      aliases=["Moonshot AI"], papers=["2501.12599"])
        model = dict(id="MoonshotAI/Kimi", createdAt=self.merged, tags=["arxiv:2501.00002"])
        download.return_value = json.dumps([model, dict(model, private=True), dict(model, id="other/Kimi")])
        rows, papers, _ = tracker.fetch(source)
        self.assertEqual(len(rows), 1)
        self.assertEqual(papers, {"2501.12599"})
        self.assertIn("模型卡引用 2501.00002", rows[0]["summary"])
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "sources.json"
            config.write_text(json.dumps([source]))
            with patch.multiple(tracker, SOURCES=config, DB=Path(directory) / "test.sqlite3"):
                for number, name in enumerate(["Moonshot AI (China)", "Moonshot AIX"]):
                    paper = tracker.item("paper", "Research", "", "arXiv",
                                         f"https://arxiv.org/abs/2501.0000{number}", self.merged)
                    rows.append(dict(paper, affiliations=[name]))
                with tracker.connect() as db:
                    tracker.save_items(db, rows)
                companies = {item["key"]: item["companies"] for item in tracker.dashboard()["items"]}
        self.assertEqual(companies[rows[0]["key"]], ["Kimi"])
        self.assertEqual(companies[rows[1]["key"]], ["Kimi"])
        self.assertEqual(companies[rows[2]["key"]], [])

    @patch("engineering.download")
    def test_file_evidence_requires_complete_page_and_ignores_checklist(self, download):
        row = {"url": "https://github.com/THUDM/slime/pull/7", "summary": ""}
        files = [{"filename": "tests/test_reward.py"}]
        body = {"body": "<!-- template -->\nFix reward issue\n- [ ] 200% faster"}
        download.side_effect = [json.dumps(files), json.dumps(body), json.dumps(files * 100)]
        evidence, summary = engineering.pull_evidence(row)
        self.assertTrue(evidence["maintenance"])
        self.assertEqual(summary, "Fix reward issue")
        self.assertFalse(engineering.pull_evidence(dict(row, summary=summary))[0]["maintenance"])

    def test_engineering_blog_uses_listing_date_and_retains_original_url(self):
        source = dict(name="Thinking Machines", url="https://thinkingmachines.ai/blog/",
                      kind="blog", article_path="/blog/[^/]+/?")
        content = b'<a href="/blog/new/">Algorithms <time>Dec 23, 2026</time></a>'
        with patch("tracker.download", return_value=content), patch("tracker.read_article",
                return_value=("Algorithms", "New results", "", [])):
            rows, papers, missed = tracker.fetch(source)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["url"], source["url"] + "new/")
        self.assertTrue(rows[0]["published"].startswith("2026-12-23"))
        self.assertEqual((papers, missed), (set(), 0))
