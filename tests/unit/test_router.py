"""消息路由：判定解析、项目匹配、三种执行模式与失败落库。"""

import json
import os
import shutil
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from helpers.temp_repo import temp_repo
from bitlink import db, hub, router, versions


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


class ProjectHintTest(RouterTestBase):
    """`--project` 是用户的明确指令，必须约束判定与执行，而不是只入库存着。"""

    def make_router(self, replies, projects):
        runner = FakeRunner(replies)
        instance = router.Router(
            self.store,
            codex=["codex"],
            projects_provider=lambda: projects,
            runner=runner,
            config_loader=self.config_loader,
        )
        return instance, runner

    def test_hint_restricts_classification_and_execution(self):
        with temp_repo() as repo_a, temp_repo() as repo_b:
            projects = [
                {"path": repo_a, "name": os.path.basename(repo_a), "data_dir": ""},
                {"path": repo_b, "name": os.path.basename(repo_b), "data_dir": ""},
            ]
            instance, runner = self.make_router(
                [classification(repo_b, "new"), "回答完了"], projects
            )
            message_id = self.store.add_message("只在 B 里回答这句", project_hint=repo_b)
            self.store.claim_next_message()
            message = self.store.get_message(message_id)

            result = instance.process(message)

            self.assertEqual(result["project"], repo_b)
            self.assertEqual(runner.calls[1]["cwd"], repo_b)
            classify_prompt = " ".join(runner.calls[0]["command"])
            self.assertIn("指定项目", classify_prompt)
            self.assertIn(repo_b, classify_prompt)
            self.assertNotIn(repo_a, classify_prompt)

    def test_short_8dot3_path_matches_long_registered_path(self):
        """Windows 上同一目录可能以 8.3 短名出现，不能被当成「另一个项目」。"""
        long_path = r"C:\Users\Somebody\AppData\Local\Temp\repo"
        short_path = r"C:\Users\SOMEBO~1\AppData\Local\Temp\repo"
        projects = [{"path": long_path, "name": "repo", "data_dir": ""}]
        with mock.patch("os.path.realpath", side_effect=lambda p: long_path):
            self.assertIs(router.resolve_project(short_path, projects), projects[0])

    def test_hint_must_point_at_initialized_project(self):
        with temp_repo() as repo_a:
            projects = [{"path": repo_a, "name": os.path.basename(repo_a), "data_dir": ""}]
            instance, runner = self.make_router([], projects)
            missing = os.path.join(self.home, "not-initialized")
            message_id = self.store.add_message("去一个没初始化的项目", project_hint=missing)
            self.store.claim_next_message()
            message = self.store.get_message(message_id)

            with self.assertRaises(router.RouteError) as ctx:
                instance.process(message)

            self.assertIn("指定的项目没有初始化", str(ctx.exception))
            self.assertEqual(runner.calls, [])  # 没有白跑一次 codex
            stored = self.store.get_message(message_id)
            self.assertEqual(stored["status"], hub.MESSAGE_FAILED)
            self.assertIn("指定的项目没有初始化", stored["error"])

    def test_hint_filters_conversations(self):
        with temp_repo() as repo_a, temp_repo() as repo_b:
            projects = [
                {"path": repo_a, "name": os.path.basename(repo_a), "data_dir": ""},
                {"path": repo_b, "name": os.path.basename(repo_b), "data_dir": ""},
            ]
            self.store.upsert_conversation("session-a", repo_a, repo_a, "A 的对话")
            instance, runner = self.make_router(
                [classification(repo_b, "new"), "好的"], projects
            )
            message_id = self.store.add_message("B 的问题", project_hint=repo_b)
            self.store.claim_next_message()
            message = self.store.get_message(message_id)

            instance.process(message)

            classify_prompt = " ".join(runner.calls[0]["command"])
            self.assertNotIn("session-a", classify_prompt)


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
            self.assertEqual(
                tasks[0]["planner_prompt_version"], versions.PLANNER_PROMPT_VERSION
            )
            self.assertEqual(self.store.get_message(message["id"])["status"], hub.MESSAGE_DONE)


class DispatchTaskTest(RouterTestBase):
    """对话页直接派发时不需要 Router/消息表，也必须得到同一套规划与入队结果。"""

    def test_dispatch_task_creates_cards_without_router_message(self):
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
                                "id": "b" * 32,
                                "title": "修复登录流程",
                                "description": "检查登录表单",
                                "acceptance": "登录成功后跳转首页",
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

            result = router.dispatch_task(
                {"path": repo_path, "name": os.path.basename(repo_path)},
                "把登录流程修好",
                message_id="chat-turn-1234",
                executable=["codex"],
                config_loader=self.config_loader,
                planner_factory=FakePlanner,
            )
            self.assertEqual(result["mode"], "task")
            self.assertEqual(result["cards"], ["b" * 32])
            self.assertEqual(result["card_details"][0]["title"], "修复登录流程")
            self.assertEqual(result["card_details"][0]["status"], db.STATUS_READY)
            self.assertIn("bitlink daemon", result["note"])

            repo = db.Repository(db.connect(data_dir))
            try:
                tasks = repo.list_tasks()
            finally:
                repo.close()
            self.assertEqual([task["title"] for task in tasks], ["修复登录流程"])


if __name__ == "__main__":
    unittest.main()
