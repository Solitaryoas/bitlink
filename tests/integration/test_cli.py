import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from helpers.temp_repo import temp_repo
from bitlink import db

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def run_cli(args, project_path, data_dir, timeout=None, extra_env=None):
    env = os.environ.copy()
    env["PYTHONPATH"] = PROJECT_ROOT + os.pathsep + env.get("PYTHONPATH", "")
    # 这里按 UTF-8 解码子进程输出，所以子进程也必须用 UTF-8 写；
    # 否则在 GBK 控制台下（如 cp936 locale）中文会变成替换字符。
    env["PYTHONUTF8"] = "1"
    if extra_env:
        env.update(extra_env)
    command = [
        sys.executable,
        "-m",
        "bitlink",
        *args,
        "--project",
        project_path,
        "--data-dir",
        data_dir,
    ]
    return subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        timeout=timeout,
    )


class CliTest(unittest.TestCase):
    def setUp(self):
        self._repo_ctx = temp_repo()
        self.repo_path = self._repo_ctx.__enter__()
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = self._tmp.name
        result = run_cli(["init"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)

    def tearDown(self):
        self._tmp.cleanup()
        self._repo_ctx.__exit__(None, None, None)

    def write_cards(self, payload):
        path = os.path.join(self.data_dir, "cards.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False)
        return path

    def repository(self):
        conn = db.connect(self.data_dir)
        return db.Repository(conn)

    def add_card(self, **overrides):
        card = {"title": "写文档", "description": "补 README", "acceptance": "README 有说明"}
        card.update(overrides)
        path = self.write_cards([card])
        result = run_cli(["add", "--file", path, "--json"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)["ids"][0]

    def test_ac1_add_card_exit_zero_and_list_json_shows_it(self):
        card_id = self.add_card()
        result = run_cli(["list", "--json"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(result.stdout)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["id"], card_id)
        self.assertEqual(rows[0]["status"], "ready")
        self.assertEqual(rows[0]["blocked_by"], [])

    def test_add_invalid_card_returns_2_and_writes_nothing(self):
        path = self.write_cards([{"title": "缺验收标准", "description": "d"}])
        result = run_cli(["add", "--file", path], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 2)
        self.assertIn("第 1 张卡", result.stderr)
        repo = self.repository()
        try:
            self.assertEqual(repo.list_tasks(), [])
        finally:
            repo.close()

    def test_show_unknown_id_returns_3(self):
        result = run_cli(["show", "not-exists"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 3)

    def test_cancel_done_task_returns_4(self):
        card_id = self.add_card()
        repo = self.repository()
        try:
            self.assertTrue(repo.transition(card_id, ["ready"], "done"))
        finally:
            repo.close()
        result = run_cli(["cancel", card_id], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 4)
        repo = self.repository()
        try:
            self.assertEqual(repo.get_task(card_id)["status"], "done")
        finally:
            repo.close()

    def test_show_outputs_acceptance_and_attempts(self):
        card_id = self.add_card()
        result = run_cli(["show", card_id], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("acceptance", result.stdout)
        self.assertIn("README 有说明", result.stdout)
        self.assertIn("attempts", result.stdout)

    def test_add_warns_about_unverifiable_acceptance(self):
        """P0-1：验收标准没有命令/断言时只警告，不阻断入队。"""
        path = self.write_cards(
            [{"title": "体验优化", "description": "d", "acceptance": "功能正常，体验顺滑"}]
        )
        result = run_cli(["add", "--file", path], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("警告", result.stderr)
        self.assertIn("第 1 张卡", result.stderr)

    def test_add_json_includes_acceptance_warnings(self):
        path = self.write_cards(
            [{"title": "体验优化", "description": "d", "acceptance": "功能正常"}]
        )
        result = run_cli(["add", "--file", path, "--json"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(json.loads(result.stdout)["warnings"]), 1)

    def test_show_prints_review_category_and_evidence_summary(self):
        """P0-2/P0-3：show 要能看到打回归因与证据可复核性。"""
        card_id = self.add_card()
        attempt_dir = os.path.join(self.data_dir, "attempts", card_id, "1")
        os.makedirs(attempt_dir, exist_ok=True)
        report_path = os.path.join(attempt_dir, "report.json")
        with open(report_path, "w", encoding="utf-8") as handle:
            json.dump(
                {
                    "status": "completed",
                    "summary": "改了 README",
                    "evidence": [
                        {"command": "pytest -q", "exit_code": 0, "output_digest": "3 passed"}
                    ],
                    "files_changed": ["README.md"],
                    "blockers": [],
                },
                handle,
                ensure_ascii=False,
            )
        repo = self.repository()
        try:
            repo.claim_ready(1)
            repo.update_attempt(
                card_id,
                1,
                phase="rejected",
                review_verdict="reject",
                review_reason="实现偏离",
                review_category="execute",
                review_score=41,
                report_path=report_path,
            )
        finally:
            repo.close()

        result = run_cli(["show", card_id], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("review_category=execute", result.stdout)
        self.assertIn("review_score=41", result.stdout)
        self.assertIn("plan_schema_version: 1", result.stdout)
        self.assertIn("priority: 0", result.stdout)
        self.assertIn("exec_sandbox=", result.stdout)
        self.assertIn("review_mode=", result.stdout)
        self.assertIn("evidence=1 条，可复核", result.stdout)

    def test_lessons_prints_nothing_when_history_is_clean(self):
        self.add_card()
        result = run_cli(["lessons"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("没有可注入的经验", result.stdout)

    def test_lessons_shows_rejection_history_grouped_by_category(self):
        """慢环的可见面：注入了什么经验，必须能被人查到。"""
        card_id = self.add_card()
        repo = self.repository()
        try:
            claim = repo.claim_ready(1)
            self.assertEqual(len(claim), 1)
            attempt_no = claim[0]["current_attempt_no"]
            repo.transition(card_id, [db.STATUS_RUNNING], db.STATUS_REVIEW)
            repo.update_attempt(
                card_id,
                attempt_no,
                phase="rejected",
                review_verdict="reject",
                review_reason="改了不该改的文件",
                review_category="execute",
            )
        finally:
            repo.close()
        result = run_cli(["lessons", "--json"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["limit"], 5)
        self.assertEqual(payload["lessons"][0]["category"], "execute")
        self.assertEqual(payload["lessons"][0]["count"], 1)
        self.assertIn("改了不该改的文件", payload["lessons"][0]["samples"][0])

    def test_stats_prints_summary(self):
        """P2：终端也能看统计，不用为了一个数字去开看板。"""
        self.add_card()
        result = run_cli(["stats"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("任务总数：1", result.stdout)
        self.assertIn("一次通过率", result.stdout)
        self.assertIn("打回归因", result.stdout)
        self.assertIn("静态闸门判定", result.stdout)

    def test_stats_json_matches_dashboard_contract(self):
        self.add_card()
        result = run_cli(["stats", "--json"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        stats = json.loads(result.stdout)
        self.assertEqual(stats["tasks_total"], 1)
        self.assertIsNone(stats["first_pass_rate"])

    def test_commands_before_init_return_3(self):
        with tempfile.TemporaryDirectory() as fresh_dir:
            result = run_cli(["list"], self.repo_path, fresh_dir)
        self.assertEqual(result.returncode, 3)
        self.assertIn("init", result.stderr)

    def test_non_git_project_init_returns_3(self):
        with tempfile.TemporaryDirectory() as plain_dir:
            result = run_cli(["init"], plain_dir, self.data_dir)
        self.assertEqual(result.returncode, 3)

    def test_retry_failed_task_returns_to_ready(self):
        card_id = self.add_card()
        repo = self.repository()
        try:
            self.assertTrue(repo.transition(card_id, ["ready"], "failed", block_reason="boom"))
        finally:
            repo.close()
        result = run_cli(["retry", card_id], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        repo = self.repository()
        try:
            task = repo.get_task(card_id)
            self.assertEqual(task["status"], "ready")
            self.assertIsNone(task["block_reason"])
        finally:
            repo.close()

    def test_approve_review_task_returns_done(self):
        card_id = self.add_card()
        repo = self.repository()
        try:
            repo.transition(card_id, ["ready"], "running")
            repo.transition(card_id, ["running"], "review")
        finally:
            repo.close()
        result = run_cli(["approve", card_id], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        repo = self.repository()
        try:
            self.assertEqual(repo.get_task(card_id)["status"], "done")
        finally:
            repo.close()

    def test_approve_with_note_records_note_in_event_payload(self):
        card_id = self.add_card()
        repo = self.repository()
        try:
            repo.transition(card_id, ["ready"], "running")
            repo.transition(card_id, ["running"], "review")
        finally:
            repo.close()
        result = run_cli(
            ["approve", card_id, "--note", "人工确认可放行"], self.repo_path, self.data_dir
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        repo = self.repository()
        try:
            row = repo.conn.execute(
                "SELECT * FROM events WHERE task_id = ? AND type = 'approve'", (card_id,)
            ).fetchone()
            self.assertIsNotNone(row)
            self.assertEqual(json.loads(row["payload"]), {"note": "人工确认可放行"})
        finally:
            repo.close()

    def test_reject_review_task_returns_ready(self):
        card_id = self.add_card()
        repo = self.repository()
        try:
            repo.transition(card_id, ["ready"], "running")
            repo.transition(card_id, ["running"], "review")
        finally:
            repo.close()
        result = run_cli(
            ["reject", card_id, "--reason", "review 误判"], self.repo_path, self.data_dir
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        repo = self.repository()
        try:
            self.assertEqual(repo.get_task(card_id)["status"], "ready")
        finally:
            repo.close()

    def test_retry_review_task_returns_ready(self):
        card_id = self.add_card()
        repo = self.repository()
        try:
            repo.transition(card_id, ["ready"], "running")
            repo.transition(card_id, ["running"], "review")
        finally:
            repo.close()
        result = run_cli(["retry", card_id], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        repo = self.repository()
        try:
            self.assertEqual(repo.get_task(card_id)["status"], "ready")
        finally:
            repo.close()

    def test_add_card_with_path_like_id_returns_2_and_writes_nothing(self):
        path = self.write_cards(
            [
                {"title": "正常卡", "description": "d", "acceptance": "a"},
                {"id": "../escape", "title": "非法 id", "description": "d", "acceptance": "a"},
            ]
        )
        result = run_cli(["add", "--file", path], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 2)
        self.assertIn("第 2 张卡", result.stderr)
        repo = self.repository()
        try:
            self.assertEqual(repo.list_tasks(), [])
        finally:
            repo.close()

    def test_reject_blocked_task_returns_ready_and_records_event(self):
        card_id = self.add_card()
        repo = self.repository()
        try:
            repo.transition(card_id, ["ready"], "blocked", block_reason="review_rejected: x")
        finally:
            repo.close()
        result = run_cli(
            ["reject", card_id, "--reason", "人工打回"], self.repo_path, self.data_dir
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        repo = self.repository()
        try:
            self.assertEqual(repo.get_task(card_id)["status"], "ready")
            row = repo.conn.execute(
                "SELECT * FROM events WHERE task_id = ? AND type = 'reject'", (card_id,)
            ).fetchone()
            self.assertIsNotNone(row)
            self.assertEqual(row["actor"], "human")
        finally:
            repo.close()

    def test_add_with_dependency_on_existing_card(self):
        first = self.add_card()
        path = self.write_cards(
            [
                {
                    "title": "后续任务",
                    "description": "等第一张完成",
                    "acceptance": "有结果",
                    "blocked_by": [first],
                }
            ]
        )
        result = run_cli(["add", "--file", path], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        result = run_cli(["list", "--json"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(result.stdout)
        dependent = next(row for row in rows if row["blocked_by"] == [first])
        self.assertIsInstance(dependent["blocked_by"], list)

        result = run_cli(["show", dependent["id"], "--json"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        shown = json.loads(result.stdout)
        self.assertEqual(shown["blocked_by"], [first])

    def test_cancel_ready_task_returns_0_and_records_event(self):
        """退出码 0 的 cancel 分支此前只有失败分支（4）被覆盖。

        防的回归：CANCELLABLE 列表漏掉 ready，导致新任务无法人工撤销。
        """
        card_id = self.add_card()
        result = run_cli(["cancel", card_id], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        repo = self.repository()
        try:
            self.assertEqual(repo.get_task(card_id)["status"], "cancelled")
            row = repo.conn.execute(
                "SELECT * FROM events WHERE task_id = ? AND type = 'cancel'", (card_id,)
            ).fetchone()
            self.assertIsNotNone(row)
            self.assertEqual(row["actor"], "human")
        finally:
            repo.close()

    def test_retry_ready_task_returns_4(self):
        """退出码 4 的另一个分支：ready 不是可重试状态。

        防的回归：RETRYABLE 被放宽到包含 ready 后，重复 retry 会悄悄成功、
        掩盖调用方的错误。
        """
        card_id = self.add_card()
        result = run_cli(["retry", card_id], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 4)
        repo = self.repository()
        try:
            self.assertEqual(repo.get_task(card_id)["status"], "ready")
        finally:
            repo.close()

    def _fake_planner_env(self, body):
        """造一个假 codex：把 body 写进 -o 指定的文件。"""
        script = os.path.join(self.data_dir, "fake_planner.py")
        with open(script, "w", encoding="utf-8") as handle:
            handle.write(
                "import sys\n"
                "args = sys.argv[1:]\n"
                "out = args[args.index('-o') + 1]\n"
                "print('{\"type\":\"thread.started\",\"thread_id\":\"s1\"}')\n"
                "open(out, 'w', encoding='utf-8').write(" + repr(body) + ")\n"
            )
        return {"BITLINK_CODEX": json.dumps([sys.executable, script])}

    def test_plan_writes_draft_and_keeps_queue_empty(self):
        body = json.dumps(
            {
                "cards": [
                    {
                        "key": "T1",
                        "title": "加登录失败计数",
                        "description": "限制连续失败次数",
                        "acceptance": "python3 -m unittest discover -s tests",
                    }
                ]
            }
        )
        out = os.path.join(self.data_dir, "plans", "draft.json")
        result = run_cli(
            ["plan", "--request", "给登录加失败次数限制", "--out", out, "--json"],
            self.repo_path,
            self.data_dir,
            extra_env=self._fake_planner_env(body),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(len(payload["cards"]), 1)
        self.assertTrue(os.path.isfile(out))
        self.assertTrue(payload["cards"][0]["acceptance"].startswith("python3"))
        repo = self.repository()
        try:
            self.assertEqual(repo.list_tasks(), [])
        finally:
            repo.close()

    def test_plan_apply_inserts_cards(self):
        body = json.dumps(
            {
                "cards": [
                    {"key": "T1", "title": "A", "description": "d", "acceptance": "跑测试"},
                    {
                        "key": "T2",
                        "title": "B",
                        "description": "d",
                        "acceptance": "跑测试",
                        "blocked_by": ["T1"],
                    },
                ]
            }
        )
        result = run_cli(
            ["plan", "--request", "两件事", "--apply", "--json"],
            self.repo_path,
            self.data_dir,
            extra_env=self._fake_planner_env(body),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        ids = json.loads(result.stdout)["ids"]
        self.assertEqual(len(ids), 2)
        repo = self.repository()
        try:
            tasks = {task["id"]: task for task in repo.list_tasks()}
            self.assertEqual(set(tasks), set(ids))
            self.assertEqual(tasks[ids[1]]["blocked_by"], [ids[0]])
        finally:
            repo.close()

    def test_plan_rejects_unknown_dependency(self):
        body = json.dumps(
            {
                "cards": [
                    {
                        "key": "T1",
                        "title": "A",
                        "description": "d",
                        "acceptance": "跑测试",
                        "blocked_by": ["T9"],
                    }
                ]
            }
        )
        result = run_cli(
            ["plan", "--request", "x", "--apply"],
            self.repo_path,
            self.data_dir,
            extra_env=self._fake_planner_env(body),
        )
        self.assertEqual(result.returncode, 2)
        repo = self.repository()
        try:
            self.assertEqual(repo.list_tasks(), [])
        finally:
            repo.close()

    def test_plan_requires_request_text(self):
        result = run_cli(["plan"], self.repo_path, self.data_dir)
        self.assertEqual(result.returncode, 2)

    def test_plan_rejects_both_request_and_file(self):
        result = run_cli(
            ["plan", "--request", "x", "--file", "y.txt"], self.repo_path, self.data_dir
        )
        self.assertEqual(result.returncode, 2)

    def test_daemon_with_held_lock_returns_3(self):
        """第二个 daemon 实例必须退出码 3，而不是进入调度循环。

        防的回归：cmd_daemon 不再把 AlreadyRunning 映射成 EXIT_ENV，或锁文件
        路径变化导致单实例约束失效（同一任务被两个 daemon 双跑）。
        """
        from bitlink import daemon as daemon_module

        # Windows 上 daemon 要求显式选择沙箱模式，先写配置，才能走到锁这一层
        with open(os.path.join(self.data_dir, "config.json"), "w", encoding="utf-8") as handle:
            json.dump({"exec": {"windows_sandbox": "service"}}, handle)

        lock = daemon_module.DaemonLock(os.path.join(self.data_dir, "daemon.lock"))
        self.assertTrue(lock.acquire())
        try:
            result = run_cli(["daemon"], self.repo_path, self.data_dir, timeout=30)
        finally:
            lock.release()
        self.assertEqual(result.returncode, 3)
        self.assertIn("已有", result.stderr)

    def test_say_no_wait_writes_message_without_running(self):
        """`say --no-wait` 只落库，不触发任何执行；消息 id 由 hub 生成。"""
        home = os.path.join(self.data_dir, "hub-home")
        result = run_cli(
            ["say", "--no-wait", "先记一笔", "--json"],
            self.repo_path,
            self.data_dir,
            extra_env={"BITLINK_HOME": home},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["status"], "pending")
        self.assertEqual(len(payload["message_id"]), 32)
        self.assertTrue(os.path.isfile(os.path.join(home, "hub.sqlite")))

    def test_say_unknown_project_returns_3(self):
        """`--project` 指向没 init 过的目录：当场失败（退出码 3），不入队等异步判死。"""
        home = os.path.join(self.data_dir, "hub-home-miss")
        missing = os.path.join(self.data_dir, "never-initialized")
        result = run_cli(
            ["say", "--no-wait", "发错地方了"],
            missing,
            self.data_dir,
            extra_env={"BITLINK_HOME": home},
        )
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("指定的项目没有初始化", result.stderr)
        self.assertFalse(os.path.isfile(os.path.join(home, "hub.sqlite")))

    def test_say_uses_the_project_it_was_given(self):
        """`--project` 是明确指令：落在消息的 project_hint 上，交给 router 约束判定。"""
        home = os.path.join(self.data_dir, "hub-home-hint")
        result = run_cli(
            ["say", "--no-wait", "只在这个项目里说", "--json"],
            self.repo_path,
            self.data_dir,
            extra_env={"BITLINK_HOME": home},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        message_id = json.loads(result.stdout)["message_id"]
        connection = sqlite3.connect(os.path.join(home, "hub.sqlite"))
        try:
            row = connection.execute(
                "SELECT project_hint FROM messages WHERE id = ?", (message_id,)
            ).fetchone()
        finally:
            connection.close()
        self.assertEqual(row[0], self.repo_path)


if __name__ == "__main__":
    unittest.main()
