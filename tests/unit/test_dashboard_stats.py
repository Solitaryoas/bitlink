"""看板统计：一次通过率、耗时、归因与评分。

重点不是数字好不好看，而是「没有这一列」与「全是 0」不能混为一谈：
只读连接不会跑迁移，旧库缺 review_score 时必须返回 None。
"""

import sqlite3
import unittest

from bitlink import dashboard


def _conn(score_column):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(
        "CREATE TABLE tasks (id TEXT PRIMARY KEY, status TEXT, attempt_count INTEGER);"
        "CREATE TABLE attempts (task_id TEXT, phase TEXT, review_verdict TEXT,"
        " review_category TEXT, started_at TEXT, ended_at TEXT);"
    )
    if score_column:
        conn.execute("ALTER TABLE attempts ADD COLUMN review_score INTEGER")
    return conn


class StatsTest(unittest.TestCase):
    def test_empty_database_returns_none_not_zero(self):
        conn = _conn(True)
        self.addCleanup(conn.close)
        stats = dashboard.summary_stats(conn)
        self.assertEqual(stats["tasks_total"], 0)
        self.assertIsNone(stats["first_pass_rate"])
        self.assertIsNone(stats["avg_attempts"])
        self.assertIsNone(stats["avg_review_score"])
        self.assertIsNone(stats["avg_attempt_seconds"])

    def test_first_pass_rate_counts_tasks_done_in_one_attempt(self):
        conn = _conn(True)
        self.addCleanup(conn.close)
        conn.executescript(
            "INSERT INTO tasks VALUES ('a', 'done', 1);"
            "INSERT INTO tasks VALUES ('b', 'done', 3);"
            "INSERT INTO tasks VALUES ('c', 'failed', 2);"
        )
        stats = dashboard.summary_stats(conn)
        self.assertEqual(stats["tasks_total"], 3)
        self.assertEqual(stats["done"], 2)
        self.assertEqual(stats["first_pass"], 1)
        self.assertEqual(stats["first_pass_rate"], 0.5)
        self.assertEqual(stats["avg_attempts"], 2.0)

    def test_scores_and_categories_are_aggregated(self):
        conn = _conn(True)
        self.addCleanup(conn.close)
        conn.executescript(
            "INSERT INTO attempts VALUES ('a', 'passed', 'pass', '', NULL, NULL, 90);"
            "INSERT INTO attempts VALUES ('b', 'rejected', 'reject', 'execute', NULL, NULL, 30);"
            "INSERT INTO attempts VALUES ('b', 'passed', 'pass', '', NULL, NULL, 80);"
            "INSERT INTO attempts VALUES ('c', 'rejected', 'reject', 'criteria', NULL, NULL, -1);"
        )
        stats = dashboard.summary_stats(conn)
        # 只对给了分的取平均：90 + 30 + 80
        self.assertEqual(stats["avg_review_score"], 66.7)
        self.assertEqual(stats["reviewed_without_score"], 1)
        self.assertEqual(stats["reject_categories"], {"criteria": 1, "execute": 1})

    def test_missing_score_column_is_none_not_zero(self):
        """旧库没有 review_score 时，平均分是「不知道」而不是「0 分」。"""
        conn = _conn(False)
        self.addCleanup(conn.close)
        conn.executescript(
            "INSERT INTO attempts VALUES ('a', 'passed', 'pass', '', NULL, NULL);"
        )
        stats = dashboard.summary_stats(conn)
        self.assertIsNone(stats["avg_review_score"])
        self.assertEqual(stats["reviewed_without_score"], 1)

    def test_missing_category_column_still_counts_as_unknown(self):
        conn = _conn(True)
        self.addCleanup(conn.close)
        conn.execute("ALTER TABLE attempts DROP COLUMN review_category")
        conn.executescript(
            "INSERT INTO attempts (task_id, phase, review_verdict) VALUES ('a', 'rejected', 'reject');"
        )
        stats = dashboard.summary_stats(conn)
        self.assertEqual(stats["reject_categories"], {"unknown": 1})

    def test_static_reviews_are_counted_separately(self):
        """静态闸门的判定不算 reviewer 的产出，要能单独数出来。"""
        conn = _conn(True)
        self.addCleanup(conn.close)
        conn.execute("ALTER TABLE attempts ADD COLUMN review_mode TEXT")
        conn.executescript(
            "INSERT INTO attempts VALUES ('a', 'passed', 'pass', '', NULL, NULL, -1, 'static');"
            "INSERT INTO attempts VALUES ('b', 'passed', 'pass', '', NULL, NULL, 80, 'model');"
        )
        stats = dashboard.summary_stats(conn)
        self.assertEqual(stats["static_reviews"], 1)
        self.assertEqual(stats["avg_review_score"], 80.0)

    def test_missing_mode_column_counts_zero_not_error(self):
        """旧库没有 review_mode：静态判定数是 0，但不许因此报错或算进模型审查。"""
        conn = _conn(True)
        self.addCleanup(conn.close)
        conn.executescript(
            "INSERT INTO attempts VALUES ('a', 'passed', 'pass', '', NULL, NULL, 90);"
        )
        stats = dashboard.summary_stats(conn)
        self.assertEqual(stats["static_reviews"], 0)

    def test_attempt_seconds_average(self):
        conn = _conn(True)
        self.addCleanup(conn.close)
        conn.executescript(
            "INSERT INTO attempts VALUES ('a', 'passed', 'pass', '', "
            "'2026-11-29T10:00:00+00:00', '2026-11-29T10:01:40+00:00', 90);"
            "INSERT INTO attempts VALUES ('b', 'passed', 'pass', '', "
            "'2026-11-29T10:00:00+00:00', '2026-11-29T10:03:20+00:00', 90);"
        )
        stats = dashboard.summary_stats(conn)
        self.assertEqual(stats["avg_attempt_seconds"], 150.0)

    def test_unsandboxed_executions_are_counted(self):
        """隔离强度是安全口径：bypass 跑过几次必须数得出来。"""
        conn = _conn(True)
        self.addCleanup(conn.close)
        conn.execute("ALTER TABLE attempts ADD COLUMN exec_sandbox TEXT")
        conn.executescript(
            "INSERT INTO attempts VALUES ('a', 'passed', 'pass', '', NULL, NULL, -1, 'bypass');"
            "INSERT INTO attempts VALUES ('b', 'passed', 'pass', '', NULL, NULL, -1, 'service');"
            "INSERT INTO attempts VALUES ('c', 'rejected', 'reject', 'execute', NULL, NULL, -1, 'bypass');"
        )
        stats = dashboard.summary_stats(conn)
        self.assertEqual(stats["unsandboxed_executions"], 2)

    def test_missing_sandbox_column_counts_zero(self):
        conn = _conn(True)
        self.addCleanup(conn.close)
        conn.executescript(
            "INSERT INTO attempts VALUES ('a', 'passed', 'pass', '', NULL, NULL, 90);"
        )
        stats = dashboard.summary_stats(conn)
        self.assertEqual(stats["unsandboxed_executions"], 0)


