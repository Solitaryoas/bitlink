"""文件监听：去抖合并、忽略目录与订阅推送。"""

import os
import tempfile
import time
import unittest

from bitlink import gitwatch


class DebounceTest(unittest.TestCase):
    def test_touch_is_debounced_into_one_version(self):
        watcher = gitwatch.GitWatcher()
        root = os.path.realpath(tempfile.mkdtemp(prefix="bitlink-watch-"))
        try:
            for _ in range(5):
                watcher.touch(root)
            self.assertEqual(watcher.version(root), 0)
            deadline = time.monotonic() + 3
            while watcher.version(root) == 0 and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertEqual(watcher.version(root), 1)
        finally:
            try:
                os.rmdir(root)
            except OSError:
                pass

    def test_subscriber_receives_version(self):
        watcher = gitwatch.GitWatcher()
        root = os.path.realpath(tempfile.mkdtemp(prefix="bitlink-watch-"))
        try:
            channel = watcher.subscribe(root)
            watcher.touch(root)
            self.assertEqual(channel.get(timeout=3), 1)
            watcher.unsubscribe(root, channel)
            with self.assertRaises(Exception):
                channel.get_nowait()
        finally:
            try:
                os.rmdir(root)
            except OSError:
                pass


class IgnoreTest(unittest.TestCase):
    def test_ignores_build_and_dependency_dirs(self):
        self.assertTrue(gitwatch._ignored("D:/repo/node_modules/react/index.js"))
        self.assertTrue(gitwatch._ignored("D:/repo/web/dist/assets/a.js"))
        self.assertTrue(gitwatch._ignored("D:/repo/.git/objects/ab/cdef"))
        self.assertTrue(gitwatch._ignored("D:/repo/bitlink/__pycache__/a.pyc"))
        self.assertFalse(gitwatch._ignored("D:/repo/web/src/App.tsx"))
        # index 由读操作与编辑器刷新反复重写，忽略掉避免自触发
        self.assertTrue(gitwatch._ignored("D:/repo/.git/index"))
        self.assertTrue(gitwatch._ignored("D:/repo/.git/index.lock"))
        self.assertFalse(gitwatch._ignored("D:/repo/.git/HEAD"))

    def test_version_without_watcher_is_zero(self):
        original = gitwatch.WATCHER
        gitwatch.WATCHER = None
        try:
            self.assertEqual(gitwatch.version("D:/whatever"), 0)
            self.assertFalse(gitwatch.watching("D:/whatever"))
            self.assertFalse(gitwatch.ensure("D:/whatever"))
        finally:
            gitwatch.WATCHER = original


if __name__ == "__main__":
    unittest.main()
