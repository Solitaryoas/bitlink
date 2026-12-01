"""git 读写：状态拆分、暂存/提交/丢弃、分支动作与安全校验。"""

import os
import shutil
import tempfile
import unittest

from bitlink import gitinfo, gitops
from tests.helpers.temp_repo import git, temp_repo


class GitStatusTest(unittest.TestCase):
    def test_status_splits_staged_unstaged_untracked_and_conflicts(self):
        with temp_repo() as repo:
            with open(os.path.join(repo, "README.md"), "a", encoding="utf-8") as handle:
                handle.write("worktree\n")
            with open(os.path.join(repo, "untracked.txt"), "w", encoding="utf-8") as handle:
                handle.write("new\n")
            with open(os.path.join(repo, "staged.txt"), "w", encoding="utf-8") as handle:
                handle.write("staged\n")
            git(repo, "add", "staged.txt")

            payload = gitinfo.status(repo)
            changes = {item["path"]: item for item in payload["changes"]}
            self.assertTrue(changes["staged.txt"]["staged"])
            self.assertFalse(changes["staged.txt"]["unstaged"])
            self.assertTrue(changes["untracked.txt"]["untracked"])
            self.assertFalse(changes["untracked.txt"]["staged"])
            self.assertTrue(changes["README.md"]["unstaged"])
            self.assertFalse(changes["README.md"]["staged"])
            self.assertEqual(payload["conflicts"], [])

    def test_status_reports_conflict_and_detached(self):
        with temp_repo() as repo:
            base = git(repo, "branch", "--show-current").stdout.strip()
            git(repo, "checkout", "-q", "-b", "other")
            with open(os.path.join(repo, "README.md"), "w", encoding="utf-8") as handle:
                handle.write("other\n")
            git(repo, "commit", "-q", "-am", "other")
            git(repo, "checkout", "-q", base)
            with open(os.path.join(repo, "README.md"), "w", encoding="utf-8") as handle:
                handle.write("base\n")
            git(repo, "commit", "-q", "-am", "base")
            git(repo, "merge", "other")

            payload = gitinfo.status(repo)
            self.assertIn("README.md", payload["conflicts"])
            self.assertEqual(payload["operation"]["kind"], "merge")

            git(repo, "merge", "--abort")
            head = git(repo, "rev-parse", "HEAD").stdout.strip()
            git(repo, "checkout", "-q", "--detach", head)
            payload = gitinfo.status(repo)
            self.assertTrue(payload["detached"])

    def test_graph_returns_parents_and_refs(self):
        with temp_repo() as repo:
            payload = gitinfo.graph(repo, limit=10)
            self.assertEqual(len(payload["commits"]), 1)
            commit = payload["commits"][0]
            self.assertEqual(commit["subject"], "init")
            self.assertEqual(commit["parents"], [])

    def test_status_rejects_non_git_directory(self):
        outside = tempfile.mkdtemp(prefix="bitlink-not-a-repo-")
        self.addCleanup(shutil.rmtree, outside, True)
        with self.assertRaises(gitinfo.GitInfoError) as ctx:
            gitinfo.status(outside)
        self.assertEqual(ctx.exception.reason, "not_git_repo")


class GitOpsTest(unittest.TestCase):
    def test_stage_commit_and_log(self):
        with temp_repo() as repo:
            with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
                handle.write("a\n")

            result = gitops.run_action(repo, "stage", {"paths": ["a.txt"]})
            self.assertTrue(result["status"]["changes"][0]["staged"])

            result = gitops.run_action(
                repo, "commit", {"message": "feat: add a", "stage_all": False}
            )
            self.assertEqual(result["status"]["commits"][0]["subject"], "feat: add a")
            self.assertFalse(result["status"]["dirty"])
            self.assertEqual(result["status"]["ahead"], 0)

    def test_unstage_and_discard_require_confirm(self):
        with temp_repo() as repo:
            with open(os.path.join(repo, "README.md"), "a", encoding="utf-8") as handle:
                handle.write("change\n")
            gitops.run_action(repo, "stage", {"paths": ["README.md"]})

            result = gitops.run_action(repo, "unstage", {"paths": ["README.md"]})
            self.assertTrue(result["status"]["changes"][0]["unstaged"])

            with self.assertRaises(gitops.GitActionError) as ctx:
                gitops.run_action(repo, "discard", {"paths": ["README.md"]})
            self.assertEqual(ctx.exception.reason, "confirm.required")

            result = gitops.run_action(
                repo, "discard", {"paths": ["README.md"], "confirm": True}
            )
            self.assertFalse(result["status"]["dirty"])

    def test_branch_create_checkout_and_delete(self):
        with temp_repo() as repo:
            result = gitops.run_action(repo, "branch_create", {"name": "feat/x"})
            self.assertEqual(result["status"]["branch"], "feat/x")

            base = git(repo, "branch", "--list", "master").stdout.strip()
            target = "master" if base else "main"
            result = gitops.run_action(repo, "branch_checkout", {"name": target})
            self.assertEqual(result["status"]["branch"], target)

            result = gitops.run_action(repo, "branch_delete", {"name": "feat/x"})
            self.assertNotIn("feat/x", result["status"]["branches"])

    def test_rejects_path_traversal_and_unknown_action(self):
        with temp_repo() as repo:
            with self.assertRaises(gitops.GitActionError) as ctx:
                gitops.run_action(repo, "stage", {"paths": ["../outside.txt"]})
            self.assertEqual(ctx.exception.reason, "file_invalid")

            with self.assertRaises(gitops.GitActionError) as ctx:
                gitops.run_action(repo, "rm -rf", {})
            self.assertEqual(ctx.exception.reason, "action.invalid")

    def test_resolve_ours_marks_conflict_resolved(self):
        with temp_repo() as repo:
            base = git(repo, "branch", "--show-current").stdout.strip()
            git(repo, "checkout", "-q", "-b", "other")
            with open(os.path.join(repo, "README.md"), "w", encoding="utf-8") as handle:
                handle.write("other\n")
            git(repo, "commit", "-q", "-am", "other")
            git(repo, "checkout", "-q", base)
            with open(os.path.join(repo, "README.md"), "w", encoding="utf-8") as handle:
                handle.write("base\n")
            git(repo, "commit", "-q", "-am", "base")
            git(repo, "merge", "other")

            result = gitops.run_action(repo, "resolve_ours", {"paths": ["README.md"]})
            self.assertNotIn("README.md", result["status"]["conflicts"])


if __name__ == "__main__":
    unittest.main()
