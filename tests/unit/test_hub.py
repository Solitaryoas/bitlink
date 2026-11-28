"""中枢库：项目扫描、消息队列、判定与会话读写。"""

import os
import shutil
import tempfile
import unittest
from unittest import mock

from helpers.temp_repo import temp_repo
from bitlink import db, hub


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


if __name__ == "__main__":
    unittest.main()