if __name__ == "__main__":
    unittest.main()


class TaskEventsTest(unittest.TestCase):
    """详情页「动态」：不存在的卡回 None（→404），存在的卡按 old→new 返回并解析 payload。"""

    def _conn(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.executescript(
            "CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT);"
            "CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT,"
            " at TEXT, actor TEXT, type TEXT, payload TEXT);"
        )
        return conn

    def test_missing_task_returns_none(self):
        conn = self._conn()
        self.addCleanup(conn.close)
        self.assertIsNone(dashboard.task_events(conn, "nope"))

    def test_events_are_ordered_and_payload_decoded(self):
        conn = self._conn()
        self.addCleanup(conn.close)
        conn.execute("INSERT INTO tasks(id, title) VALUES ('t1', '卡')")
        conn.execute(
            "INSERT INTO events(task_id, at, actor, type, payload) VALUES"
            "('t1','a','worker','task_created','{\"title\": \"卡\"}')"
        )
        conn.execute(
            "INSERT INTO events(task_id, at, actor, type, payload) VALUES"
            "('t1','b','human','cancel',NULL)"
        )
        events = dashboard.task_events(conn, "t1")
        self.assertEqual([e["type"] for e in events], ["task_created", "cancel"])
        self.assertEqual(events[0]["payload"], {"title": "卡"})
        self.assertIsNone(events[1]["payload"])

    def test_undecodable_payload_returned_as_raw(self):
        conn = self._conn()
        self.addCleanup(conn.close)
        conn.execute("INSERT INTO tasks(id, title) VALUES ('t1', '卡')")
        conn.execute(
            "INSERT INTO events(task_id, at, actor, type, payload) VALUES"
            "('t1','a','worker','odd','not json{')"
        )
        events = dashboard.task_events(conn, "t1")
        self.assertEqual(events[0]["payload"], "not json{")
