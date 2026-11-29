"""中枢库：项目扫描、消息队列、判定与会话读写。"""

import os
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from helpers.temp_repo import temp_repo
from bitlink import config, db, hub


class HubTestBase(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)

    def init_project(self, root):
        data_dir = os.path.join(self.home, "proj-" + os.path.basename(root))
        os.makedirs(data_dir, exist_ok=True)
        repo = db.Repository(db.connect(data_dir))
        try:
            db.migrate(repo.conn)
            repo.set_meta("project_root", root)
            repo.set_meta("base_ref", "deadbeef")
        finally:
            repo.close()
        return data_dir


class ScanProjectsTest(HubTestBase):
    def test_finds_initialized_projects_only(self):
        with temp_repo() as repo_path:
            data_dir = self.init_project(repo_path)
            os.makedirs(os.path.join(self.home, "empty-dir"), exist_ok=True)
            found = hub.scan_projects()
            self.assertEqual([item["path"] for item in found], [repo_path])
            self.assertEqual(found[0]["data_dir"], data_dir)
            self.assertEqual(found[0]["name"], os.path.basename(repo_path))

    def test_missing_root_is_skipped(self):
        data_dir = os.path.join(self.home, "gone")
        os.makedirs(data_dir, exist_ok=True)
        repo = db.Repository(db.connect(data_dir))
        try:
            db.migrate(repo.conn)
            repo.set_meta("project_root", os.path.join(self.home, "does-not-exist"))
        finally:
            repo.close()
        self.assertEqual(hub.scan_projects(), [])


class MessageQueueTest(HubTestBase):
    def test_claim_is_fifo_and_marks_classifying(self):
        store = hub.HubStore.open()
        self.addCleanup(store.close)
        first = store.add_message("第一条")
        second = store.add_message("第二条")

        claimed = store.claim_next_message()
        self.assertEqual(claimed["id"], first)
        self.assertEqual(claimed["status"], hub.MESSAGE_CLASSIFYING)
        self.assertEqual(store.claim_next_message()["id"], second)
        self.assertIsNone(store.claim_next_message())

        store.set_message(second, hub.MESSAGE_DONE)
        self.assertEqual(store.get_message(second)["status"], hub.MESSAGE_DONE)

    def test_empty_text_rejected(self):
        store = hub.HubStore.open()
        self.addCleanup(store.close)
        with self.assertRaises(ValueError):
            store.add_message("   ")


class DecisionAndConversationTest(HubTestBase):
    def test_decision_roundtrip_decodes_result(self):
        store = hub.HubStore.open()
        self.addCleanup(store.close)
        message_id = store.add_message("看看类型检查")
        decision_id = store.add_decision(
            message_id, "/repo", "task", None, "需要改代码", "加个 typecheck"
        )
        store.finish_decision(decision_id, "done", {"cards": ["a1"]})

        decision = store.get_decision(message_id)
        self.assertEqual(decision["mode"], "task")
        self.assertEqual(decision["status"], "done")
        self.assertEqual(decision["result"], {"cards": ["a1"]})

    def test_conversation_upsert_keeps_first_label(self):
        store = hub.HubStore.open()
        self.addCleanup(store.close)
        store.upsert_conversation("s1", "/repo", "/repo", "第一句")
        store.upsert_conversation("s1", "/repo", "/tmp/other", None)

        conversation = store.get_conversation("s1")
        self.assertEqual(conversation["last_cwd"], "/tmp/other")
        self.assertEqual(conversation["label"], "第一句")
        self.assertEqual(len(store.list_conversations("/repo")), 1)


class ClaimMessageTest(HubTestBase):
    def test_claims_only_the_named_message(self):
        store = hub.HubStore.open()
        self.addCleanup(store.close)
        first = store.add_message("先入队")
        second = store.add_message("后入队")

        claimed = store.claim_message(second)

        self.assertEqual(claimed["id"], second)
        self.assertEqual(store.get_message(second)["status"], hub.MESSAGE_CLASSIFYING)
        self.assertEqual(store.get_message(first)["status"], hub.MESSAGE_PENDING)
        self.assertIsNone(store.claim_message(second))

    def test_unknown_message_returns_none(self):
        store = hub.HubStore.open()
        self.addCleanup(store.close)
        self.assertIsNone(store.claim_message("f" * 32))


