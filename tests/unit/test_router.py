"""消息路由：判定解析、项目匹配、三种执行模式与失败落库。"""

import json
import os
import shutil
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from helpers.temp_repo import temp_repo
from bitlink import db, hub, router


class FakeRunner:
    """按顺序返回预设回复；把最终消息写进 `-o` 文件，模拟 codex。"""

    def __init__(self, replies, session_id="fake-session", exit_code=0, timed_out=False):
        self.replies = list(replies)
        self.session_id = session_id
        self.exit_code = exit_code
        self.timed_out = timed_out
        self.calls = []

    def __call__(self, command, cwd, timeout, jsonl_path, stderr_path):
        self.calls.append({"command": command, "cwd": cwd, "timeout": timeout})
        out_path = command[command.index("-o") + 1]
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        reply = self.replies.pop(0) if self.replies else ""
        with open(out_path, "w", encoding="utf-8") as handle:
            handle.write(reply)
        os.makedirs(os.path.dirname(jsonl_path), exist_ok=True)
        with open(jsonl_path, "w", encoding="utf-8") as handle:
            handle.write(
                json.dumps({"type": "thread.started", "thread_id": self.session_id}) + "\n"
            )
        return SimpleNamespace(
            exit_code=self.exit_code,
            timed_out=self.timed_out,
            jsonl_path=jsonl_path,
            stderr_path=stderr_path,
        )


def classification(project, mode, session_id=None, reason="测试", request=""):
    return json.dumps(
        {
            "project": project,
            "mode": mode,
            "session_id": session_id,
            "reason": reason,
            "request": request,
        },
        ensure_ascii=False,
    )


class ParseTest(unittest.TestCase):
    def test_prompt_lists_projects_conversations_and_message(self):
        prompt = router.build_classify_prompt(
            "帮我看看 typecheck",
            [{"path": "D:\\repo", "name": "repo"}],
            [
                {
                    "session_id": "s1",
                    "project_path": "D:\\repo",
                    "label": "上次聊类型检查",
                }
            ],
        )
        self.assertIn("D:\\repo", prompt)
        self.assertIn("s1", prompt)
        self.assertIn("上次聊类型检查", prompt)
        self.assertIn("帮我看看 typecheck", prompt)
        self.assertIn('"mode"', prompt)

    def test_parse_accepts_fenced_and_prose_wrapped_json(self):
        text = '好的，判定如下：\n```json\n{"mode": "new", "project": "D:\\\\repo"}\n```\n'
        payload = router.parse_classification(text)
        self.assertEqual(payload["mode"], "new")
        self.assertEqual(payload["project"], "D:\\repo")

    def test_parse_raises_without_mode(self):
        with self.assertRaises(router.RouteError):
            router.parse_classification('{"cards": []}')

    def test_resolve_project_by_path_name_and_partial(self):
        projects = [
            {"path": "D:\\work\\alpha", "name": "alpha"},
            {"path": "D:\\work\\beta", "name": "beta"},
        ]
        self.assertEqual(router.resolve_project("D:\\work\\alpha", projects)["name"], "alpha")
        self.assertEqual(router.resolve_project("beta", projects)["name"], "beta")
        self.assertEqual(router.resolve_project("alp", projects)["name"], "alpha")
        self.assertIsNone(router.resolve_project("gamma", projects))
        self.assertIsNone(router.resolve_project("", projects))

    def test_last_agent_message_takes_the_last_one(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "events.jsonl")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(
                    json.dumps(
                        {"type": "item.completed", "item": {"type": "agent_message", "text": "旧"}}
                    )
                    + "\n"
                )
                handle.write("{not json}\n")
                handle.write(
                    json.dumps(
                        {"type": "item.completed", "item": {"type": "agent_message", "text": "新"}}
                    )
                    + "\n"
                )
            self.assertEqual(router.last_agent_message(path), "新")


class RouterTestBase(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)
        self.store = hub.HubStore.open()
        self.addCleanup(self.store.close)

    def config_loader(self, project_path):
        return {
            "data_dir": os.path.join(self.home, "data"),
            "exec": {},
            "plan": {"model": None, "timeout_seconds": 30},
        }

    def make_router(self, replies, project_path, **kwargs):
        runner = FakeRunner(replies, **kwargs)
        instance = router.Router(
            self.store,
            codex=["codex"],
            projects_provider=lambda: [
                {"path": project_path, "name": os.path.basename(project_path), "data_dir": ""}
            ],
            runner=runner,
            config_loader=self.config_loader,
        )
        return instance, runner

    def enqueue(self, text):
        message_id = self.store.add_message(text)
        message = self.store.get_message(message_id)
        self.store.claim_next_message()
        return message


