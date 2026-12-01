"""常驻调度 Manager：项目守护、巡检快照与停止。"""

import json
import os
import shutil
import tempfile
import threading
import time
import unittest
from unittest import mock

from bitlink import db, manager


def _init_project(data_dir, root):
    os.makedirs(data_dir, exist_ok=True)
    conn = db.connect(data_dir)
    db.migrate(conn)
    conn.execute(
        "INSERT INTO meta(key, value) VALUES('project_root', ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (root,),
    )
    conn.close()


class FakeWorker:
    def __init__(self, config):
        self.config = config
        self.started = threading.Event()
        self.release = threading.Event()
        self.stopped = False

    def run(self):
        self.started.set()
        self.release.wait(5)

    def stop(self):
        self.stopped = True
        self.release.set()


class ManagerTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-manager-")
        self.addCleanup(shutil.rmtree, self.home, True)
        self.root = os.path.join(self.home, "repo")
        self.data_dir = os.path.join(self.home, "proj")
        os.makedirs(self.root, exist_ok=True)
        _init_project(self.data_dir, self.root)
        self.project = {"path": self.root, "name": "repo", "data_dir": self.data_dir}
        self.workers = []

    def _manager(self, **kwargs):
        def factory(config):
            worker = FakeWorker(config)
            self.workers.append(worker)
            return worker

        options = {
            "projects_provider": lambda: [self.project],
            "worker_factory": factory,
            "config_loader": lambda path: {
                "project_root": path,
                "data_dir": self.data_dir,
                "concurrency": 2,
            },
            "home": self.home,
            "interval_seconds": 0.2,
        }
        options.update(kwargs)
        instance = manager.Manager(**options)
        self.addCleanup(instance._shutdown)
        return instance

    def test_status_snapshot_without_state_is_stopped(self):
        snapshot = manager.status_snapshot(self.home)
        self.assertFalse(snapshot["running"])
        self.assertFalse(snapshot["stale"])
        self.assertEqual(snapshot["projects"], [])
        self.assertEqual(snapshot["totals"]["projects"], 0)

    def test_poll_once_starts_worker_and_writes_running_state(self):
        instance = self._manager()
        instance.poll_once()
        self.assertTrue(self.workers[0].started.wait(2))
        snapshot = manager.status_snapshot(self.home)
        self.assertEqual(len(snapshot["projects"]), 1)
        project = snapshot["projects"][0]
        self.assertEqual(project["state"], "running")
        self.assertTrue(project["thread_alive"])
        self.assertEqual(project["slots"]["total"], 2)
        self.assertTrue(snapshot["running"])
        self.assertEqual(snapshot["totals"]["projects"], 1)
        self.assertIn("worker.started", [event["kind"] for event in snapshot["events"]])

    def test_stop_stops_managed_worker(self):
        instance = self._manager()
        instance.poll_once()
        self.assertTrue(self.workers[0].started.wait(2))
        instance.stop()
        instance._shutdown()
        self.assertTrue(self.workers[0].stopped)

    def test_run_writes_started_and_stopped_events(self):
        instance = self._manager(max_iterations=1, interval_seconds=0.01)
        instance.run()
        snapshot = manager.status_snapshot(self.home)
        self.assertFalse(snapshot["running"])
        self.assertEqual(len(snapshot["projects"]), 1)
        self.assertFalse(snapshot["projects"][0]["thread_alive"])
        kinds = [event["kind"] for event in snapshot["events"]]
        self.assertIn("manager.started", kinds)
        self.assertIn("manager.stopped", kinds)
        self.assertIn("worker.started", kinds)

    def test_dead_worker_restarts_then_gives_up(self):
        class QuickExitWorker:
            def __init__(self, config):
                self.config = config

            def run(self):
                return None

            def stop(self):
                return None

        instance = self._manager(worker_factory=QuickExitWorker, max_restarts=1)
        instance.poll_once()
        time.sleep(0.02)
        instance.poll_once()
        time.sleep(0.02)
        instance.poll_once()
        snapshot = manager.status_snapshot(self.home)
        project = snapshot["projects"][0]
        self.assertEqual(project["state"], "failed")
        self.assertEqual(project["restart_count"], 1)
        self.assertIn("worker.gave_up", [event["kind"] for event in snapshot["events"]])


class AtomicWriteTest(unittest.TestCase):
    """manager.json 被杀毒/读取方短暂锁住时不能拖垮巡检进程。"""

    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-manager-state-")
        self.addCleanup(shutil.rmtree, self.home, True)
        self.path = os.path.join(self.home, "manager.json")

    def _assert_written(self):
        with open(self.path, encoding="utf-8") as handle:
            self.assertEqual(json.load(handle), {"running": True})
        leftovers = [name for name in os.listdir(self.home) if ".tmp-" in name]
        self.assertEqual(leftovers, [])

    def test_replace_permission_error_retries_then_succeeds(self):
        real_replace = os.replace
        calls = {"count": 0}

        def flaky(source, target):
            calls["count"] += 1
            if calls["count"] <= 2:
                raise PermissionError(13, "被占用", target)
            return real_replace(source, target)

        with mock.patch("bitlink.manager.os.replace", side_effect=flaky):
            manager._atomic_write(self.path, {"running": True})
        self.assertEqual(calls["count"], 3)
        self._assert_written()

    def test_replace_always_locked_falls_back_to_in_place(self):
        with mock.patch("bitlink.manager.os.replace", side_effect=PermissionError(13, "被占用")), \
                mock.patch("bitlink.manager.time.sleep"):
            manager._atomic_write(self.path, {"running": True})
        self._assert_written()


if __name__ == "__main__":
    unittest.main()
