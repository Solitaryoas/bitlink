"""提交详情：元信息、改动文件清单与提交内单文件 diff。"""

import os
import unittest

from bitlink import gitinfo
from tests.helpers.temp_repo import git, temp_repo


class CommitDetailTest(unittest.TestCase):
    def _second_commit(self, repo):
        with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
            handle.write("one\ntwo\n")
        git(repo, "add", "a.txt")
        git(repo, "commit", "-q", "-m", "feat: add a")
        with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
            handle.write("one\nTWO\n")
        with open(os.path.join(repo, "b.txt"), "w", encoding="utf-8") as handle:
            handle.write("b\n")
        git(repo, "add", ".")
        git(repo, "commit", "-q", "-m", "feat: tweak a and add b")
        return git(repo, "rev-parse", "HEAD").stdout.strip()

    def test_commit_detail_lists_files_and_counts(self):
        with temp_repo() as repo:
            sha = self._second_commit(repo)
            payload = gitinfo.commit_detail(repo, sha)
            self.assertEqual(payload["sha"], sha)
            self.assertEqual(payload["subject"], "feat: tweak a and add b")
            self.assertEqual(payload["parents"], [git(repo, "rev-parse", "HEAD~1").stdout.strip()])
            self.assertFalse(payload["is_merge"])
            files = {item["path"]: item for item in payload["files"]}
            self.assertEqual(set(files), {"a.txt", "b.txt"})
            self.assertEqual(files["a.txt"]["status"], "M")
            self.assertEqual(files["a.txt"]["additions"], 1)
            self.assertEqual(files["a.txt"]["deletions"], 1)
            self.assertEqual(files["b.txt"]["status"], "A")
            self.assertEqual(payload["total_additions"], 2)

    def test_commit_detail_supports_short_sha_and_root_commit(self):
        with temp_repo() as repo:
            root_sha = git(repo, "rev-parse", "HEAD").stdout.strip()
            payload = gitinfo.commit_detail(repo, root_sha[:7])
            self.assertEqual(payload["sha"], root_sha)
            self.assertEqual(payload["parents"], [])
            files = {item["path"]: item for item in payload["files"]}
            self.assertIn("README.md", files)
            self.assertEqual(files["README.md"]["status"], "A")

    def test_commit_file_diff_returns_patch_for_one_file(self):
        with temp_repo() as repo:
            sha = self._second_commit(repo)
            a_diff = gitinfo.commit_file_diff(repo, sha, "a.txt")
            self.assertIn("-two", a_diff["diff"])
            self.assertIn("+TWO", a_diff["diff"])
            self.assertNotIn("b.txt", a_diff["diff"])

            b_diff = gitinfo.commit_file_diff(repo, sha, "b.txt")
            self.assertIn("+b", b_diff["diff"])

            root_sha = git(repo, "rev-list", "--max-parents=0", "HEAD").stdout.strip()
            readme = gitinfo.commit_file_diff(repo, root_sha, "README.md")
            self.assertIn("+# temp repo", readme["diff"])

    def test_merge_commit_compares_first_parent(self):
        with temp_repo() as repo:
            base = git(repo, "branch", "--show-current").stdout.strip()
            git(repo, "checkout", "-q", "-b", "side")
            with open(os.path.join(repo, "side.txt"), "w", encoding="utf-8") as handle:
                handle.write("side\n")
            git(repo, "add", "side.txt")
            git(repo, "commit", "-q", "-m", "side")
            git(repo, "checkout", "-q", base)
            with open(os.path.join(repo, "main.txt"), "w", encoding="utf-8") as handle:
                handle.write("main\n")
            git(repo, "add", "main.txt")
            git(repo, "commit", "-q", "-m", "main")
            git(repo, "merge", "--no-ff", "-m", "merge side", "side")

            sha = git(repo, "rev-parse", "HEAD").stdout.strip()
            payload = gitinfo.commit_detail(repo, sha)
            self.assertTrue(payload["is_merge"])
            self.assertEqual(len(payload["parents"]), 2)
            self.assertEqual([item["path"] for item in payload["files"]], ["side.txt"])

            diff = gitinfo.commit_file_diff(repo, sha, "side.txt")
            self.assertIn("+side", diff["diff"])

    def test_rejects_invalid_and_missing_sha(self):
        with temp_repo() as repo:
            with self.assertRaises(gitinfo.GitInfoError) as ctx:
                gitinfo.commit_detail(repo, "--all")
            self.assertEqual(ctx.exception.reason, "sha_invalid")

            with self.assertRaises(gitinfo.GitInfoError) as ctx:
                gitinfo.commit_detail(repo, "deadbeef")
            self.assertEqual(ctx.exception.reason, "sha_not_found")

    def test_file_diff_rejects_path_outside_repo(self):
        with temp_repo() as repo:
            sha = git(repo, "rev-parse", "HEAD").stdout.strip()
            with self.assertRaises(gitinfo.GitInfoError) as ctx:
                gitinfo.commit_file_diff(repo, sha, "../outside.txt")
            self.assertEqual(ctx.exception.reason, "file_invalid")


if __name__ == "__main__":
    unittest.main()