class NewConversationTest(RouterTestBase):
    def test_new_mode_runs_codex_in_project_and_records_session(self):
        with temp_repo() as repo_path:
            instance, runner = self.make_router(
                [classification(repo_path, "new"), "已经解释完了"], repo_path
            )
            message = self.enqueue("解释一下这个仓库")
            result = instance.process(message)

            self.assertEqual(result["mode"], "new")
            self.assertEqual(result["reply"], "已经解释完了")
            self.assertEqual(runner.calls[1]["cwd"], repo_path)
            command = runner.calls[1]["command"]
            self.assertIn("exec", command)
            self.assertIn("-C", command)
            decision = self.store.get_decision(message["id"])
            self.assertEqual(decision["status"], "done")
            self.assertEqual(self.store.get_message(message["id"])["status"], hub.MESSAGE_DONE)
            conversation = self.store.get_conversation("fake-session")
            self.assertEqual(conversation["project_path"], repo_path)


class ContinueConversationTest(RouterTestBase):
    def test_missing_worktree_falls_back_to_project_dir(self):
        with temp_repo() as repo_path:
            self.store.upsert_conversation(
                "s1", repo_path, os.path.join(self.home, "gone-worktree"), "上次的活"
            )
            instance, runner = self.make_router(
                [classification(repo_path, "continue", "s1"), "接着做完了"], repo_path
            )
            message = self.enqueue("接着上次那个改")
            result = instance.process(message)

            command = runner.calls[1]["command"]
            self.assertIn("resume", command)
            self.assertIn("s1", command)
            self.assertEqual(runner.calls[1]["cwd"], repo_path)
            self.assertEqual(result["cwd"], repo_path)
            self.assertTrue(result["cwd_fallback"])
            self.assertEqual(self.store.get_conversation("s1")["last_cwd"], repo_path)

    def test_unknown_session_fails_and_is_recorded(self):
        with temp_repo() as repo_path:
            instance, _ = self.make_router(
                [classification(repo_path, "continue", "nope"), "x"], repo_path
            )
            message = self.enqueue("接着改")
            with self.assertRaises(router.RouteError):
                instance.process(message)

            self.assertEqual(self.store.get_message(message["id"])["status"], hub.MESSAGE_FAILED)
            decision = self.store.get_decision(message["id"])
            self.assertEqual(decision["status"], "failed")
            self.assertIn("会话不存在", decision["reason"])

    def test_unknown_project_fails(self):
        with temp_repo() as repo_path:
            instance, _ = self.make_router(
                [classification("D:\\not-registered", "new"), "x"], repo_path
            )
            message = self.enqueue("改点东西")
            with self.assertRaises(router.RouteError):
                instance.process(message)
            self.assertEqual(self.store.get_message(message["id"])["status"], hub.MESSAGE_FAILED)


class TaskModeTest(RouterTestBase):
    def test_task_mode_creates_cards_in_project_queue(self):
        with temp_repo() as repo_path:
            data_dir = os.path.join(self.home, "data")
            os.makedirs(data_dir, exist_ok=True)
            repo = db.Repository(db.connect(data_dir))
            db.migrate(repo.conn)
            repo.set_meta("project_root", repo_path)
            repo.close()

            class FakePlanner:
                def __init__(self, **kwargs):
                    self.kwargs = kwargs

                def plan(self, request, out_path, raw_path, **kwargs):
                    return {
                        "cards": [
                            {
                                "id": "a" * 32,
                                "title": "加 typecheck",
                                "description": "只改 package.json",
                                "acceptance": "npm run typecheck 退出码 0",
                                "blocked_by": [],
                                "max_attempts": 3,
                                "timeout_seconds": None,
                            }
                        ],
                        "draft_path": out_path,
                        "raw_path": raw_path,
                        "warnings": [],
                        "session_id": "plan-session",
                        "stderr_path": raw_path,
                    }

            runner = FakeRunner([classification(repo_path, "task", request="加 typecheck")])
            instance = router.Router(
                self.store,
                codex=["codex"],
                projects_provider=lambda: [
                    {"path": repo_path, "name": os.path.basename(repo_path), "data_dir": data_dir}
                ],
                runner=runner,
                config_loader=self.config_loader,
                planner_factory=FakePlanner,
            )
            message = self.enqueue("给项目加个 typecheck 脚本")
            result = instance.process(message)

            self.assertEqual(result["mode"], "task")
            self.assertEqual(result["cards"], ["a" * 32])
            repo = db.Repository(db.connect(data_dir))
            try:
                tasks = repo.list_tasks()
            finally:
                repo.close()
            self.assertEqual([task["title"] for task in tasks], ["加 typecheck"])
            self.assertEqual(self.store.get_message(message["id"])["status"], hub.MESSAGE_DONE)


if __name__ == "__main__":
    unittest.main()
