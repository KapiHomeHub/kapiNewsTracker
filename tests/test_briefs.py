import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import briefs
from restore_feed import restore
import tracker


class BriefTests(unittest.TestCase):
    def setUp(self):
        self.url = "https://arxiv.org/abs/2501.00001v2"
        self.quotes = ["The baseline overflows in FP32.", "We mask the log ratios first.",
                       "On CPU, 115 tests passed."]
        self.raw = dict(problem={"ref": 1, "zh": "基线在 FP32 中溢出。"},
                        method={"ref": 2, "zh": "先屏蔽异常对数比。"},
                        result={"ref": 3, "zh": "CPU 测试有 115 项通过。"},
                        practice="对照检查梯度的有限性。")

    def test_evidence_is_copied_from_input_and_cannot_be_invented(self):
        brief = briefs.validate(self.raw, self.quotes, self.url)
        self.assertEqual(brief["result"]["quotes"], [self.quotes[2]])
        for ref, zh in [(3, "测试通过 116 项。"), (3, "准确率达 115%。"),
                        (0, "结果很好"), (-1, "良好"), (4, "结果良好"), (2, "效果很好")]:
            with self.assertRaises(ValueError):
                briefs.validate(dict(self.raw, result=dict(ref=ref, zh=zh)), self.quotes, self.url)
        with self.assertRaises(ValueError):
            briefs.validate(dict(self.raw, method=dict(ref=2, zh="使用 GRPO 进行校正。")), self.quotes, self.url)
        with self.assertRaises(ValueError):
            briefs.validate(self.raw, self.quotes[:2] + ["We will test 115 cases."], self.url)

    def test_keep_only_verified_fields(self):
        raw = dict(self.raw, method=dict(ref=2, zh="GRPO 先屏蔽异常对数比。"),
                   result=dict(ref=3, zh="CPU 测试通过 999 项。"))
        brief = briefs.checked_brief(raw, self.quotes, self.url, "Fix GRPO")
        self.assertIsNone(brief["result"])
        self.assertEqual(brief["method"]["quotes"], ["Fix GRPO", self.quotes[1]])
        with self.assertRaises(ValueError):
            briefs.checked_brief(raw, self.quotes, self.url, "Fix PPO")

    def test_missing_results_and_markdown_templates(self):
        body = "\n".join(["### Intro", self.quotes[0], "<!-- templated instructions -->",
                          "- [ ] 200 tests passed", self.quotes[1], "> [!NOTE]", self.quotes[2]])
        self.assertEqual(briefs.excerpts(body), self.quotes[:2])
        raw = dict(self.raw, result={"ref": 0, "zh": ""})
        self.assertIsNone(briefs.validate(raw, self.quotes, self.url)["result"])

    def test_seed_links_and_claims(self):
        for key, brief in briefs.REVIEWED.items():
            if key.startswith("arxiv:"):
                self.assertEqual(brief["url"].split("/")[-1].split("v")[0], key[6:])
            else:
                self.assertEqual(brief["url"], key)
            for field in briefs.FIELDS:
                section = brief[field]
                if field == "result" and not section:
                    continue
                self.assertTrue(briefs.chinese(section["text"]))
                self.assertTrue(section["quotes"])
                sources = " ".join(section["quotes"]).replace(chr(92), "")
                for number in re.findall(r"\d+(?:\.\d+)?%?", section["text"]):
                    self.assertIn(number, sources, key)
            self.assertTrue(briefs.chinese(brief["practice"]))

    @patch("briefs.download")
    def test_bound_original_to_arxiv_or_merged_pr(self, download):
        download.return_value = b"<feed><entry><id>http://arxiv.org/abs/2501.00001v2</id><summary>Full text</summary></entry></feed>"
        paper = dict(kind="paper", key="arxiv:2501.00001")
        self.assertEqual(briefs.original(paper, briefs.abstracts([paper])), (self.url, "Full text"))
        pr = dict(kind="pr", key="https://github.com/owner/repo/pull/3")
        download.return_value = json.dumps(dict(html_url=pr["key"], merged_at=None, body="Not merged"))
        with self.assertRaises(ValueError):
            briefs.original(pr, {})

    def test_recovery_keeps_brief_and_skips_reprocessing(self):
        with TemporaryDirectory() as work, patch.object(tracker, "DB", Path(work) / "tracker.sqlite3"):
            item = tracker.item("paper", "GRPO", "Original", "arXiv", self.url, "2025-01-01")
            item["brief"] = briefs.validate(self.raw, self.quotes, self.url)
            restore(dict(items=[item], sources=[]))
            snapshot = tracker.dashboard()
            self.assertEqual(snapshot["items"][0]["brief"], item["brief"])
            self.assertEqual(briefs.shortlist(snapshot), [])
            with tracker.connect() as db:
                tracker.save_items(db, [dict(item, title="Revision")])
            self.assertNotIn("brief", tracker.dashboard()["items"][0])
