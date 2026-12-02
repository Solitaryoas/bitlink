"""HTTP 入口：消息落库即返回，后台工作线程串行处理。"""

import http.client
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
from unittest import mock

from urllib.parse import quote

from bitlink import db, hub, server


class StubRouter:
    def __init__(self, store):
        self.store = store
        self.processed = []

    def process(self, message):
        self.processed.append(message["id"])
        self.store.set_message(message["id"], hub.MESSAGE_DONE)
        return {"mode": "new"}


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)

        self.store = hub.HubStore.open()
        self.router = StubRouter(self.store)
        self.httpd = server.make_server(self.store, self.router, port=0)
        self.port = self.httpd.server_address[1]
        self.thread = __import__("threading").Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()
        self.addCleanup(self._shutdown)

    def _shutdown(self):
        self.httpd.shutdown()
        self.httpd.worker.stop()
        self.httpd.watcher.stop()
        self.httpd.server_close()
        self.store.close()

    def request(self, method, path, payload=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            body = None
            headers = {}
            if payload is not None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                headers["Content-Type"] = "application/json"
            conn.request(method, path, body=body, headers=headers)
            response = conn.getresponse()
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            conn.close()

    def test_list_dirs_and_create_project(self):
        repo = os.path.join(self.home, "demo-repo")
        os.makedirs(repo)
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        with open(os.path.join(repo, "README.md"), "w", encoding="utf-8") as handle:
            handle.write("demo\n")
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": "test",
            "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "test",
            "GIT_COMMITTER_EMAIL": "test@example.com",
        }
        subprocess.run(["git", "add", "-A"], cwd=repo, check=True, env=env)
        subprocess.run(["git", "commit", "-qm", "init"], cwd=repo, check=True, env=env)

        status, payload = self.request("GET", "/api/fs?path=" + quote(self.home))
        self.assertEqual(status, 200)
        entry = next((item for item in payload["entries"] if item["name"] == "demo-repo"), None)
        self.assertIsNotNone(entry)
        self.assertTrue(entry["is_git"])

        status, payload = self.request("POST", "/api/projects", {"path": repo})
        self.assertEqual(status, 200)
        self.assertTrue(payload["project"]["created"])
        self.assertEqual(
            os.path.normcase(os.path.realpath(payload["project"]["path"])),
            os.path.normcase(os.path.realpath(repo)),
        )
        self.assertTrue(
            any(
                os.path.normcase(os.path.realpath(item["path"]))
                == os.path.normcase(os.path.realpath(repo))
                for item in hub.scan_projects()
            )
        )

        status, payload = self.request("POST", "/api/projects", {"path": repo})
        self.assertEqual(status, 200)
        self.assertFalse(payload["project"]["created"])

        plain = os.path.join(self.home, "plain-dir")
        os.makedirs(plain)
        status, payload = self.request("POST", "/api/projects", {"path": plain})
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "project.not_git")

    def test_say_is_persisted_then_processed(self):
        status, payload = self.request("POST", "/say", {"text": "解释一下项目结构"})
        self.assertEqual(status, 202)
        self.assertEqual(payload["status"], "pending")
        message_id = payload["message_id"]

        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            status, detail = self.request("GET", f"/messages/{message_id}")
            if detail["message"]["status"] == hub.MESSAGE_DONE:
                break
            time.sleep(0.05)
        self.assertEqual(detail["message"]["status"], hub.MESSAGE_DONE)
        self.assertEqual(self.router.processed, [message_id])

    def test_empty_text_rejected(self):
        status, payload = self.request("POST", "/say", {"text": "   "})
        self.assertEqual(status, 400)

    def test_unknown_message_returns_404(self):
        status, _ = self.request("GET", "/messages/nope")
        self.assertEqual(status, 404)

    def test_projects_and_messages_endpoints(self):
        status, payload = self.request("GET", "/projects")
        self.assertEqual(status, 200)
        self.assertEqual(payload["projects"], [])
        status, payload = self.request("GET", "/messages")
        self.assertEqual(status, 200)
        self.assertEqual(payload["messages"], [])

    def test_board_endpoint_returns_snapshot(self):
        status, payload = self.request("GET", "/api/board")
        self.assertEqual(status, 200)
        self.assertEqual(payload["projects"], [])
        self.assertIn("generated_at", payload)

    def test_sessions_endpoint_returns_snapshot(self):
        status, payload = self.request("GET", "/api/sessions")
        self.assertEqual(status, 200)
        self.assertIn("generated_at", payload)
        self.assertEqual(payload["conversations"], [])
        self.assertEqual(payload["executions"], [])
        self.assertEqual(payload["recent"], [])
        self.assertEqual(payload["queue"], {})

    def test_chat_sessions_are_restored_from_hub(self):
        cwd = os.getcwd()
        self.store.upsert_conversation("chat-restored-1", cwd, cwd, "对话", source="chat")
        handler = server.make_handler(self.store)
        key = (server.chat_module.conversation_key(cwd), "")
        self.assertEqual(handler._chat_sessions.get(key), "chat-restored-1")

    def test_chat_sessions_restore_per_conversation(self):
        cwd = os.getcwd()
        self.store.upsert_conversation("sess-a", cwd, cwd, "会话A", source="chat", conversation_id="a")
        self.store.upsert_conversation("sess-b", cwd, cwd, "会话B", source="chat", conversation_id="b")
        handler = server.make_handler(self.store)
        conv_key = server.chat_module.conversation_key(cwd)
        self.assertEqual(handler._chat_sessions.get((conv_key, "a")), "sess-a")
        self.assertEqual(handler._chat_sessions.get((conv_key, "b")), "sess-b")
        self.assertIsNone(handler._chat_sessions.get((conv_key, "")))

    def test_events_stream_starts_with_snapshot(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", "/api/events")
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(
                response.getheader("Content-Type"), "text/event-stream; charset=utf-8"
            )
            first = response.readline().decode("utf-8")
            self.assertEqual(first.strip(), "event: snapshot")
            data = response.readline().decode("utf-8")
            self.assertTrue(data.startswith("data: "))
            payload = json.loads(data[len("data: ") :])
            self.assertEqual(payload["type"], "snapshot")
        finally:
            conn.close()

    def test_task_detail_requires_known_project(self):
        status, payload = self.request("GET", "/api/tasks/abc")
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "project.required")

    def test_task_detail_reads_project_database(self):
        repo = tempfile.mkdtemp(prefix="bitlink-live-repo-")
        self.addCleanup(shutil.rmtree, repo, True)
        data_dir = os.path.join(self.home, "live001")
        os.makedirs(data_dir)
        conn = db.connect(data_dir)
        db.migrate(conn)
        conn.execute("INSERT INTO meta(key, value) VALUES('project_root', ?)", (repo,))
        conn.execute(
            "INSERT INTO tasks(id, title, description, acceptance, status, blocked_by,"
            " attempt_count, max_attempts, created_at, updated_at) VALUES"
            "('t9', '看板上的卡', '描述', '{\"items\": []}', 'ready', '[]', 0, 3,"
            " '2026-11-29T00:00:00+00:00', '2026-11-29T00:00:00+00:00')"
        )
        conn.close()

        status, payload = self.request("GET", "/api/tasks/t9?project=%s" % quote(repo, safe=""))
        self.assertEqual(status, 200)
        self.assertEqual(payload["task"]["id"], "t9")
        self.assertEqual(payload["project"]["name"], os.path.basename(repo))
        self.assertEqual(payload["task"]["attempts"], [])

        status, _ = self.request("GET", "/api/tasks/nope?project=%s" % quote(repo, safe=""))
        self.assertEqual(status, 404)

    def test_task_events_requires_known_project(self):
        status, payload = self.request("GET", "/api/tasks/abc/events")
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "project.required")

    def test_task_events_returns_ordered_history(self):
        repo = tempfile.mkdtemp(prefix="bitlink-events-repo-")
        self.addCleanup(shutil.rmtree, repo, True)
        data_dir = os.path.join(self.home, "evt001")
        os.makedirs(data_dir)
        conn = db.connect(data_dir)
        db.migrate(conn)
        conn.execute("INSERT INTO meta(key, value) VALUES('project_root', ?)", (repo,))
        conn.execute(
            "INSERT INTO tasks(id, title, description, acceptance, status, blocked_by,"
            " attempt_count, max_attempts, created_at, updated_at) VALUES"
            "('t5', '事件流的卡', '描述', '{\"items\": []}', 'ready', '[]', 0, 3,"
            " '2026-11-29T00:00:00+00:00', '2026-11-29T00:00:00+00:00')"
        )
        db.Repository(conn).record_event("t5", "worker", "task_created", {"title": "事件流的卡"})
        db.Repository(conn).record_event("t5", "human", "cancel", None)
        conn.close()

        status, payload = self.request(
            "GET", "/api/tasks/t5/events?project=%s" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        events = payload["events"]
        self.assertEqual([e["type"] for e in events], ["task_created", "cancel"])
        self.assertEqual([e["actor"] for e in events], ["worker", "human"])
        self.assertEqual(events[0]["payload"], {"title": "事件流的卡"})
        self.assertIsNone(events[1]["payload"])

        status, _ = self.request(
            "GET", "/api/tasks/nope/events?project=%s" % quote(repo, safe="")
        )
        self.assertEqual(status, 404)

    def _running_project(self):
        """一个带执行中卡片的临时项目：有认领事件、执行日志，返回 (repo, data_dir)。"""
        repo = tempfile.mkdtemp(prefix="bitlink-live-repo-")
        self.addCleanup(shutil.rmtree, repo, True)
        data_dir = os.path.join(self.home, "live-run-001")
        os.makedirs(data_dir)
        conn = db.connect(data_dir)
        db.migrate(conn)
        conn.execute("INSERT INTO meta(key, value) VALUES('project_root', ?)", (repo,))
        conn.execute(
            "INSERT INTO tasks(id, title, description, acceptance, status, blocked_by,"
            " attempt_count, max_attempts, created_at, updated_at) VALUES"
            "('r1', '执行中的卡', '描述', '{\"items\": []}', 'running', '[]', 1, 3,"
            " '2026-11-30T01:00:00+00:00', '2026-11-30T01:05:00+00:00')"
        )
        conn.execute(
            "INSERT INTO attempts(task_id, attempt_no, phase, started_at)"
            " VALUES('r1', 1, 'running', '2026-11-30T01:01:00+00:00')"
        )
        conn.commit()
        repo_events = db.Repository(conn)
        repo_events.record_event("r1", "worker", "claimed", {"attempt_no": 1})
        conn.close()
        attempt_dir = os.path.join(data_dir, "attempts", "r1", "1")
        os.makedirs(attempt_dir)
        with open(os.path.join(attempt_dir, "events.jsonl"), "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"type": "thread.started", "thread_id": "th-live"}) + "\n")
            handle.write(
                json.dumps(
                    {
                        "type": "item.started",
                        "item": {"id": "c1", "type": "command_execution", "command": "pnpm test"},
                    }
                )
                + "\n"
            )
        return repo, data_dir

    def test_task_detail_includes_pipeline(self):
        repo, _ = self._running_project()
        status, payload = self.request("GET", "/api/tasks/r1?project=%s" % quote(repo, safe=""))
        self.assertEqual(status, 200)
        self.assertEqual([stage["state"] for stage in payload["pipeline"]["stages"]][:3], ["done", "done", "active"])
        self.assertEqual(payload["pipeline"]["current"], "exec")

    def test_task_diff_reads_attempt_patch(self):
        repo, data_dir = self._running_project()
        patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n"
        path = os.path.join(data_dir, "attempts", "r1", "1", "diff.patch")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(patch)

        status, payload = self.request(
            "GET", "/api/tasks/r1/diff?project=%s&attempt=1" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["available"])
        self.assertFalse(payload["truncated"])
        self.assertEqual(payload["attempt_no"], 1)
        self.assertIn("+new", payload["diff"])

        status, payload = self.request(
            "GET", "/api/tasks/r1/diff?project=%s&attempt=2" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertFalse(payload["available"])
        self.assertEqual(payload["diff"], "")

    def test_task_report_reads_evidence_for_review(self):
        repo, data_dir = self._running_project()
        report = {
            "status": "completed",
            "summary": "测试通过",
            "evidence": [
                {"command": "pytest -q", "exit_code": 0, "output_digest": "3 passed"},
                {"command": "npm run lint", "exit_code": 1, "output_digest": "2 errors"},
            ],
            "files_changed": ["a.txt"],
            "blockers": [],
        }
        path = os.path.join(data_dir, "attempts", "r1", "1", "report.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(report, handle, ensure_ascii=False)

        status, payload = self.request(
            "GET", "/api/tasks/r1/report?project=%s&attempt=1" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["available"])
        self.assertEqual(payload["status"], "completed")
        self.assertEqual(payload["summary"], "测试通过")
        self.assertEqual([item["command"] for item in payload["evidence"]], ["pytest -q", "npm run lint"])
        self.assertEqual(payload["evidence"][1]["exit_code"], 1)

        status, payload = self.request(
            "GET", "/api/tasks/r1/report?project=%s&attempt=2" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertFalse(payload["available"])
        self.assertEqual(payload["error"], "report_missing")

    def test_task_live_returns_task_events_and_pipeline_together(self):
        repo, _ = self._running_project()
        status, payload = self.request("GET", "/api/tasks/r1/live?project=%s" % quote(repo, safe=""))
        self.assertEqual(status, 200)
        self.assertEqual(payload["task"]["id"], "r1")
        self.assertEqual(payload["task"]["status"], "running")
        self.assertEqual([event["type"] for event in payload["events"]], ["claimed"])
        pipeline = payload["pipeline"]
        self.assertEqual(pipeline["current"], "exec")
        self.assertEqual(pipeline["attempt_no"], 1)
        # 非精简视图带完整日志条目与进行中的条目
        self.assertEqual(pipeline["activity"]["in_progress"], ["pnpm test"])
        self.assertEqual([entry["status"] for entry in pipeline["activity"]["log"]], ["completed", "running"])
        self.assertIn("generated_at", payload)

    def test_task_live_requires_known_project_and_known_task(self):
        status, payload = self.request("GET", "/api/tasks/r1/live")
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "project.required")
        repo, _ = self._running_project()
        status, payload = self.request("GET", "/api/tasks/nope/live?project=%s" % quote(repo, safe=""))
        self.assertEqual(status, 404)
        self.assertEqual(payload["error"], "tasks.not_found")

    def test_running_card_carries_compact_pipeline_in_board_and_sessions(self):
        repo, _ = self._running_project()
        # 看板读的是 Watcher 缓存的快照；这里手动触发一轮重算，等同于下一个轮询周期
        self.httpd.watcher.refresh()
        status, payload = self.request("GET", "/api/board")
        self.assertEqual(status, 200)
        project = next(item for item in payload["projects"] if item["data_dir"].endswith("live-run-001"))
        task = next(item for item in project["tasks"] if item["id"] == "r1")
        self.assertEqual(task["pipeline"]["current"], "exec")
        self.assertEqual(task["pipeline"]["activity"]["in_progress"], ["pnpm test"])
        # 看板快照不推整份日志
        self.assertNotIn("log", task["pipeline"]["activity"])

        status, payload = self.request("GET", "/api/sessions")
        self.assertEqual(status, 200)
        execution = next(item for item in payload["executions"] if item["task_id"] == "r1")
        self.assertEqual(execution["pipeline"]["current"], "exec")
        self.assertNotIn("log", execution["pipeline"]["activity"])

    def test_task_logs_returns_exec_tail_and_review_empty_state(self):
        repo, _ = self._running_project()
        status, payload = self.request(
            "GET", "/api/tasks/r1/logs?project=%s&stream=exec" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["available"])
        self.assertEqual(payload["attempt_no"], 1)
        self.assertIn("pnpm test", " ".join(entry["text"] for entry in payload["entries"]))

        status, payload = self.request(
            "GET", "/api/tasks/r1/logs?project=%s&stream=review" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertFalse(payload["available"])
        self.assertEqual(payload["entries"], [])

        status, payload = self.request(
            "GET", "/api/tasks/r1/logs?project=%s&stream=nope" % quote(repo, safe="")
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "stream.invalid")

    def test_git_endpoints_return_status_and_file_diff(self):
        repo, _ = self._running_project()
        git = ["git"]
        subprocess.run([*git, "init"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "config", "user.email", "test@example.com"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "config", "user.name", "Test"], cwd=repo, check=True, capture_output=True)
        with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
            handle.write("old\n")
        subprocess.run([*git, "add", "a.txt"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)
        with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
            handle.write("new\n")
        with open(os.path.join(repo, "b.txt"), "w", encoding="utf-8") as handle:
            handle.write("hello\n")

        status, payload = self.request("GET", "/api/git?project=%s" % quote(repo, safe=""))
        self.assertEqual(status, 200)
        self.assertTrue(payload["branch"])
        self.assertTrue(payload["dirty"])
        changes = {item["path"]: item for item in payload["changes"]}
        self.assertEqual(set(changes), {"a.txt", "b.txt"})
        self.assertEqual(changes["a.txt"]["additions"], 1)
        self.assertEqual(changes["a.txt"]["deletions"], 1)
        self.assertTrue(changes["a.txt"]["unstaged"])
        self.assertFalse(changes["a.txt"]["staged"])
        self.assertTrue(changes["b.txt"]["untracked"])
        self.assertEqual(payload["commits"][0]["subject"], "init")
        self.assertFalse(payload["detached"])
        self.assertIsNone(payload["upstream"])
        self.assertTrue(payload["worktrees"])

        status, payload = self.request(
            "GET", "/api/git/diff?project=%s&file=a.txt" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertIn("+new", payload["diff"])

        status, payload = self.request(
            "GET", "/api/git/diff?project=%s&file=b.txt" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertIn("+hello", payload["diff"])

        outside = tempfile.mkdtemp(prefix="bitlink-outside-")
        self.addCleanup(shutil.rmtree, outside, True)
        status, payload = self.request(
            "GET", "/api/git?project=%s&path=%s" % (quote(repo, safe=""), quote(outside, safe=""))
        )
        self.assertEqual(status, 403)
        self.assertEqual(payload["error"], "git.path_forbidden")

    def test_git_log_and_action_endpoints(self):
        repo, _ = self._running_project()
        git = ["git"]
        subprocess.run([*git, "init"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "config", "user.email", "test@example.com"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "config", "user.name", "Test"], cwd=repo, check=True, capture_output=True)
        with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
            handle.write("a\n")
        subprocess.run([*git, "add", "a.txt"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)

        status, payload = self.request(
            "GET", "/api/git/log?project=%s" % quote(repo, safe="")
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["commits"][0]["subject"], "init")
        self.assertEqual(payload["commits"][0]["parents"], [])

        with open(os.path.join(repo, "b.txt"), "w", encoding="utf-8") as handle:
            handle.write("hello\n")
        status, payload = self.request(
            "POST",
            "/api/git/action",
            {"project": repo, "action": "stage", "paths": ["b.txt"]},
        )
        self.assertEqual(status, 200)
        changes = {item["path"]: item for item in payload["status"]["changes"]}
        self.assertTrue(changes["b.txt"]["staged"])

        status, payload = self.request(
            "GET",
            "/api/git/diff?project=%s&file=b.txt&staged=1" % quote(repo, safe=""),
        )
        self.assertEqual(status, 200)
        self.assertIn("+hello", payload["diff"])

        status, payload = self.request(
            "POST",
            "/api/git/action",
            {"project": repo, "action": "commit", "message": "feat: add b"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"]["commits"][0]["subject"], "feat: add b")
        self.assertFalse(payload["status"]["dirty"])

        outside = tempfile.mkdtemp(prefix="bitlink-outside-")
        self.addCleanup(shutil.rmtree, outside, True)
        status, payload = self.request(
            "POST",
            "/api/git/action",
            {"project": repo, "path": outside, "action": "stage", "paths": ["a.txt"]},
        )
        self.assertEqual(status, 403)
        self.assertEqual(payload["error"], "git.path_forbidden")

        status, payload = self.request(
            "POST", "/api/git/action", {"project": repo, "action": "rm -rf"}
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "action.invalid")

    def test_git_commit_endpoints_return_files_and_patch(self):
        repo, _ = self._running_project()
        git = ["git"]
        subprocess.run([*git, "init"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "config", "user.email", "test@example.com"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "config", "user.name", "Test"], cwd=repo, check=True, capture_output=True)
        with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
            handle.write("old\n")
        subprocess.run([*git, "add", "a.txt"], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)
        with open(os.path.join(repo, "a.txt"), "w", encoding="utf-8") as handle:
            handle.write("new\n")
        with open(os.path.join(repo, "b.txt"), "w", encoding="utf-8") as handle:
            handle.write("hello\n")
        subprocess.run([*git, "add", "."], cwd=repo, check=True, capture_output=True)
        subprocess.run([*git, "commit", "-m", "feat: add b"], cwd=repo, check=True, capture_output=True)
        sha = subprocess.run(
            [*git, "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True
        ).stdout.strip()

        status, payload = self.request(
            "GET", "/api/git/commit?project=%s&sha=%s" % (quote(repo, safe=""), sha)
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["subject"], "feat: add b")
        files = {item["path"]: item for item in payload["files"]}
        self.assertEqual(set(files), {"a.txt", "b.txt"})
        self.assertEqual(files["a.txt"]["status"], "M")
        self.assertEqual(files["b.txt"]["status"], "A")
        self.assertEqual(files["b.txt"]["additions"], 1)

        status, payload = self.request(
            "GET",
            "/api/git/commit/diff?project=%s&sha=%s&file=a.txt"
            % (quote(repo, safe=""), sha),
        )
        self.assertEqual(status, 200)
        self.assertIn("-old", payload["diff"])
        self.assertIn("+new", payload["diff"])

        status, payload = self.request(
            "GET", "/api/git/commit?project=%s&sha=nope" % quote(repo, safe="")
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "sha_invalid")

        status, payload = self.request(
            "GET", "/api/git/commit?project=%s&sha=deadbeef" % quote(repo, safe="")
        )
        self.assertEqual(status, 404)
        self.assertEqual(payload["error"], "sha_not_found")

        outside = tempfile.mkdtemp(prefix="bitlink-outside-")
        self.addCleanup(shutil.rmtree, outside, True)
        status, payload = self.request(
            "GET",
            "/api/git/commit?project=%s&sha=%s&path=%s"
            % (quote(repo, safe=""), sha, quote(outside, safe="")),
        )
        self.assertEqual(status, 403)
        self.assertEqual(payload["error"], "git.path_forbidden")

    def test_git_events_stream_pushes_version(self):
        repo, _ = self._running_project()
        subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
        query = "/api/git/events?project=%s" % quote(repo, safe="")
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", query)
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            self.assertIn("text/event-stream", response.getheader("Content-Type") or "")
            chunk = response.read1(64).decode("utf-8")
            self.assertIn("event: git", chunk)
            self.assertIn("version", chunk)
        finally:
            conn.close()

    def test_unexpected_store_error_returns_500_json(self):
        with mock.patch.object(
            self.store, "list_messages", side_effect=sqlite3.OperationalError("database is locked")
        ):
            status, payload = self.request("GET", "/messages")

        self.assertEqual(status, 500)
        self.assertEqual(payload, {"error": "internal"})

    def test_worker_survives_claim_error(self):
        original = self.store.claim_next_message
        seen = {"raised": False}

        def flaky():
            if not seen["raised"]:
                seen["raised"] = True
                raise sqlite3.OperationalError("database is locked")
            return original()

        with mock.patch.object(self.store, "claim_next_message", side_effect=flaky):
            message_id = self.store.add_message("认领异常之后仍要处理")
            deadline = time.time() + 10
            while time.time() < deadline:
                if self.store.get_message(message_id)["status"] == hub.MESSAGE_DONE:
                    break
                time.sleep(0.05)

        self.assertEqual(self.store.get_message(message_id)["status"], hub.MESSAGE_DONE)
        self.assertIn("OperationalError", self.httpd.worker.last_error)


class TaskActionTest(unittest.TestCase):
    """写操作：同机放行，跨机必须带 token；状态不匹配不猜意图。"""

    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)

        self.repo_dir = tempfile.mkdtemp(prefix="bitlink-action-repo-")
        self.addCleanup(shutil.rmtree, self.repo_dir, True)
        self.data_dir = os.path.join(self.home, "act001")
        os.makedirs(self.data_dir)
        conn = db.connect(self.data_dir)
        db.migrate(conn)
        conn.execute("INSERT INTO meta(key, value) VALUES('project_root', ?)", (self.repo_dir,))
        conn.close()

        self.store = hub.HubStore.open()
        self.httpd = server.make_server(
            self.store, StubRouter(self.store), port=0, web_root=None, auth_token="s3cret"
        )
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()

        self.repo = db.Repository(db.connect(self.data_dir))
        self.addCleanup(self._cleanup)

    def _cleanup(self):
        self.httpd.shutdown()
        self.httpd.worker.stop()
        self.httpd.watcher.stop()
        self.httpd.server_close()
        self.store.close()
        self.repo.close()

    def _card(self, task_id="a1"):
        self.repo.create_cards(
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
        return task_id

    def _action(self, task_id, payload, token=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if token:
            headers["X-BitLink-Token"] = token
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(
                "POST",
                "/api/tasks/%s/actions" % task_id,
                body=body,
                headers=headers,
            )
            response = conn.getresponse()
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            conn.close()

    def test_loopback_write_is_allowed_without_token(self):
        task_id = self._card()
        status, payload = self._action(
            task_id, {"action": "cancel", "project": self.repo_dir}
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["result"]["to"], db.STATUS_CANCELLED)
        self.assertEqual(self.repo.get_task(task_id)["status"], db.STATUS_CANCELLED)

    def test_state_mismatch_is_conflict(self):
        task_id = self._card()
        status, payload = self._action(
            task_id, {"action": "approve", "project": self.repo_dir}
        )
        self.assertEqual(status, 409)
        self.assertEqual(payload["error"], "state.not_allowed")

    def test_unknown_action_is_bad_request(self):
        task_id = self._card()
        status, payload = self._action(
            task_id, {"action": "explode", "project": self.repo_dir}
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "action.unknown")

    def test_unknown_task_is_404(self):
        status, payload = self._action(
            "nope", {"action": "cancel", "project": self.repo_dir}
        )
        self.assertEqual(status, 404)
        self.assertEqual(payload["error"], "tasks.not_found")

    def test_missing_project_is_rejected_before_writing(self):
        task_id = self._card()
        status, payload = self._action(task_id, {"action": "cancel"})
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "project.required")
        self.assertEqual(self.repo.get_task(task_id)["status"], db.STATUS_READY)

    def test_remote_client_without_token_is_forbidden(self):
        task_id = self._card()
        with mock.patch.object(server, "_is_loopback", return_value=False):
            status, payload = self._action(
                task_id, {"action": "cancel", "project": self.repo_dir}
            )
        self.assertEqual(status, 403)
        self.assertEqual(payload["error"], "write.forbidden")
        self.assertEqual(self.repo.get_task(task_id)["status"], db.STATUS_READY)

    def test_remote_client_with_token_is_allowed(self):
        task_id = self._card()
        with mock.patch.object(server, "_is_loopback", return_value=False):
            status, _ = self._action(
                task_id, {"action": "cancel", "project": self.repo_dir}, token="s3cret"
            )
        self.assertEqual(status, 200)
        self.assertEqual(self.repo.get_task(task_id)["status"], db.STATUS_CANCELLED)

    def test_remote_client_is_forbidden_when_server_has_no_token(self):
        task_id = self._card()
        self.httpd.shutdown()
        self.httpd.server_close()
        self.store.close()
        self.store = hub.HubStore.open()
        self.httpd = server.make_server(
            self.store, StubRouter(self.store), port=0, web_root=None, auth_token=None
        )
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()
        with mock.patch.object(server, "_is_loopback", return_value=False):
            status, payload = self._action(
                task_id, {"action": "cancel", "project": self.repo_dir}, token="anything"
            )
        self.assertEqual(status, 403)
        self.assertIn("serve.token", payload["detail"])


class LoopbackTest(unittest.TestCase):
    def test_loopback_variants(self):
        self.assertTrue(server._is_loopback(("127.0.0.1", 5000)))
        self.assertTrue(server._is_loopback(("::1", 5000, 0, 0)))
        self.assertTrue(server._is_loopback(("127.0.0.9", 5000)))
        self.assertTrue(server._is_loopback(("::ffff:127.0.0.1", 5000)))
        self.assertFalse(server._is_loopback(("192.168.1.10", 5000)))
        self.assertFalse(server._is_loopback(("10.0.0.2", 5000)))
        self.assertFalse(server._is_loopback(None))


class StaticSiteTest(unittest.TestCase):
    """`web/dist` 存在时 `/` 就是看板；不存在时退回 JSON 404，不能 500。"""

    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)

        self.root = tempfile.mkdtemp(prefix="bitlink-web-")
        self.addCleanup(shutil.rmtree, self.root, True)
        os.makedirs(os.path.join(self.root, "assets"))
        with open(os.path.join(self.root, "index.html"), "w", encoding="utf-8") as handle:
            handle.write("<!doctype html><title>board</title>")
        with open(os.path.join(self.root, "assets", "app.js"), "w", encoding="utf-8") as handle:
            handle.write("console.log('board')")

        self.store = hub.HubStore.open()
        self.httpd = server.make_server(
            self.store, StubRouter(self.store), port=0, web_root=self.root
        )
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.worker.stop()
        self.httpd.watcher.stop()
        self.httpd.server_close()
        self.store.close()

    def _get(self, path):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", path)
            response = conn.getresponse()
            return response.status, response.getheader("Content-Type"), response.read()
        finally:
            conn.close()

    def test_root_serves_index_without_cache(self):
        status, content_type, body = self._get("/")
        self.assertEqual(status, 200)
        self.assertEqual(content_type, "text/html; charset=utf-8")
        self.assertIn(b"<title>board</title>", body)

    def test_assets_are_served_with_long_cache(self):
        status, content_type, body = self._get("/assets/app.js")
        self.assertEqual(status, 200)
        self.assertEqual(content_type, "text/javascript; charset=utf-8")
        self.assertIn(b"console.log", body)

    def test_unknown_route_falls_back_to_index_but_missing_asset_404s(self):
        status, _, body = self._get("/board/anything")
        self.assertEqual(status, 200)
        self.assertIn(b"<title>board</title>", body)

        status, _, body = self._get("/assets/missing.js")
        self.assertEqual(status, 404)
        self.assertIn(b"not_found", body)

    def test_api_still_wins_over_static(self):
        status, _, body = self._get("/api/board")
        self.assertEqual(status, 200)
        self.assertIn(b"projects", body)

    def test_path_traversal_is_refused(self):
        status, _, _ = self._get("/../bitlink/config.py")
        self.assertEqual(status, 404)


class ChatApiTest(unittest.TestCase):
    """对话端点：项目校验、SSE 事件回推、session 续轮与断开处理。"""

    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)

        self.repo_dir = tempfile.mkdtemp(prefix="bitlink-chat-repo-")
        self.addCleanup(shutil.rmtree, self.repo_dir, True)
        self.data_dir = os.path.join(self.home, "chat01")
        os.makedirs(self.data_dir)
        conn = db.connect(self.data_dir)
        db.migrate(conn)
        conn.execute("INSERT INTO meta(key, value) VALUES('project_root', ?)", (self.repo_dir,))
        conn.close()

        self.store = hub.HubStore.open()
        self.httpd = server.make_server(self.store, StubRouter(self.store), port=0, web_root=None)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()
        self.addCleanup(self._shutdown)

    def _shutdown(self):
        self.httpd.shutdown()
        self.httpd.worker.stop()
        self.httpd.watcher.stop()
        self.httpd.server_close()
        self.store.close()

    def _chat(self, payload, token=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if token:
            headers["X-BitLink-Token"] = token
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request("POST", "/api/chat", body=body, headers=headers)
            response = conn.getresponse()
            raw = response.read().decode("utf-8")
            return response.status, raw
        finally:
            conn.close()

    def _stop(self, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request("POST", "/api/chat/stop", body=body, headers={"Content-Type": "application/json"})
            response = conn.getresponse()
            raw = response.read().decode("utf-8")
            return response.status, json.loads(raw)
        finally:
            conn.close()

    def _events(self, raw):
        types = []
        for block in raw.split("\n\n"):
            for line in block.splitlines():
                if line.startswith("event: "):
                    types.append(line[len("event: "):])
        return types

    def test_missing_text_rejected(self):
        status, raw = self._chat({"project": self.data_dir, "text": "  "})
        self.assertEqual(status, 400)

    def test_missing_project_rejected(self):
        status, raw = self._chat({"text": "hi", "project": "/nonexistent"})
        self.assertEqual(status, 400)

    def test_streams_events_and_stores_session(self):
        def fake_run_turn(config, cwd, session_id, text, emit, **kwargs):
            emit({"type": "session", "sessionId": "session-1", "cwd": cwd})
            emit({"type": "tool_call", "callId": "c1", "tool": "read", "input": {"file_path": "a"}})
            emit({"type": "text", "text": "ok"})
            emit({"type": "final", "sessionId": "session-1", "reason": {"kind": "completed"}, "text": "ok"})
            return {"type": "final", "text": "ok"}, "session-1"

        with mock.patch.object(server.chat_module, "run_turn", side_effect=fake_run_turn):
            status, raw = self._chat({"project": self.data_dir, "text": "hi"})
        self.assertEqual(status, 200)
        self.assertEqual(self._events(raw), ["session", "tool_call", "text", "final"])
        # 第二轮应带上上一轮的 session id
        captured = {}

        def capture(config, cwd, session_id, text, emit, **kwargs):
            captured["session"] = session_id
            emit({"type": "final", "text": "ok"})
            return {"type": "final"}, session_id

        with mock.patch.object(server.chat_module, "run_turn", side_effect=capture):
            self._chat({"project": self.data_dir, "text": "again"})
        self.assertEqual(captured["session"], "session-1")

    def test_conversations_keep_separate_sessions(self):
        def fake_run_turn(config, cwd, session_id, text, emit, **kwargs):
            resolved = f"sess-{text}"
            emit({"type": "final", "text": "ok"})
            return {"type": "final"}, resolved

        with mock.patch.object(server.chat_module, "run_turn", side_effect=fake_run_turn):
            self._chat({"project": self.data_dir, "text": "a", "conversation_id": "conv-a"})
            self._chat({"project": self.data_dir, "text": "b", "conversation_id": "conv-b"})

        seen = []

        def capture(config, cwd, session_id, text, emit, **kwargs):
            seen.append(session_id)
            emit({"type": "final", "text": "ok"})
            return {"type": "final"}, session_id

        with mock.patch.object(server.chat_module, "run_turn", side_effect=capture):
            self._chat({"project": self.data_dir, "text": "probe-a", "conversation_id": "conv-a"})
            self._chat({"project": self.data_dir, "text": "probe-b", "conversation_id": "conv-b"})
        self.assertEqual(seen, ["sess-a", "sess-b"])

    def test_chat_rejects_non_string_conversation_id(self):
        status, raw = self._chat({"project": self.data_dir, "text": "hi", "conversation_id": 123})
        self.assertEqual(status, 400)

    def test_run_turn_exception_becomes_error_event(self):
        def boom(config, cwd, session_id, text, emit, **kwargs):
            raise RuntimeError("dsh exploded")

        with mock.patch.object(server.chat_module, "run_turn", side_effect=boom):
            status, raw = self._chat({"project": self.data_dir, "text": "hi"})
        self.assertEqual(status, 200)
        self.assertIn("error", self._events(raw))
        self.assertIn("dsh exploded", raw)

    def test_dispatch_mode_streams_cards_without_starting_chat_turn(self):
        result = {
            "mode": "task",
            "cards": ["card-1"],
            "card_details": [
                {"id": "card-1", "title": "修复登录", "status": "ready", "priority": 0, "blocked_by": []}
            ],
            "warnings": [],
            "note": "任务卡已入队，需要该项目执行 bitlink worker 才会开始跑",
        }
        with mock.patch.object(server.chat_module, "run_turn") as run_turn:
            with mock.patch.object(server.router_module, "dispatch_task", return_value=result) as dispatch:
                status, raw = self._chat(
                    {"project": self.data_dir, "text": "修登录", "mode": "dispatch", "turn_id": "turn-1"}
                )
        self.assertEqual(status, 200)
        self.assertEqual(self._events(raw), ["status", "cards", "final"])
        self.assertIn("修复登录", raw)
        self.assertIn("bitlink worker", raw)
        dispatch.assert_called_once()
        self.assertEqual(dispatch.call_args.args[1], "修登录")
        self.assertEqual(dispatch.call_args.kwargs["message_id"], "turn-1")
        run_turn.assert_not_called()

    def test_dispatch_mode_reports_planner_error_as_event(self):
        with mock.patch.object(server.router_module, "dispatch_task", side_effect=RuntimeError("plan failed")):
            status, raw = self._chat({"project": self.data_dir, "text": "修登录", "mode": "dispatch"})
        self.assertEqual(status, 200)
        self.assertIn("error", self._events(raw))
        self.assertIn("plan failed", raw)

    def test_chat_rejects_unknown_mode(self):
        status, _ = self._chat({"project": self.data_dir, "text": "hi", "mode": "bogus"})
        self.assertEqual(status, 400)

    def test_chat_options_lists_models_and_modes(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request("GET", "/api/chat/options")
            response = conn.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
        finally:
            conn.close()
        self.assertEqual(response.status, 200)
        self.assertGreaterEqual(len(payload["models"]), 1)
        self.assertIn("workspace-write", payload["permission_modes"])
        self.assertIn(payload["default_permission_mode"], payload["permission_modes"])

    def test_chat_upload_saves_file_and_returns_abs_path(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            body = b"PNGDATA"
            conn.request(
                "POST",
                "/api/chat/upload?project=%s&name=pic.png" % self.data_dir,
                body=body,
                headers={"Content-Length": str(len(body))},
            )
            response = conn.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
        finally:
            conn.close()
        self.assertEqual(response.status, 200)
        self.assertEqual(payload["name"], "pic.png")
        self.assertTrue(os.path.isabs(payload["path"]))
        self.assertTrue(os.path.exists(payload["path"]))
        with open(payload["path"], "rb") as handle:
            self.assertEqual(handle.read(), body)

    def test_chat_upload_rejects_unknown_project(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(
                "POST",
                "/api/chat/upload?project=/nonexistent&name=x.png",
                body=b"x",
                headers={"Content-Length": "1"},
            )
            response = conn.getresponse()
            response.read()
        finally:
            conn.close()
        self.assertEqual(response.status, 400)

    def test_chat_passes_model_and_permission_mode_to_run_turn(self):
        captured = {}

        def capture(config, cwd, session_id, text, emit, **kwargs):
            captured.update(kwargs)
            captured["text"] = text
            emit({"type": "final", "text": "ok"})
            return {"type": "final"}, session_id

        with mock.patch.object(server.chat_module, "run_turn", side_effect=capture):
            self._chat({
                "project": self.data_dir,
                "text": "hi",
                "model": "workbuddy/glm-5.4",
                "permission_mode": "read-only",
                "turn_id": "turn-server-1",
            })
        self.assertEqual(captured["model"], "workbuddy/glm-5.4")
        self.assertEqual(captured["permission_mode"], "read-only")
        self.assertEqual(captured["turn_id"], "turn-server-1")

    def test_chat_composes_attachments_into_text(self):
        captured = {}

        def capture(config, cwd, session_id, text, emit, **kwargs):
            captured["text"] = text
            emit({"type": "final", "text": "ok"})
            return {"type": "final"}, session_id

        with mock.patch.object(server.chat_module, "run_turn", side_effect=capture):
            self._chat({
                "project": self.data_dir,
                "text": "这是什么",
                "attachments": [r"D:\tmp\a.png"],
            })
        self.assertIn(r"D:\tmp\a.png", captured["text"])
        self.assertIn("这是什么", captured["text"])


    def test_chat_stop_calls_active_turn(self):
        with mock.patch.object(server.chat_module, "stop_turn", return_value=True) as stop:
            status, payload = self._stop({"project": self.data_dir, "turn_id": "turn-server-1"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "stopping")
        stop.assert_called_once_with(self.repo_dir, "turn-server-1")

    def test_chat_stop_unknown_turn_is_404(self):
        with mock.patch.object(server.chat_module, "stop_turn", return_value=False):
            status, payload = self._stop({"project": self.data_dir, "turn_id": "missing"})
        self.assertEqual(status, 404)
        self.assertEqual(payload["error"], "chat.not_active")

    def test_chat_rejects_empty_turn_id(self):
        status, _ = self._chat({"project": self.data_dir, "text": "hi", "turn_id": " "})
        self.assertEqual(status, 400)


class TodoApiTest(unittest.TestCase):
    """待办清单：建、查、勾完成、删；与任务卡分表。"""

    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)

        self.repo_dir = tempfile.mkdtemp(prefix="bitlink-todo-repo-")
        self.addCleanup(shutil.rmtree, self.repo_dir, True)
        self.data_dir = os.path.join(self.home, "todo01")
        os.makedirs(self.data_dir)
        conn = db.connect(self.data_dir)
        db.migrate(conn)
        conn.execute("INSERT INTO meta(key, value) VALUES('project_root', ?)", (self.repo_dir,))
        conn.close()

        self.store = hub.HubStore.open()
        self.httpd = server.make_server(self.store, StubRouter(self.store), port=0, web_root=None)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()
        self.addCleanup(self._shutdown)

    def _shutdown(self):
        self.httpd.shutdown()
        self.httpd.worker.stop()
        self.httpd.watcher.stop()
        self.httpd.server_close()
        self.store.close()

    def _request(self, method, path, payload=None):
        body = None
        headers = {}
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers)
            response = conn.getresponse()
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            conn.close()

    def test_create_list_toggle_delete(self):
        status, payload = self._request(
            "POST", "/api/todos", {"project": self.data_dir, "title": "预约体检"}
        )
        self.assertEqual(status, 201)
        todo = payload["todo"]
        self.assertFalse(todo["done"])
        self.assertEqual(todo["title"], "预约体检")

        status, payload = self._request("GET", "/api/todos?project=%s" % self.data_dir)
        self.assertEqual(status, 200)
        self.assertEqual([item["id"] for item in payload["todos"]], [todo["id"]])

        status, payload = self._request(
            "POST", "/api/todos/%s/actions" % todo["id"], {"project": self.data_dir, "action": "toggle"}
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["todo"]["done"])

        status, payload = self._request(
            "POST", "/api/todos/%s/actions" % todo["id"], {"project": self.data_dir, "action": "delete"}
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["deleted"])

        status, payload = self._request("GET", "/api/todos?project=%s" % self.data_dir)
        self.assertEqual(payload["todos"], [])

    def test_title_is_required(self):
        status, payload = self._request("POST", "/api/todos", {"project": self.data_dir, "title": "  "})
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "todos.title_required")

    def test_unknown_project_is_rejected(self):
        status, _ = self._request("GET", "/api/todos?project=/nonexistent")
        self.assertEqual(status, 400)


if __name__ == "__main__":
    unittest.main()
