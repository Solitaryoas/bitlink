"""任务卡流水线（bitlink/pipeline.py）单元测试。

流水线是只读视图：阶段状态完全由 tasks / attempts / events 和 attempts/<task>/<n>/ 下的日志文件决定。
这里用临时目录伪造这些事实，覆盖每条阶段判定和日志解析，不启动任何进程。
"""

import json
import os
import tempfile
import unittest
from datetime import datetime, timezone

from bitlink import db, pipeline


def _iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="seconds")


def _stage(pipeline_view, key):
    return next(stage for stage in pipeline_view["stages"] if stage["key"] == key)


def _states(pipeline_view):
    return {stage["key"]: stage["state"] for stage in pipeline_view["stages"]}


def _write(path, rows):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")


class ReadLogTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="bitlink-pipeline-")
        self.addCleanup(lambda: __import__("shutil").rmtree(self.dir, True))
        self.log = os.path.join(self.dir, "events.jsonl")

    def test_pairs_started_and_completed_items_and_keeps_running(self):
        _write(
            self.log,
            [
                {"type": "thread.started", "thread_id": "th-1"},
                {"type": "turn.started"},
                {
                    "type": "item.started",
                    "item": {"id": "i1", "type": "command_execution", "command": "powershell -NoProfile -Command pnpm test"},
                },
                {
                    "type": "item.completed",
                    "item": {"id": "i1", "type": "command_execution", "command": "powershell -NoProfile -Command pnpm test", "exit_code": 1},
                },
                {"type": "item.started", "item": {"id": "i2", "type": "agent_message", "text": "测试跑完了"}},
                {"type": "item.completed", "item": {"id": "i2", "type": "agent_message", "text": "测试跑完了，有一条失败"}},
                {
                    "type": "item.started",
                    "item": {"id": "i3", "type": "file_change", "changes": [{"path": "web/src/App.tsx", "kind": "update"}]},
                },
            ],
        )
        log = pipeline.read_log(self.log)
        self.assertEqual(len(log["entries"]), 5)
        first, second, third = log["entries"][2], log["entries"][3], log["entries"][4]
        # started/completed 按 id 合成一条：进行中的条目完成后不重复出现
        self.assertEqual(first["status"], "completed")
        self.assertEqual(first["exit_code"], 1)
        self.assertEqual(first["text"], "pnpm test")  # 去掉 powershell -Command 包装
        self.assertEqual(second["status"], "completed")
        self.assertEqual(second["text"], "测试跑完了，有一条失败")
        self.assertEqual(third["status"], "running")
        self.assertEqual(log["counts"], {"command_execution": 1, "agent_message": 1})
        self.assertEqual(log["in_progress"], ["修改 App.tsx"])
        self.assertEqual(log["last"]["agent_message"], "测试跑完了，有一条失败")
        self.assertFalse(log["truncated"])

    def test_completed_without_started_and_unparsed_lines_are_kept_in_order(self):
        with open(self.log, "w", encoding="utf-8") as handle:
            handle.write("not json at all\n")
            handle.write(json.dumps({"type": "item.completed", "item": {"id": "x", "type": "web_search", "query": "sqlite wal"}}) + "\n")
            handle.write(json.dumps({"type": "turn.completed", "usage": {"input_tokens": 10, "output_tokens": 5}}) + "\n")
        log = pipeline.read_log(self.log)
        self.assertEqual([entry["kind"] for entry in log["entries"]], ["unparsed", "item.completed", "turn.completed"])
        self.assertEqual(log["entries"][0]["text"], "not json at all")
        self.assertEqual(log["entries"][1]["text"], "搜索 sqlite wal")
        self.assertIn("输入 10 tok", log["entries"][2]["text"])

    def test_missing_file_is_none_and_tail_is_limited(self):
        self.assertIsNone(pipeline.read_log(None))
        self.assertIsNone(pipeline.read_log(os.path.join(self.dir, "nope.jsonl")))
        _write(self.log, [{"type": "turn.started"}] * (pipeline.LOG_TAIL_LIMIT + 25))
        log = pipeline.read_log(self.log)
        self.assertEqual(len(log["entries"]), pipeline.LOG_TAIL_LIMIT)
        self.assertTrue(log["truncated"])


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="bitlink-pipeline-")
        self.addCleanup(lambda: __import__("shutil").rmtree(self.dir, True))
        self.now = datetime(2026, 11, 30, 8, 0, 0, tzinfo=timezone.utc).timestamp()

    def _task(self, **overrides):
        task = {
            "id": "t1",
            "status": db.STATUS_READY,
            "created_at": _iso(self.now - 100),
            "updated_at": _iso(self.now - 100),
            "attempt_count": 0,
        }
        task.update(overrides)
        return task

    def _attempt(self, **overrides):
        attempt = {"attempt_no": 1, "phase": "running", "started_at": _iso(self.now - 80), "ended_at": None}
        attempt.update(overrides)
        return attempt

    def test_ready_card_is_queued_and_active(self):
        view = pipeline.build(self.dir, self._task(), None, [], now=self.now)
        self.assertEqual(
            _states(view),
            {"queued": "active", "worktree": "pending", "exec": "pending", "review": "pending", "commit": "pending"},
        )
        self.assertEqual(view["current"], "queued")
        self.assertEqual(_stage(view, "queued")["duration_seconds"], 100)
        self.assertIsNone(view["activity"])

    def test_stages_carry_agent_and_model_from_config(self):
        with open(os.path.join(self.dir, "config.json"), "w", encoding="utf-8") as handle:
            json.dump({"exec": {"model": "workbuddy/gpt-x"}, "review": {"model": "workbuddy/review-y"}}, handle)
        view = pipeline.build(self.dir, self._task(), None, [], now=self.now)
        self.assertEqual(_stage(view, "queued")["agent"], "调度器")
        self.assertIsNone(_stage(view, "queued")["model"])
        self.assertEqual(_stage(view, "exec")["agent"], "Codex")
        self.assertEqual(_stage(view, "exec")["model"], "workbuddy/gpt-x")
        self.assertEqual(_stage(view, "review")["agent"], "Codex 复审")
        self.assertEqual(_stage(view, "review")["model"], "workbuddy/review-y")
        self.assertEqual(_stage(view, "commit")["agent"], "git")
        # compact 视图也要保留 agent/model，侧边栏靠它显示「谁在跑」
        compact = pipeline.build(self.dir, self._task(), None, [], compact=True, now=self.now)
        self.assertEqual(_stage(compact, "exec")["model"], "workbuddy/gpt-x")

    def test_static_gate_review_has_no_model(self):
        attempt = self._attempt(review_mode="static")
        view = pipeline.build(self.dir, self._task(status=db.STATUS_RUNNING, attempt_count=1), attempt, [], now=self.now)
        self.assertEqual(_stage(view, "review")["agent"], "静态闸门")
        self.assertIsNone(_stage(view, "review")["model"])

    def test_missing_config_leaves_llm_model_none(self):
        view = pipeline.build(self.dir, self._task(), None, [], now=self.now)
        self.assertEqual(_stage(view, "exec")["agent"], "Codex")
        self.assertIsNone(_stage(view, "exec")["model"])

    def test_running_card_shows_exec_active_with_in_progress_activity(self):
        log_path = os.path.join(self.dir, "attempts", "t1", "1", "events.jsonl")
        _write(
            log_path,
            [
                {"type": "thread.started", "thread_id": "th-9"},
                {"type": "item.completed", "item": {"id": "c1", "type": "command_execution", "command": "ls web"}},
                {"type": "item.started", "item": {"id": "c2", "type": "command_execution", "command": "pnpm -C web test"}},
            ],
        )
        attempt = self._attempt(exec_jsonl_path=log_path)
        view = pipeline.build(self.dir, self._task(status=db.STATUS_RUNNING, attempt_count=1), attempt, [{"type": "claimed", "at": _iso(self.now - 80)}], now=self.now)
        states = _states(view)
        self.assertEqual(states["queued"], "done")
        self.assertEqual(states["worktree"], "done")
        self.assertEqual(states["exec"], "active")
        self.assertEqual(states["review"], "pending")
        self.assertEqual(states["commit"], "pending")
        self.assertEqual(view["current"], "exec")
        self.assertEqual(view["attempt_no"], 1)
        self.assertEqual(view["activity"]["source"], "exec")
        self.assertEqual(view["activity"]["in_progress"], ["pnpm -C web test"])
        # 最近一条命令包含正在跑的那条：看板卡片上要显示「此刻在跑什么」
        self.assertEqual(view["activity"]["last_command"], "pnpm -C web test")
        self.assertEqual(view["activity"]["counts"], {"command_execution": 1})
        self.assertEqual(len(view["activity"]["log"]), 3)
        self.assertFalse(view["activity"]["log_truncated"])

    def test_compact_view_omits_log_entries_and_durations(self):
        log_path = os.path.join(self.dir, "attempts", "t1", "1", "events.jsonl")
        _write(log_path, [{"type": "item.completed", "item": {"id": "c1", "type": "agent_message", "text": "做完一半"}}])
        attempt = self._attempt(exec_jsonl_path=log_path)
        task = self._task(status=db.STATUS_RUNNING, attempt_count=1)
        view = pipeline.build(self.dir, task, attempt, [], compact=True, now=self.now)
        self.assertNotIn("log", view["activity"])
        self.assertEqual(view["activity"]["last_message"], "做完一半")
        for stage in view["stages"]:
            self.assertNotIn("duration_seconds", stage)
        # 日志不存在时 compact 视图照样能给出阶段，只是没有活动信息
        bare = pipeline.build(self.dir, task, self._attempt(attempt_no=7), [], compact=True, now=self.now)
        self.assertEqual(_states(bare)["exec"], "active")
        self.assertIsNone(bare["activity"])

    def test_passed_review_and_static_gate_reach_commit(self):
        review_log = os.path.join(self.dir, "attempts", "t1", "1", "review.jsonl")
        _write(review_log, [{"type": "item.completed", "item": {"id": "r1", "type": "agent_message", "text": "通过"}}])
        attempt = self._attempt(
            phase="passed",
            started_at=_iso(self.now - 90),
            ended_at=_iso(self.now - 10),
            exec_exit_code=0,
            review_verdict="pass",
            review_score=4,
            review_jsonl_path=review_log,
        )
        task = self._task(status=db.STATUS_DONE, attempt_count=1, commit_sha="abc1234")
        events = [
            {"type": "claimed", "at": _iso(self.now - 90)},
            {"type": "done", "at": _iso(self.now - 5)},
        ]
        view = pipeline.build(self.dir, task, attempt, events, now=self.now)
        self.assertEqual(_states(view), {key: "done" for key, _ in pipeline.STAGES})
        self.assertIsNone(view["current"])
        self.assertEqual(_stage(view, "review")["detail"], "评分 4")
        self.assertEqual(_stage(view, "commit")["detail"], "abc1234")
        self.assertEqual(_stage(view, "commit")["duration_seconds"], 5)
        # 执行日志不存在、复审日志存在：日志区显示复审会话
        self.assertEqual(view["activity"]["source"], "review")

        static = pipeline.build(
            self.dir,
            self._task(status=db.STATUS_DONE, attempt_count=1),
            {**attempt, "review_mode": "static", "review_verdict": None, "review_jsonl_path": None},
            events,
            now=self.now,
        )
        self.assertEqual(_states(static), {key: "done" for key, _ in pipeline.STAGES})
        self.assertEqual(_stage(static, "review")["detail"], "静态闸门")

    def test_exec_failure_skips_review_and_commit(self):
        log_path = os.path.join(self.dir, "attempts", "t1", "1", "events.jsonl")
        report_path = os.path.join(self.dir, "attempts", "t1", "1", "report.json")
        _write(log_path, [{"type": "error", "message": "模型超时"}])
        _write(report_path, [{"summary": "超时"}])
        attempt = self._attempt(
            phase="timeout",
            ended_at=_iso(self.now - 5),
            reason="执行超时",
            exec_jsonl_path=log_path,
            report_path=report_path,
        )
        view = pipeline.build(
            self.dir,
            self._task(status=db.STATUS_READY, attempt_count=1),
            attempt,
            [{"type": "claimed", "at": _iso(self.now - 80)}],
            now=self.now,
        )
        self.assertEqual(_states(view), {"queued": "done", "worktree": "done", "exec": "failed", "review": "skipped", "commit": "skipped"})
        self.assertIsNone(view["current"])
        self.assertEqual(_stage(view, "exec")["detail"], "执行超时")
        self.assertEqual(view["activity"]["log"][0]["text"], "模型超时")

    def test_rejected_review_and_review_in_progress(self):
        exec_log = os.path.join(self.dir, "attempts", "t1", "1", "events.jsonl")
        review_log = os.path.join(self.dir, "attempts", "t1", "1", "review.jsonl")
        _write(exec_log, [{"type": "item.completed", "item": {"id": "c1", "type": "agent_message", "text": "实现完了"}}])
        _write(review_log, [{"type": "item.started", "item": {"id": "r1", "type": "command_execution", "command": "pnpm test"}}])

        rejected = pipeline.build(
            self.dir,
            self._task(status=db.STATUS_READY, attempt_count=1),
            self._attempt(
                phase="rejected",
                ended_at=_iso(self.now - 5),
                exec_exit_code=0,
                review_verdict="reject",
                review_reason="缺测试",
                exec_jsonl_path=exec_log,
                review_jsonl_path=review_log,
            ),
            [{"type": "claimed", "at": _iso(self.now - 80)}],
            now=self.now,
        )
        self.assertEqual(_states(rejected), {"queued": "done", "worktree": "done", "exec": "done", "review": "failed", "commit": "skipped"})
        self.assertEqual(_stage(rejected, "review")["detail"], "缺测试")

        reviewing = pipeline.build(
            self.dir,
            self._task(status=db.STATUS_REVIEW, attempt_count=1),
            self._attempt(phase="reviewing", exec_exit_code=0, exec_jsonl_path=exec_log, review_jsonl_path=review_log),
            [{"type": "claimed", "at": _iso(self.now - 80)}],
            now=self.now,
        )
        states = _states(reviewing)
        self.assertEqual(states["exec"], "done")
        self.assertEqual(states["review"], "active")
        self.assertEqual(states["commit"], "pending")
        self.assertEqual(reviewing["current"], "review")
        # 复审进行中时日志切到复审会话
        self.assertEqual(reviewing["activity"]["source"], "review")
        self.assertEqual(reviewing["activity"]["in_progress"], ["pnpm test"])

    def test_blocked_card_keeps_queue_active_with_reason_and_cancelled_card_skips(self):
        blocked = pipeline.build(self.dir, self._task(status=db.STATUS_BLOCKED, block_reason="等待依赖"), None, [], now=self.now)
        self.assertEqual(_states(blocked)["queued"], "active")
        self.assertEqual(_stage(blocked, "queued")["detail"], "等待依赖")
        self.assertEqual(blocked["current"], "queued")

        cancelled = pipeline.build(self.dir, self._task(status=db.STATUS_CANCELLED), None, [], now=self.now)
        self.assertEqual(
            _states(cancelled),
            {"queued": "skipped", "worktree": "skipped", "exec": "skipped", "review": "skipped", "commit": "skipped"},
        )
        self.assertIsNone(cancelled["current"])


