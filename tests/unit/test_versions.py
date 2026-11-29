"""契约版本号：三个版本必须能被分辨，且随卡与尝试落库。"""

import unittest

from bitlink import versions


class VersionsTest(unittest.TestCase):
    def test_three_versions_are_distinct_and_named(self):
        payload = versions.as_dict()
        self.assertEqual(
            set(payload),
            {"plan_schema_version", "planner_prompt_version", "template_version"},
        )
        self.assertIsInstance(payload["plan_schema_version"], int)
        self.assertTrue(payload["planner_prompt_version"])
        self.assertTrue(payload["template_version"])
        # 三个版本各自独立：提示词改了不该让 plan 契约版本跳号
        self.assertNotEqual(payload["planner_prompt_version"], payload["template_version"])

    def test_unknown_version_is_empty_not_none(self):
        """人写的卡没有 planner 版本，用空串占位：库里 NULL 和 '' 混用会让分组多一格。"""
        self.assertEqual(versions.UNKNOWN_VERSION, "")


if __name__ == "__main__":
    unittest.main()
