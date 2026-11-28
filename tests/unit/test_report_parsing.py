"""报告解析：模型输出不一定是纯 JSON，load_report 要能提取并规范化。"""

import json
import os
import tempfile
import unittest

from bitlink import report as report_module
from bitlink.daemon import load_report


REPORT = {
    "status": "completed",
    "summary": "done",
    "evidence": ["pytest: 3 passed"],
    "files_changed": ["a.py"],
    "blockers": [],
}


class LoadReportTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self._tmp.name, "report.json")

    def tearDown(self):
        self._tmp.cleanup()

    def write(self, text):
        with open(self.path, "w", encoding="utf-8") as handle:
            handle.write(text)

    def test_plain_json_is_accepted(self):
        self.write(json.dumps(REPORT))
        payload, error = load_report(self.path)
        self.assertIsNone(error)
        self.assertEqual(payload["summary"], "done")

    def test_prose_with_embedded_json_is_accepted(self):
        self.write("Task done.\n" + json.dumps(REPORT) + "\n希望有帮助。")
        payload, error = load_report(self.path)
        self.assertIsNone(error)
        self.assertEqual(payload["files_changed"], ["a.py"])

    def test_markdown_fenced_json_is_accepted(self):
        self.write("```json\n" + json.dumps(REPORT) + "\n```")
        payload, error = load_report(self.path)
        self.assertIsNone(error)
        self.assertEqual(payload["status"], "completed")

    def test_alias_fields_are_normalized_and_rewritten(self):
        self.write(
            json.dumps(
                {
                    "status": "completed",
                    "summary": "done",
                    "verification": [{"command": "ls", "output": "a.py"}],
                    "changes": [{"path": "a.py", "action": "created"}],
                }
            )
        )
        payload, error = load_report(self.path)
        self.assertIsNone(error)
        self.assertEqual(payload["blockers"], [])
        self.assertEqual(len(payload["evidence"]), 1)
        self.assertIn("a.py", payload["files_changed"][0])
        with open(self.path, "r", encoding="utf-8") as handle:
            rewritten = json.load(handle)
        self.assertTrue(
            {"status", "summary", "evidence", "files_changed", "blockers"} <= set(rewritten)
        )
        self.assertNotIn("changes", rewritten)
        self.assertNotIn("verification", rewritten)

    def test_invalid_status_enum_is_rejected(self):
        payload = dict(REPORT)
        payload["status"] = "done"
        self.write(json.dumps(payload))
        _, error = load_report(self.path)
        self.assertEqual(error, "report_invalid")

    def test_blank_evidence_items_count_as_empty(self):
        payload = dict(REPORT)
        payload["evidence"] = ["", "  "]
        self.write(json.dumps(payload))
        normalized, error = load_report(self.path)
        self.assertIsNone(error)
        self.assertEqual(normalized["evidence"], [])

    def test_garbage_is_rejected(self):
        self.write("这里是结论，没有 JSON。")
        payload, error = load_report(self.path)
        self.assertIsNone(payload)
        self.assertEqual(error, "report_invalid")

    def test_missing_file(self):
        payload, error = load_report(self.path)
        self.assertIsNone(payload)
        self.assertEqual(error, "report_missing")


