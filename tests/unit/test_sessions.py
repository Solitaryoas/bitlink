"""会话快照：常驻对话与任务执行会话的聚合。"""

import json
import os
import shutil
import tempfile
import unittest
from unittest import mock

from bitlink import chat, db, hub, sessions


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


def _insert_task(data_dir, task_id, status, attempt_no=1, **task_fields):
    conn = db.connect(data_dir)
    fields = {
        "id": task_id,
        "title": f"任务 {task_id}",
        "description": "",
        "acceptance": '{"items": []}',
        "status": status,
        "blocked_by": "[]",
        "attempt_count": attempt_no,
        "max_attempts": 3,
        "timeout_seconds": 1800,
        "created_at": "2026-11-29T00:00:00+00:00",
        "updated_at": "2026-11-29T00:00:00+00:00",
    }
    fields.update(task_fields)
    columns = ", ".join(fields)
    marks = ", ".join("?" for _ in fields)
    conn.execute(f"INSERT INTO tasks({columns}) VALUES({marks})", tuple(fields.values()))
    conn.close()


def _insert_attempt(data_dir, task_id, attempt_no=1, **fields):
    conn = db.connect(data_dir)
    payload = {
        "task_id": task_id,
        "attempt_no": attempt_no,
        "phase": "running",
        "started_at": "2026-11-29T00:00:00+00:00",
    }
    payload.update(fields)
    columns = ", ".join(payload)
    marks = ", ".join("?" for _ in payload)
    conn.execute(f"INSERT INTO attempts({columns}) VALUES({marks})", tuple(payload.values()))
    conn.close()


class SessionsTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-sessions-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)
        self.data_dir = os.path.join(self.home, "proj")
        self.root = os.path.join(self.home, "repo")
        os.makedirs(self.root, exist_ok=True)
        _init_project(self.data_dir, self.root)
        self.project = {"path": self.root, "name": "repo", "data_dir": self.data_dir}
        self.store = hub.HubStore.open()
        self.addCleanup(self.store.close)

    def test_conversation_source_is_separated(self):
        self.store.upsert_conversation("hub-1", self.root, self.root, "中枢")
        self.store.upsert_conversation("chat-1", self.root, self.root, "对话", source="chat")
        hub_rows = self.store.list_conversations(source="hub")
        self.assertEqual([row["session_id"] for row in hub_rows], ["hub-1"])
        chat_rows = self.store.list_conversations(source="chat")
        self.assertEqual([row["session_id"] for row in chat_rows], ["chat-1"])

    def test_active_chat_turn_marks_conversation_active(self):
        self.store.upsert_conversation("chat-1", self.root, self.root, "对话", source="chat")
        turn = {
            "turn_id": "turn-1",
            "project_path": self.root,
            "session_id": "chat-1",
            "model": "workbuddy/deepseek-v4.1-flash",
            "permission_mode": "workspace-write",
            "started_at": "2026-11-29T00:00:00+00:00",
            "last_event_at": "2026-11-29T00:00:10+00:00",
            "pid": 1234,
            "running": True,
        }
        with mock.patch.object(chat, "active_turns", return_value=[turn]):
            snapshot = sessions.snapshot(self.store, projects=[self.project])
        conversation = snapshot["conversations"][0]
        self.assertEqual(conversation["status"], "active")
        self.assertEqual(conversation["turn"]["turn_id"], "turn-1")
        self.assertEqual(conversation["source"], "chat")

    def test_live_execution_session_read_from_events_jsonl(self):
        _insert_task(self.data_dir, "task-1", db.STATUS_RUNNING)
        _insert_attempt(self.data_dir, "task-1")
        attempt_dir = os.path.join(self.data_dir, "attempts", "task-1", "1")
        os.makedirs(attempt_dir, exist_ok=True)
        with open(os.path.join(attempt_dir, "events.jsonl"), "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"type": "thread.started", "thread_id": "exec-live"}) + "\n")
        from bitlink import running

        running.write_marker(self.data_dir, "task-1", pid=os.getpid())
        self.addCleanup(running.clear_marker, self.data_dir, "task-1")

        with mock.patch("bitlink.running.pid_is_alive", return_value=True):
            snapshot = sessions.snapshot(self.store, projects=[self.project])
        execution = snapshot["executions"][0]
        self.assertEqual(execution["task_id"], "task-1")
        self.assertEqual(execution["exec_session_id"], "exec-live")
        self.assertTrue(execution["pid_alive"])
        self.assertEqual(execution["status"], "running")

    def test_conversations_outside_project_list_are_hidden(self):
        self.store.upsert_conversation("gone", os.path.join(self.home, "gone"), self.root, "旧会话", source="chat")
        self.store.upsert_conversation("chat-1", self.root, self.root, "仓库内会话", source="chat")
        snapshot = sessions.snapshot(self.store, projects=[self.project])
        self.assertEqual([item["session_id"] for item in snapshot["conversations"]], ["chat-1"])
        self.assertEqual(snapshot["conversations"][0]["label"], "仓库内会话")
        self.assertEqual(sessions._clean_label("坏\udc80标签", "repo"), "repo · 会话")

    def test_recent_execution_carries_both_sessions(self):
        _insert_task(self.data_dir, "task-2", db.STATUS_DONE)
        _insert_attempt(
            self.data_dir,
            "task-2",
            phase="passed",
            exec_session_id="exec-old",
            review_session_id="review-old",
            started_at="2026-11-29T00:00:00+00:00",
            ended_at="2026-11-29T00:01:00+00:00",
        )
        snapshot = sessions.snapshot(self.store, projects=[self.project])
        recent = snapshot["recent"][0]
        self.assertEqual(recent["exec_session_id"], "exec-old")
        self.assertEqual(recent["review_session_id"], "review-old")
        self.assertEqual(recent["duration_seconds"], 60)

    def test_broken_project_reports_error_without_failing(self):
        broken = {"path": os.path.join(self.home, "missing"), "name": "missing", "data_dir": os.path.join(self.home, "missing")}
        snapshot = sessions.snapshot(self.store, projects=[self.project, broken])
        self.assertTrue(snapshot["errors"])
        self.assertEqual(snapshot["errors"][0]["project"], "missing")


if __name__ == "__main__":
    unittest.main()
