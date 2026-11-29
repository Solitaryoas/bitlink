"""看板快照与变更广播：快照要么带数据、要么带错误，不能静默返回空。"""

import json
import os
import shutil
import sqlite3
import tempfile
import time
import unittest

from bitlink import db, live


def _data_dir():
    data_dir = tempfile.mkdtemp(prefix="bitlink-live-")
    conn = db.connect(data_dir)
    db.migrate(conn)
    conn.execute(
        "INSERT INTO tasks(id, title, description, acceptance, status, blocked_by,"
        " attempt_count, max_attempts, created_at, updated_at) VALUES"
        "('t1', '第一张卡', '描述', '{\"items\": []}', 'ready', '[]', 0, 3,"
        " '2026-11-29T00:00:00+00:00', '2026-11-29T00:00:00+00:00')"
    )
    conn.execute(
        "INSERT INTO attempts(task_id, attempt_no, phase, started_at) VALUES"
        "('t1', 1, 'running', '2026-11-29T00:00:00+00:00')"
    )
    conn.close()
    return data_dir


class BoardSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.data_dir = _data_dir()
        self.addCleanup(shutil.rmtree, self.data_dir, True)
        self.project = {"path": self.data_dir, "name": "demo", "data_dir": self.data_dir}

    def test_snapshot_carries_tasks_and_stats(self):
        snapshot = live.board_snapshot([self.project])
        entry = snapshot["projects"][0]
        self.assertIsNone(entry["error"])
        self.assertEqual([task["id"] for task in entry["tasks"]], ["t1"])
        self.assertEqual(entry["stats"]["tasks_total"], 1)
        self.assertEqual(entry["tasks"][0]["title"], "第一张卡")

    def test_unreadable_data_dir_reports_error_instead_of_failing(self):
        broken = {"path": "X:/nope", "name": "broken", "data_dir": os.path.join(self.data_dir, "nope")}
        snapshot = live.board_snapshot([self.project, broken])
        self.assertIsNotNone(snapshot["projects"][1]["error"])
        self.assertEqual(snapshot["projects"][1]["tasks"], [])
        # 一个项目坏掉不影响另一个
        self.assertEqual(len(snapshot["projects"][0]["tasks"]), 1)

    def test_fingerprint_ignores_generated_at_but_sees_task_changes(self):
        first = live.board_snapshot([self.project])
        second = live.board_snapshot([self.project])
        self.assertNotEqual(first["generated_at"], "")  # 时间戳存在
        self.assertEqual(live.fingerprint(first), live.fingerprint(second))

        conn = db.connect(self.data_dir)
        with conn:
            conn.execute("UPDATE tasks SET status = 'done' WHERE id = 't1'")
        conn.close()
        self.assertNotEqual(live.fingerprint(first), live.fingerprint(live.board_snapshot([self.project])))


class WatcherTest(unittest.TestCase):
    def setUp(self):
        self.data_dir = _data_dir()
        self.addCleanup(shutil.rmtree, self.data_dir, True)
        self.project = {"path": self.data_dir, "name": "demo", "data_dir": self.data_dir}

    def test_subscriber_gets_current_snapshot_immediately(self):
        watcher = live.Watcher(lambda: live.board_snapshot([self.project]))
        channel = watcher.subscribe()
        first = channel.get(timeout=1)
        self.assertEqual(first["type"], "snapshot")
        self.assertEqual(len(first["snapshot"]["projects"]), 1)

    def test_change_is_broadcast_once_and_quiet_afterwards(self):
        watcher = live.Watcher(lambda: live.board_snapshot([self.project]))
        channel = watcher.subscribe()
        channel.get(timeout=1)  # 初始快照
        self.assertFalse(watcher.refresh())

        conn = db.connect(self.data_dir)
        with conn:
            conn.execute("UPDATE tasks SET status = 'done' WHERE id = 't1'")
        conn.close()

        self.assertTrue(watcher.refresh())
        event = channel.get(timeout=1)
        self.assertEqual(event["snapshot"]["projects"][0]["tasks"][0]["status"], "done")
        # 没变化不再推：客户端不会每秒被刷一次
        self.assertFalse(watcher.refresh())
        time.sleep(0.05)
        self.assertTrue(channel.empty())

    def test_unsubscribe_stops_delivery(self):
        watcher = live.Watcher(lambda: live.board_snapshot([self.project]))
        channel = watcher.subscribe()
        channel.get(timeout=1)
        watcher.unsubscribe(channel)
        conn = db.connect(self.data_dir)
        with conn:
            conn.execute("UPDATE tasks SET status = 'done' WHERE id = 't1'")
        conn.close()
        watcher.refresh()
        self.assertTrue(channel.empty())

    def test_slow_subscriber_keeps_latest_snapshot(self):
        watcher = live.Watcher(lambda: live.board_snapshot([self.project]))
        channel = watcher.subscribe()
        channel.get(timeout=1)
        for index in range(live.QUEUE_SIZE + 4):
            conn = db.connect(self.data_dir)
            with conn:
                conn.execute("UPDATE tasks SET title = ? WHERE id = 't1'", ("第%d次" % index,))
            conn.close()
            watcher.refresh()
        # 队列满时丢最旧的：留下的必须是最新那份，而不是卡在第一次变更
        newest = None
        while not channel.empty():
            newest = channel.get_nowait()
        self.assertIsNotNone(newest)
        self.assertGreaterEqual(channel.qsize(), 0)
        self.assertEqual(newest["snapshot"]["projects"][0]["tasks"][0]["title"], "第%d次" % (live.QUEUE_SIZE + 3))


class StaticRootTest(unittest.TestCase):
    def test_static_root_is_none_or_has_index(self):
        root = live.static_root()
        if root is not None:
            self.assertTrue(os.path.isfile(os.path.join(root, "index.html")))


if __name__ == "__main__":
    unittest.main()