class ObjectEvidenceTest(unittest.TestCase):
    """P0-3：evidence 从字符串升级为可复核的对象数组。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self._tmp.name, "report.json")

    def tearDown(self):
        self._tmp.cleanup()

    def load(self, evidence):
        report = dict(REPORT)
        report["evidence"] = evidence
        with open(self.path, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(report))
        return load_report(self.path)

    def test_object_evidence_is_kept_and_rewritten(self):
        evidence = [{"command": "pytest -q", "exit_code": 0, "output_digest": "42 passed"}]
        payload, error = self.load(evidence)
        self.assertIsNone(error)
        self.assertEqual(payload["evidence"], evidence)

        with open(self.path, "r", encoding="utf-8") as handle:
            on_disk = json.load(handle)
        self.assertEqual(on_disk["evidence"], evidence)

    def test_string_evidence_is_wrapped_not_dropped(self):
        payload, error = self.load(["tests: 3 passed"])
        self.assertIsNone(error)
        self.assertEqual(
            payload["evidence"],
            [{"command": "", "exit_code": None, "output_digest": "tests: 3 passed"}],
        )

    def test_evidence_aliases_and_string_exit_code(self):
        payload, error = self.load([{"cmd": "pytest", "exit": "0", "output": "ok"}])
        self.assertIsNone(error)
        self.assertEqual(
            payload["evidence"], [{"command": "pytest", "exit_code": 0, "output_digest": "ok"}]
        )

    def test_evidence_item_without_command_or_digest_is_dropped(self):
        payload, error = self.load([{"command": "", "output_digest": "  "}, ""])
        self.assertIsNone(error)
        self.assertEqual(payload["evidence"], [])


class VerifiableEvidenceTest(unittest.TestCase):
    """只有带命令与退出码的证据才可能被 review 复核。"""

    def test_command_and_exit_code_are_verifiable(self):
        payload = {
            "evidence": [{"command": "pytest -q", "exit_code": 0, "output_digest": "ok"}]
        }
        self.assertTrue(report_module.has_verifiable_evidence(payload))

    def test_digest_only_is_not_verifiable(self):
        payload = {"evidence": [{"command": "", "exit_code": None, "output_digest": "ok"}]}
        self.assertFalse(report_module.has_verifiable_evidence(payload))

    def test_command_without_exit_code_is_not_verifiable(self):
        payload = {"evidence": [{"command": "pytest -q", "exit_code": None, "output_digest": "ok"}]}
        self.assertFalse(report_module.has_verifiable_evidence(payload))

    def test_one_verifiable_item_is_enough(self):
        payload = {
            "evidence": [
                {"command": "", "exit_code": None, "output_digest": "手写的摘要"},
                {"command": "git status --short", "exit_code": 0, "output_digest": "干净"},
            ]
        }
        self.assertTrue(report_module.has_verifiable_evidence(payload))

    def test_empty_evidence_is_not_verifiable(self):
        self.assertFalse(report_module.has_verifiable_evidence({"evidence": []}))


class LoadReportPersistTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self._tmp.name, "report.json")

    def tearDown(self):
        self._tmp.cleanup()

    def write(self, payload):
        with open(self.path, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False)

    def read(self):
        with open(self.path, "r", encoding="utf-8") as handle:
            return handle.read()

    def test_persist_false_does_not_touch_the_file(self):
        self.write(
            {
                "status": "completed",
                "summary": "done",
                "evidence": ["pytest -q: 3 passed"],
                "files_changed": [],
                "blockers": [],
            }
        )
        before = self.read()

        payload, error = report_module.load_report(self.path, persist=False)

        self.assertIsNone(error)
        self.assertEqual(payload["evidence"][0]["output_digest"], "pytest -q: 3 passed")
        self.assertEqual(self.read(), before)

    def test_persist_normalizes_atomically(self):
        self.write(
            {
                "status": "completed",
                "summary": "done",
                "evidence": [{"cmd": "pytest -q", "exit": "0", "output": "42 passed"}],
                "files_changed": [],
                "blockers": [],
            }
        )

        payload, error = report_module.load_report(self.path)

        self.assertIsNone(error)
        self.assertEqual(payload["evidence"][0]["exit_code"], 0)
        self.assertFalse(os.path.exists(self.path + ".tmp"))
        with open(self.path, "r", encoding="utf-8") as handle:
            on_disk = json.load(handle)
        self.assertEqual(on_disk["evidence"][0]["command"], "pytest -q")
        self.assertEqual(on_disk["evidence"][0]["exit_code"], 0)


if __name__ == "__main__":
    unittest.main()
