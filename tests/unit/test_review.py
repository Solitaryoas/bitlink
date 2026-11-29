import json
import os
import sys
import tempfile
import unittest

from bitlink import review
from bitlink.review import ReviewResult

FAKE_REVIEW_SOURCE = r'''
import json
import os
import sys

args = sys.argv[1:]
log_path = os.environ.get("FAKE_REVIEW_ARGV_LOG")
if log_path:
    with open(log_path, "w", encoding="utf-8") as handle:
        json.dump(args, handle)

output_path = None
for index, value in enumerate(args):
    if value == "-o":
        output_path = args[index + 1]

print(
    json.dumps(
        {"type": "thread.started", "thread_id": os.environ.get("FAKE_REVIEW_SESSION", "review-session-1")}
    ),
    flush=True,
)

content = os.environ.get("FAKE_REVIEW_JSON")
if output_path and content:
    with open(output_path, "w", encoding="utf-8") as handle:
        handle.write(content)
'''

TASK = {
    "id": "task1",
    "title": "改 README",
    "description": "补一行说明",
    "acceptance": "README 含说明",
}


class reviewTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = self._tmp.name
        self.script = os.path.join(self.dir, "fake_review.py")
        with open(self.script, "w", encoding="utf-8") as handle:
            handle.write(FAKE_REVIEW_SOURCE)
        self.attempt_dir = os.path.join(self.dir, "attempt")
        self.argv_log = os.path.join(self.dir, "argv.json")

    def tearDown(self):
        self._tmp.cleanup()

    def make_reviewer(self, **env):
        base = {"FAKE_REVIEW_ARGV_LOG": self.argv_log}
        base.update(env)
        return review.CodexReviewer(
            executable=[sys.executable, self.script],
            project_root=self.dir,
            env=base,
        )

    def run_review(self, reviewer):
        return reviewer.review(
            TASK, self.dir, self.attempt_dir, os.path.join(self.dir, "diff.patch"), "report.json", 30
        )

    def test_ac5_review_uses_read_only_sandbox(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps({"verdict": "pass", "reason": "ok", "findings": []})
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "pass")
        with open(self.argv_log, "r", encoding="utf-8") as handle:
            argv = json.load(handle)
        self.assertEqual(argv[argv.index("-s") + 1], "read-only")
        self.assertNotIn("workspace-write", argv)
        self.assertNotIn("--dangerously-bypass-approvals-and-sandbox", argv)
        self.assertIn("--output-schema", argv)
        self.assertIn("验收标准", argv[-1])
        self.assertIn("README 含说明", argv[-1])

    def test_prose_with_embedded_json_is_accepted(self):
        body = {"verdict": "pass", "reason": "ok", "findings": []}
        reviewer = self.make_reviewer(FAKE_REVIEW_JSON="review 结论如下：\n" + json.dumps(body))
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "pass")
        self.assertEqual(result.reason, "ok")

    def test_prompt_inlines_diff_content(self):
        diff_path = os.path.join(self.dir, "diff.patch")
        with open(diff_path, "w", encoding="utf-8") as handle:
            handle.write("diff --git a/x.py b/x.py\n+print('hello')\n")
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps({"verdict": "pass", "reason": "ok", "findings": []})
        )
        self.run_review(reviewer)
        with open(self.argv_log, "r", encoding="utf-8") as handle:
            argv = json.load(handle)
        self.assertIn("print('hello')", argv[-1])
        self.assertIn("不要执行 git 命令", argv[-1])

    def test_ac5_review_session_differs_from_execution_session(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_SESSION="review-session-42",
            FAKE_REVIEW_JSON=json.dumps({"verdict": "pass", "reason": "ok", "findings": []}),
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.session_id, "review-session-42")
        self.assertNotEqual(result.session_id, "exec-session-1")
        self.assertTrue(os.path.isfile(result.jsonl_path))
        self.assertTrue(os.path.isfile(result.report_path))

    def test_reject_verdict_is_propagated(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps(
                {
                    "verdict": "reject",
                    "reason": "缺少测试证据",
                    "findings": [{"severity": "high", "message": "没有测试输出"}],
                }
            )
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "reject")
        self.assertEqual(result.reason, "缺少测试证据")
        self.assertEqual(len(result.findings), 1)

    def test_invalid_json_becomes_reject_with_readable_reason(self):
        reviewer = self.make_reviewer(FAKE_REVIEW_JSON="{not json")
        result = self.run_review(reviewer)
        self.assertIsInstance(result, ReviewResult)
        self.assertEqual(result.verdict, "reject")
        self.assertIn("review_output_invalid", result.reason)

    def test_missing_output_becomes_reject(self):
        reviewer = self.make_reviewer()
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "reject")
        self.assertEqual(result.reason, "review_output_missing")

    def test_unknown_verdict_becomes_reject(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps({"verdict": "maybe", "reason": "", "findings": []})
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "reject")
        self.assertIn("review_output_invalid", result.reason)

    def test_broken_json_with_unescaped_quotes_still_yields_verdict(self):
        """模型在 reason 里直接写双引号时 JSON 会坏掉，不能因此白烧一次尝试。"""
        body = (
            '{"verdict":"pass","reason":"补丁里写了 {"tasks": []} 这种字面量，'
            '与断言一致","findings":[]}'
        )
        reviewer = self.make_reviewer(FAKE_REVIEW_JSON=body)
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "pass")
        self.assertIn("review_output_repaired", result.reason)

    def test_skips_echoed_task_card_and_takes_verdict_object(self):
        echoed = json.dumps({"id": "task1", "title": "改 README"})
        body = json.dumps({"verdict": "pass", "reason": "ok", "findings": []})
        reviewer = self.make_reviewer(FAKE_REVIEW_JSON=f"{echoed}\n{body}")
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "pass")


    def test_reject_category_is_propagated(self):
        """P0-2：打回要能按 parse / execute / criteria 归因。"""
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps(
                {"verdict": "reject", "category": "parse", "reason": "验收标准不可测", "findings": []}
            )
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "reject")
        self.assertEqual(result.category, "parse")

    def test_missing_category_becomes_unknown(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps({"verdict": "reject", "reason": "不行", "findings": []})
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.category, "unknown")

    def test_misspelled_category_becomes_unknown(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps(
                {"verdict": "reject", "category": "infra", "reason": "不行", "findings": []}
            )
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.category, "unknown")

    def test_pass_carries_no_category(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps(
                {"verdict": "pass", "category": "execute", "reason": "ok", "findings": []}
            )
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.verdict, "pass")
        self.assertEqual(result.category, "")

    def test_missing_output_reject_has_unknown_category(self):
        reviewer = self.make_reviewer()
        result = self.run_review(reviewer)
        self.assertEqual(result.category, "unknown")

    def test_score_is_propagated(self):
        """P1：review 要给 0-100 粗分，否则只能数通过率，画不出趋势。"""
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps(
                {"verdict": "pass", "score": 87, "reason": "ok", "findings": []}
            )
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.score, 87)

    def test_missing_score_is_unknown_not_zero(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps({"verdict": "pass", "reason": "ok", "findings": []})
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.score, review.SCORE_UNKNOWN)

    def test_out_of_range_score_is_unknown(self):
        reviewer = self.make_reviewer(
            FAKE_REVIEW_JSON=json.dumps(
                {"verdict": "reject", "score": 150, "reason": "不行", "findings": []}
            )
        )
        result = self.run_review(reviewer)
        self.assertEqual(result.score, review.SCORE_UNKNOWN)

    def test_review_output_missing_score_is_unknown(self):
        result = self.run_review(self.make_reviewer())
        self.assertEqual(result.score, review.SCORE_UNKNOWN)


class ReviewPromptTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = self._tmp.name
        self.report_path = os.path.join(self.dir, "report.json")
        self.diff_path = os.path.join(self.dir, "diff.patch")
        with open(self.diff_path, "w", encoding="utf-8") as handle:
            handle.write("--- a/README.md\n+++ b/README.md\n")

    def tearDown(self):
        self._tmp.cleanup()

    def write_report(self, evidence):
        payload = {
            "status": "completed",
            "summary": "done",
            "evidence": evidence,
            "files_changed": [],
            "blockers": [],
        }
        with open(self.report_path, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False)
        return payload

    def test_prompt_flags_unverifiable_evidence(self):
        self.write_report(["pytest 全过"])

        prompt = review.build_review_prompt(TASK, self.dir, self.diff_path, self.report_path)

        self.assertIn("本次报告的可复核证据：无", prompt)
        self.assertIn("必须 reject，不留例外", prompt)
        self.assertNotIn("除非", prompt)

    def test_prompt_marks_verifiable_evidence(self):
        self.write_report(
            [{"command": "pytest -q", "exit_code": 0, "output_digest": "42 passed"}]
        )

        prompt = review.build_review_prompt(TASK, self.dir, self.diff_path, self.report_path)

        self.assertIn("本次报告的可复核证据：有", prompt)

    def test_missing_report_is_reported_as_unverifiable(self):
        prompt = review.build_review_prompt(
            TASK, self.dir, self.diff_path, os.path.join(self.dir, "nope.json")
        )

        self.assertIn("本次报告的可复核证据：无", prompt)
        self.assertIn("(报告不可读)", prompt)


if __name__ == "__main__":
    unittest.main()


class ScoreNormalizeTest(unittest.TestCase):
    """分数只做粗判：能解析成 0-100 才采纳，其余一律 unknown，不用 0 冒充。"""

    def test_integer_score_is_kept(self):
        self.assertEqual(review._normalize_score(87), 87)

    def test_bounds_are_inclusive(self):
        self.assertEqual(review._normalize_score(0), 0)
        self.assertEqual(review._normalize_score(100), 100)

    def test_numeric_string_is_parsed(self):
        self.assertEqual(review._normalize_score(" 72 "), 72)

    def test_out_of_range_is_unknown(self):
        self.assertEqual(review._normalize_score(101), review.SCORE_UNKNOWN)
        self.assertEqual(review._normalize_score(-3), review.SCORE_UNKNOWN)

    def test_missing_or_garbage_is_unknown(self):
        self.assertEqual(review._normalize_score(None), review.SCORE_UNKNOWN)
        self.assertEqual(review._normalize_score("很好"), review.SCORE_UNKNOWN)
        self.assertEqual(review._normalize_score(True), review.SCORE_UNKNOWN)


class ReviewPromptScoreTest(unittest.TestCase):
    def test_prompt_asks_for_score_and_shows_placeholder(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        diff_path = os.path.join(tmp.name, "diff.patch")
        report_path = os.path.join(tmp.name, "report.json")
        with open(diff_path, "w", encoding="utf-8") as handle:
            handle.write("--- a/README.md\n+++ b/README.md\n")
        with open(report_path, "w", encoding="utf-8") as handle:
            json.dump(
                {
                    "status": "completed",
                    "summary": "done",
                    "evidence": [{"command": "pytest -q", "exit_code": 0, "output_digest": "1 passed"}],
                    "files_changed": ["README.md"],
                    "blockers": [],
                },
                handle,
                ensure_ascii=False,
            )
        prompt = review.build_review_prompt(TASK, tmp.name, diff_path, report_path)
        self.assertIn("score", prompt)
        self.assertIn("0-100", prompt)
        self.assertIn('"score":0', prompt)