class ReclaimStaleTest(HubTestBase):
    def set_updated_at(self, store, message_id, moment):
        with store._lock:
            store.conn.execute(
                "UPDATE messages SET updated_at = ? WHERE id = ?", (moment, message_id)
            )

    def test_reclaims_only_stale_middle_states(self):
        store = hub.HubStore.open()
        self.addCleanup(store.close)
        stale = store.add_message("卡住的")
        fresh = store.add_message("刚认领的")
        done = store.add_message("已经跑完的")
        store.claim_message(stale)
        store.claim_message(fresh)
        store.set_message(done, hub.MESSAGE_DONE)
        old = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
        self.set_updated_at(store, stale, old)
        self.set_updated_at(store, done, old)

        reclaimed = store.reclaim_stale(3600)

        self.assertEqual(reclaimed, 1)
        stale_message = store.get_message(stale)
        self.assertEqual(stale_message["status"], hub.MESSAGE_PENDING)
        self.assertIn("reclaimed", stale_message["error"])
        self.assertEqual(store.get_message(fresh)["status"], hub.MESSAGE_CLASSIFYING)
        self.assertEqual(store.get_message(done)["status"], hub.MESSAGE_DONE)

    def test_fresh_middle_state_is_kept(self):
        store = hub.HubStore.open()
        self.addCleanup(store.close)
        message_id = store.add_message("刚被认领")
        store.claim_message(message_id)

        self.assertEqual(store.reclaim_stale(3600), 0)


class HomeOverrideTest(HubTestBase):
    """`BITLINK_HOME` 必须同时搬走项目数据目录，否则中枢看不见项目。"""

    def test_default_data_dir_lives_under_bitlink_home(self):
        with temp_repo() as repo_path:
            data_dir = config.default_data_dir(repo_path)
            self.assertTrue(os.path.abspath(data_dir).startswith(os.path.abspath(self.home)))
            self.assertEqual(os.path.dirname(data_dir), os.path.abspath(self.home))

    def test_project_created_via_default_data_dir_is_scanned(self):
        with temp_repo() as repo_path:
            data_dir = config.default_data_dir(repo_path)
            os.makedirs(data_dir, exist_ok=True)
            repo = db.Repository(db.connect(data_dir))
            try:
                db.migrate(repo.conn)
                repo.set_meta("project_root", repo_path)
                repo.set_meta("base_ref", "deadbeef")
            finally:
                repo.close()
            found = hub.scan_projects()
            self.assertEqual([item["path"] for item in found], [repo_path])


class ProjectForDataDirTest(HubTestBase):
    """显式 `--data-dir` 指定的库不在扫描路径下，要能单独读出来。"""

    def make_project(self, repo_path, data_dir):
        os.makedirs(data_dir, exist_ok=True)
        repo = db.Repository(db.connect(data_dir))
        try:
            db.migrate(repo.conn)
            repo.set_meta("project_root", repo_path)
            repo.set_meta("base_ref", "deadbeef")
        finally:
            repo.close()

    def test_reads_project_registered_at_that_exact_directory(self):
        with temp_repo() as repo_path:
            data_dir = tempfile.mkdtemp(prefix="bitlink-explicit-")
            self.addCleanup(shutil.rmtree, data_dir, True)
            self.make_project(repo_path, data_dir)

            self.assertEqual(hub.scan_projects(), [])  # 根目录之外的库扫不到
            found = hub.project_for_data_dir(data_dir)
            self.assertIsNotNone(found)
            self.assertEqual(found["path"], repo_path)
            self.assertEqual(found["data_dir"], data_dir)

    def test_returns_none_when_directory_has_no_project(self):
        empty = os.path.join(self.home, "empty")
        os.makedirs(empty, exist_ok=True)

        self.assertIsNone(hub.project_for_data_dir(empty))
        self.assertIsNone(hub.project_for_data_dir(os.path.join(self.home, "missing")))


if __name__ == "__main__":
    unittest.main()
