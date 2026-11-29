"""人工干预动作：状态机只有一份，CLI 与看板共用。"""

import tempfile
import unittest

from bitlink import actions, db


def make_repo(data_dir):
    conn = db.connect(data_dir)
    db.migrate(conn)
    return db.Repository(conn)


def make_task(repo, task_id="t1", status=db.STATUS_READY):
    repo.create_cards(
        [
            {
                "id": task_id,
                "title": "卡",
                "description": "描述",
                "acceptance": "test -f README.md",
                "blocked_by": [],
                "max_attempts": 3,
                "timeout_seconds": None,
            }
        ]
    )
    if status != db.STATUS_READY:
        repo.transition(task_id, [db.STATUS_READY], status)
    return task_id


class ApplyActionTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.repo = make_repo(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)
        self.addCleanup(self.repo.close)

    def test_cancel_moves_ready_task_to_cancelled(self):
        task_id = make_task(self.repo)
        result = actions.apply_action(self.repo, task_id, "cancel")
        self.assertEqual(result["from"], db.STATUS_READY)
        self.assertEqual(result["to"], db.STATUS_CANCELLED)
        self.assertEqual(self.repo.get_task(task_id)["status"], db.STATUS_CANCELLED)

    def test_retry_moves_failed_task_back_to_ready_and_clears_reason(self):
        task_id = make_task(self.repo, status=db.STATUS_FAILED)
        self.repo.transition(task_id, [db.STATUS_FAILED], db.STATUS_FAILED, block_reason="炸了")
        actions.apply_action(self.repo, task_id, "retry")
        task = self.repo.get_task(task_id)
        self.assertEqual(task["status"], db.STATUS_READY)
        self.assertIsNone(task["block_reason"])

    def test_approve_requires_review_and_records_note(self):
        task_id = make_task(self.repo, status=db.STATUS_REVIEW)
        actions.apply_action(self.repo, task_id, "approve", note="人工看过")
        self.assertEqual(self.repo.get_task(task_id)["status"], db.STATUS_DONE)
        events = self.repo.conn.execute(
            "SELECT type, actor, payload FROM events WHERE task_id = ? ORDER BY id DESC LIMIT 1",
            (task_id,),
        ).fetchone()
        self.assertEqual(events["type"], "approve")
        self.assertEqual(events["actor"], "human")
        self.assertIn("人工看过", events["payload"])

    def test_reject_keeps_reason_in_event(self):
        task_id = make_task(self.repo, status=db.STATUS_REVIEW)
        actions.apply_action(self.repo, task_id, "reject", reason="验收标准没覆盖")
        self.assertEqual(self.repo.get_task(task_id)["status"], db.STATUS_READY)
        payload = self.repo.conn.execute(
            "SELECT payload FROM events WHERE task_id = ? ORDER BY id DESC LIMIT 1", (task_id,)
        ).fetchone()["payload"]
        self.assertIn("验收标准没覆盖", payload)

    def test_approve_on_ready_task_is_refused(self):
        task_id = make_task(self.repo)
        with self.assertRaises(actions.ActionError) as caught:
            actions.apply_action(self.repo, task_id, "approve")
        self.assertEqual(caught.exception.code, "state.not_allowed")
        self.assertIn("不允许 approve", caught.exception.message)
        self.assertEqual(self.repo.get_task(task_id)["status"], db.STATUS_READY)

    def test_unknown_task_and_action(self):
        with self.assertRaises(actions.ActionError) as caught:
            actions.apply_action(self.repo, "nope", "cancel")
        self.assertEqual(caught.exception.code, "tasks.not_found")

        task_id = make_task(self.repo)
        with self.assertRaises(actions.ActionError) as caught:
            actions.apply_action(self.repo, task_id, "explode")
        self.assertEqual(caught.exception.code, "action.unknown")

    def test_cancel_is_not_allowed_after_done(self):
        task_id = make_task(self.repo, status=db.STATUS_REVIEW)
        actions.apply_action(self.repo, task_id, "approve")
        with self.assertRaises(actions.ActionError) as caught:
            actions.apply_action(self.repo, task_id, "cancel")
        self.assertEqual(caught.exception.code, "state.not_allowed")


class ActionTableTest(unittest.TestCase):
    def test_every_action_targets_a_real_status(self):
        known = {
            db.STATUS_READY,
            db.STATUS_RUNNING,
            db.STATUS_REVIEW,
            db.STATUS_DONE,
            db.STATUS_FAILED,
            db.STATUS_BLOCKED,
            db.STATUS_CANCELLED,
        }
        for name, spec in actions.ACTIONS.items():
            self.assertIn(spec["to"], known, name)
            self.assertTrue(set(spec["expect"]).issubset(known), name)


if __name__ == "__main__":
    unittest.main()