class LoadTest(unittest.TestCase):
    def test_load_reads_latest_attempt_and_claim_time_from_it(self):
        data_dir = tempfile.mkdtemp(prefix="bitlink-pipeline-db-")
        self.addCleanup(lambda: __import__("shutil").rmtree(data_dir, True))
        conn = db.connect(data_dir)
        db.migrate(conn)
        repo = db.Repository(conn)
        repo.create_cards(
            [
                {
                    "id": "t-load",
                    "title": "会被重试两次的卡",
                    "description": "",
                    "acceptance": json.dumps({"items": []}),
                    "blocked_by": [],
                }
            ]
        )
        repo.record_event("t-load", "daemon", "claimed", {"attempt_no": 1})
        repo.record_event("t-load", "daemon", "claimed", {"attempt_no": 2})
        conn.execute(
            "INSERT INTO attempts(task_id, attempt_no, phase, exec_exit_code, started_at)"
            " VALUES('t-load', 1, 'failed', 1, '2026-11-30T01:00:00+00:00')",
        )
        conn.execute(
            "INSERT INTO attempts(task_id, attempt_no, phase, started_at)"
            " VALUES('t-load', 2, 'running', '2026-11-30T02:00:00+00:00')",
        )
        conn.commit()
        task = repo.get_task("t-load")
        task["status"] = db.STATUS_RUNNING

        view = pipeline.load(conn, data_dir, task, compact=True)
        self.assertEqual(view["attempt_no"], 2)
        self.assertEqual(view["attempt_count"], 0)
        self.assertEqual(view["current"], "worktree")  # 已认领、执行日志还没落盘
        # 排队阶段结束于第二次认领，而不是第一条 claimed 事件
        self.assertEqual(_stage(view, "queued")["ended_at"], "2026-11-30T02:00:00+00:00")
        conn.close()


if __name__ == "__main__":
    unittest.main()
