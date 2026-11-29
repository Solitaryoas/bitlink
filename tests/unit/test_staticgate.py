"""小 diff 静态闸门：只判机器能判的三件事。"""

import os
import tempfile
import unittest

from bitlink import staticgate


PATCH_OK = """diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,2 +1,3 @@
 # Demo
+写一句用法
 more
"""

PATCH_TWO_FILES = PATCH_OK + """--- a/docs/faq.md
+++ b/docs/faq.md
@@ -0,0 +1 @@
+问答
"""


def report(files, evidence=None):
    if evidence is None:
        evidence = [{"command": "pytest -q", "exit_code": 0, "output_digest": "12 passed"}]
    return {"status": "completed", "summary": "s", "evidence": evidence, "files_changed": files}


class ParsePatchTest(unittest.TestCase):
    def test_counts_changed_lines_and_files(self):
        lines, files = staticgate.parse_patch(PATCH_TWO_FILES)
        self.assertEqual(lines, 2)  # 两个文件各新增一行
        self.assertEqual(files, {"README.md", "docs/faq.md"})

    def test_headers_are_not_counted(self):
        lines, files = staticgate.parse_patch(PATCH_OK)
        self.assertEqual(lines, 1)
        self.assertEqual(files, {"README.md"})

    def test_empty_patch(self):
        self.assertEqual(staticgate.parse_patch(""), (0, set()))


class EvaluateTest(unittest.TestCase):
    def test_pass_when_files_and_evidence_match(self):
        result = staticgate.evaluate(report(["README.md"]), PATCH_OK)
        self.assertEqual(result["verdict"], "pass")
        self.assertEqual(result["category"], "")
        self.assertEqual(result["lines"], 1)

    def test_reject_when_changed_file_not_declared(self):
        result = staticgate.evaluate(report(["README.md"]), PATCH_TWO_FILES)
        self.assertEqual(result["verdict"], "reject")
        self.assertEqual(result["category"], "execute")
        self.assertIn("未声明", result["reason"])

    def test_reject_when_declared_file_not_changed(self):
        result = staticgate.evaluate(report(["README.md", "extra.md"]), PATCH_OK)
        self.assertEqual(result["verdict"], "reject")
        self.assertIn("声明了没改的文件", result["reason"])

    def test_reject_when_evidence_unverifiable(self):
        result = staticgate.evaluate(report(["README.md"], evidence=["看着没问题"]), PATCH_OK)
        self.assertEqual(result["verdict"], "reject")
        self.assertEqual(result["category"], "criteria")
        self.assertIn("可复核证据", result["reason"])

    def test_reject_when_patch_is_empty(self):
        result = staticgate.evaluate(report([]), "")
        self.assertEqual(result["verdict"], "reject")
        self.assertEqual(result["category"], "parse")

    def test_backslash_and_dot_prefix_are_normalized(self):
        result = staticgate.evaluate(report([".\\README.md"]), PATCH_OK)
        self.assertEqual(result["verdict"], "pass")
        self.assertEqual(result["files"], ["README.md"])


class ShouldGateTest(unittest.TestCase):
    def test_threshold_zero_disables_gate(self):
        self.assertFalse(staticgate.should_gate(3, 0))
        self.assertFalse(staticgate.should_gate(0, 0))

    def test_gate_requires_small_but_nonzero_diff(self):
        self.assertTrue(staticgate.should_gate(5, 20))
        self.assertTrue(staticgate.should_gate(20, 20))
        self.assertFalse(staticgate.should_gate(21, 20))
        # 空 diff 不交给闸门：交给 reviewer 或按契约失败，别用它冒充「检查过了」
        self.assertFalse(staticgate.should_gate(0, 20))

    def test_bad_threshold_disables_gate(self):
        self.assertFalse(staticgate.should_gate(5, "abc"))
        self.assertFalse(staticgate.should_gate(5, None))


if __name__ == "__main__":
    unittest.main()
