"""worktree 保留策略：只清已完成任务，按天数与数量上限删除目录并保留分支。"""

import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from bitlink import worktree


def _task(task_id, status, days_ago, now):
    path_holder = {"id": task_id, "status": status}
    if days_ago is None:
        path_holder["updated_at"] = None
    else:
        path_holder["updated_at"] = (now - timedelta(days=days_ago)).isoformat()
    return path_holder


class WorktreePruneTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = os.path.join(self.tmp.name, "repo")
        self.worktrees = os.path.join(self.tmp.name, "data", "worktrees")
        self.data_dir = os.path.join(self.tmp.name, "data")
        os.makedirs(self.root, exist_ok=True)
        os.makedirs(self.worktrees, exist_ok=True)
        self.now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
        self.removed_paths = []

    def _make(self, task_id, status, days_ago, now=None):
        now = now or self.now
        path = os.path.join(self.worktrees, task_id)
        os.makedirs(path, exist_ok=True)
        task = _task(task_id, status, days_ago, now)
        task["worktree_path"] = path
        return task

    def _remove(self, project_root, path):
        self.removed_paths.append(path)
        import shutil

        shutil.rmtree(path, ignore_errors=True)
        return True

    def test_retention_removes_only_old_done_tasks(self):
        tasks = [
            self._make("old-done", "done", 10),
            self._make("new-done", "done", 2),
            self._make("old-failed", "failed", 30),
            self._make("old-running", "running", 30),
        ]
        with mock.patch.object(worktree, "remove_worktree", side_effect=self._remove):
            removed = worktree.prune_worktrees(
                self.root, self.worktrees, self.data_dir, tasks,
                keep_days_done=7, max_count=0, now=self.now,
            )
        self.assertEqual([item["task_id"] for item in removed], ["old-done"])
        self.assertEqual(removed[0]["reason"], "retention")
        self.assertTrue(os.path.isdir(os.path.join(self.worktrees, "new-done")))
        self.assertTrue(os.path.isdir(os.path.join(self.worktrees, "old-failed")))
        self.assertTrue(os.path.isdir(os.path.join(self.worktrees, "old-running")))

    def test_max_count_removes_oldest_done_first(self):
        tasks = [
            self._make("done-new", "done", 1),
            self._make("done-mid", "done", 5),
            self._make("done-old", "done", 9),
            self._make("failed-oldest", "failed", 100),
        ]
        with mock.patch.object(worktree, "remove_worktree", side_effect=self._remove):
            removed = worktree.prune_worktrees(
                self.root, self.worktrees, self.data_dir, tasks,
                keep_days_done=0, max_count=2, now=self.now,
            )
        self.assertEqual([item["task_id"] for item in removed], ["done-old", "done-mid"])
        self.assertTrue(all(item["reason"] == "max_count" for item in removed))
        self.assertTrue(os.path.isdir(os.path.join(self.worktrees, "done-new")))
        self.assertTrue(os.path.isdir(os.path.join(self.worktrees, "failed-oldest")))

    def test_live_marker_blocks_cleanup(self):
        task = self._make("busy-done", "done", 30)
        with mock.patch.object(worktree.running, "read_marker", return_value={"pid": 999}):
            with mock.patch.object(worktree.running, "pid_is_alive", return_value=True):
                with mock.patch.object(worktree, "remove_worktree", side_effect=self._remove):
                    removed = worktree.prune_worktrees(
                        self.root, self.worktrees, self.data_dir, [task],
                        keep_days_done=7, max_count=0, now=self.now,
                    )
        self.assertEqual(removed, [])
        self.assertTrue(os.path.isdir(os.path.join(self.worktrees, "busy-done")))

    def test_disabled_rules_do_nothing(self):
        task = self._make("old-done", "done", 100)
        with mock.patch.object(worktree, "remove_worktree", side_effect=self._remove):
            removed = worktree.prune_worktrees(
                self.root, self.worktrees, self.data_dir, [task],
                keep_days_done=0, max_count=0, now=self.now,
            )
        self.assertEqual(removed, [])


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
