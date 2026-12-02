"""git 快照缓存：被监听时按版本号命中，写操作后主动失效。"""

import os
import unittest

from bitlink import gitinfo
from tests.helpers.temp_repo import temp_repo


class _StubWatcher:
    enabled = True

    def __init__(self):
        self.versions = {}

    def version(self, root):
        return self.versions.get(os.path.realpath(root), 0)

    def watching(self, root):
        return True

    def bump(self, root):
        key = os.path.realpath(root)
        self.versions[key] = self.versions.get(key, 0) + 1


class GitCacheTest(unittest.TestCase):
    def setUp(self):
        self.stub = _StubWatcher()
        self.original = gitinfo.gitwatch.WATCHER
        gitinfo.gitwatch.WATCHER = self.stub

    def tearDown(self):
        gitinfo.gitwatch.WATCHER = self.original
        gitinfo._CACHE.clear()

    def test_same_version_hits_cache(self):
        with temp_repo() as repo:
            with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
                handle.write("a\n")

            first = gitinfo.status(repo)
            second = gitinfo.status(repo)
            self.assertIs(first, second)
            self.assertEqual(len(second["changes"]), 1)

    def test_version_bump_recomputes(self):
        with temp_repo() as repo:
            first = gitinfo.status(repo)
            self.assertEqual(len(first["changes"]), 0)

            with open(os.path.join(repo, "b.txt"), "w", encoding="utf-8") as handle:
                handle.write("b\n")
            self.stub.bump(repo)

            second = gitinfo.status(repo)
            self.assertIsNot(first, second)
            self.assertEqual([item["path"] for item in second["changes"]], ["b.txt"])

    def test_invalidate_drops_cache(self):
        with temp_repo() as repo:
            first = gitinfo.status(repo)
            gitinfo.invalidate(repo)
            second = gitinfo.status(repo)
            self.assertIsNot(first, second)

    def test_without_watcher_never_caches(self):
        with temp_repo() as repo:
            gitinfo.gitwatch.WATCHER = None
            try:
                first = gitinfo.status(repo)
                second = gitinfo.status(repo)
                self.assertIsNot(first, second)
            finally:
                gitinfo.gitwatch.WATCHER = self.stub

    def test_lite_and_full_use_separate_entries(self):
        with temp_repo() as repo:
            lite = gitinfo.status(repo, lite=True)
            full = gitinfo.status(repo, lite=False)
            self.assertEqual(lite["commits"], [])
            self.assertEqual(len(full["commits"]), 1)
            self.assertIsNot(lite, full)


if __name__ == "__main__":
    unittest.main()
