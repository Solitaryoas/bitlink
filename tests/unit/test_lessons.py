"""慢环：把打回归因聚合成能注入提示词的经验。"""

import sqlite3
import unittest

from bitlink import lessons


def _conn(category_column=True, score_column=False):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(
        "CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT);"
        "CREATE TABLE attempts (task_id TEXT, phase TEXT, review_verdict TEXT,"
        " review_reason TEXT, review_category TEXT, started_at TEXT);"
    )
    return conn


def _seed(conn, rows):
    for row in rows:
        conn.execute(
            "INSERT INTO attempts VALUES (?, 'rejected', 'reject', ?, ?, ?)",
            row,
        )


class CollectLessonsTest(unittest.TestCase):
    def test_empty_database_has_no_lessons(self):
        conn = _conn()
        self.addCleanup(conn.close)
        self.assertEqual(lessons.collect_lessons(conn), [])

    def test_groups_by_category_and_keeps_samples(self):
        conn = _conn()
        self.addCleanup(conn.close)
        conn.execute("INSERT INTO tasks VALUES ('a', '卡A', 'ready')")
        conn.execute("INSERT INTO tasks VALUES ('b', '卡B', 'ready')")
        _seed(
            conn,
            [
                ("a", "改动文件未声明", "execute", "2026-11-29T01:00:00+00:00"),
                ("b", "验收标准不可验证", "criteria", "2026-11-29T02:00:00+00:00"),
                ("a", "改了不该改的", "execute", "2026-11-29T03:00:00+00:00"),
            ],
        )
        result = lessons.collect_lessons(conn)
        by_category = {item["category"]: item for item in result}
        self.assertEqual(by_category["execute"]["count"], 2)
        self.assertEqual(by_category["criteria"]["count"], 1)
        # 样例按时间倒序，拼上卡标题，能看懂「哪张卡因为什么被打回」
        self.assertIn("改了不该改的", by_category["execute"]["samples"][0])
        self.assertIn("卡A", by_category["execute"]["samples"][0])

    def test_limit_zero_disables_lessons(self):
        conn = _conn()
        self.addCleanup(conn.close)
        _seed(conn, [("a", "x", "execute", "2026-11-29T01:00:00+00:00")])
        self.assertEqual(lessons.collect_lessons(conn, 0), [])

    def test_limit_caps_number_of_categories(self):
        conn = _conn()
        self.addCleanup(conn.close)
        _seed(
            conn,
            [
                ("a", "一", "execute", "2026-11-29T01:00:00+00:00"),
                ("a", "二", "criteria", "2026-11-29T02:00:00+00:00"),
                ("a", "三", "parse", "2026-11-29T03:00:00+00:00"),
            ],
        )
        self.assertEqual(len(lessons.collect_lessons(conn, 2)), 2)

    def test_missing_category_column_falls_back_to_unknown(self):
        """旧库没有 review_category：归到 unknown，而不是抛错或丢掉。"""
        conn = _conn()
        self.addCleanup(conn.close)
        conn.execute("ALTER TABLE attempts DROP COLUMN review_category")
        conn.execute(
            "INSERT INTO attempts VALUES ('a', 'rejected', 'reject', '说不清', '2026-11-29T01:00:00+00:00')"
        )
        result = lessons.collect_lessons(conn)
        self.assertEqual(result[0]["category"], "unknown")
        self.assertEqual(result[0]["count"], 1)

    def test_long_sample_is_truncated(self):
        conn = _conn()
        self.addCleanup(conn.close)
        _seed(conn, [("a", "很长的理由" * 100, "execute", "2026-11-29T01:00:00+00:00")])
        sample = lessons.collect_lessons(conn)[0]["samples"][0]
        self.assertLessEqual(len(sample), lessons.MAX_SAMPLE_CHARS + 1)
        self.assertTrue(sample.endswith("…"))

    def test_multiline_reason_is_flattened(self):
        conn = _conn()
        self.addCleanup(conn.close)
        _seed(conn, [("a", "第一行\n第二行", "execute", "2026-11-29T01:00:00+00:00")])
        sample = lessons.collect_lessons(conn)[0]["samples"][0]
        self.assertNotIn("\n", sample)


class RenderLessonsTest(unittest.TestCase):
    def test_empty_lessons_render_nothing(self):
        """没有经验就不占提示词预算。"""
        self.assertEqual(lessons.render_lessons([]), "")

    def test_renders_labels_counts_and_samples(self):
        text = lessons.render_lessons(
            [{"category": "execute", "label": "执行偏离", "count": 3, "samples": ["上次这样"]}]
        )
        self.assertIn("历史打回经验", text)
        self.assertIn("执行偏离：3 次", text)
        self.assertIn("上次这样", text)


if __name__ == "__main__":
    unittest.main()
