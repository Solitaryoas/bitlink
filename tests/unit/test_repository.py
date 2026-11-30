import json
import tempfile
import threading
import unittest

from bitlink import db, versions


def make_repo(data_dir):
    conn = db.connect(data_dir)
    db.migrate(conn)
    return db.Repository(conn)


def card(task_id, **overrides):
    payload = {
        "id": task_id,
        "title": f"title {task_id}",
        "description": "desc",
        "acceptance": "acc",
        "blocked_by": [],
        "max_attempts": 3,
        "timeout_seconds": None,
    }
    payload.update(overrides)
    return payload


class RepositoryTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = self._tmp.name
        self.repo = make_repo(self.data_dir)

    def tearDown(self):
        self.repo.close()
        self._tmp.cleanup()

    def test_schema_version_is_current(self):
        row = self.repo.conn.execute(
            "SELECT value FROM meta WHERE key = 'schema_version'"
        ).fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(row["value"], str(db.SCHEMA_VERSION))

    def test_migration_from_v1_adds_chain_columns(self):
        conn = db.connect(self.data_dir)
        try:
            conn.executescript(
                "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);"
                "DELETE FROM meta WHERE key = 'schema_version';"
                "INSERT INTO meta(key, value) VALUES('schema_version', '1');"
            )
            conn.execute("DROP TABLE tasks")
            conn.execute(
                "CREATE TABLE tasks ("
                "id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,"
                "acceptance TEXT NOT NULL, status TEXT NOT NULL,"
                "blocked_by TEXT NOT NULL DEFAULT '[]',"
                "attempt_count INTEGER NOT NULL DEFAULT 0,"
                "max_attempts INTEGER NOT NULL DEFAULT 3, timeout_seconds INTEGER,"
                "block_reason TEXT, branch TEXT, worktree_path TEXT,"
                "created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
            )
            db.migrate(conn)
            columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()
            }
            version = conn.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()["value"]
        finally:
            conn.close()
        self.assertIn("base_commit", columns)
        self.assertIn("commit_sha", columns)
        self.assertEqual(version, str(db.SCHEMA_VERSION))

    def test_set_task_fields_rejects_unknown_column(self):
        self.repo.create_cards([card("t1")])
        with self.assertRaises(ValueError):
            self.repo.set_task_fields("t1", status="done")

    def test_set_task_fields_records_chain_columns(self):
        self.repo.create_cards([card("t1")])
        self.assertTrue(self.repo.set_task_fields("t1", base_commit="abc", commit_sha="def"))
        task = self.repo.get_task("t1")
        self.assertEqual(task["base_commit"], "abc")
        self.assertEqual(task["commit_sha"], "def")

    def test_create_cards_commits_whole_batch(self):
        ids = self.repo.create_cards([card("t1"), card("t2", blocked_by=["t1"])])
        self.assertEqual(ids, ["t1", "t2"])
        tasks = self.repo.list_tasks()
        self.assertEqual([t["id"] for t in tasks], ["t1", "t2"])
        self.assertEqual(tasks[0]["status"], "ready")
        self.assertEqual(tasks[0]["blocked_by"], [])
        self.assertEqual(tasks[1]["blocked_by"], ["t1"])

    def test_read_boundaries_decode_blocked_by_to_list(self):
        self.repo.create_cards([card("t1"), card("t2", blocked_by=["t1"])])

        tasks = {task["id"]: task for task in self.repo.list_tasks()}
        self.assertEqual(tasks["t1"]["blocked_by"], [])
        self.assertEqual(tasks["t2"]["blocked_by"], ["t1"])
        self.assertIsInstance(tasks["t1"]["blocked_by"], list)
        self.assertIsInstance(tasks["t2"]["blocked_by"], list)

        self.assertEqual(self.repo.get_task("t1")["blocked_by"], [])
        self.assertEqual(self.repo.get_task("t2")["blocked_by"], ["t1"])
        self.assertIsInstance(self.repo.get_task("t2")["blocked_by"], list)
        self.assertEqual(self.repo.show_task("t2")["blocked_by"], ["t1"])

    def test_transition_honours_expected_status(self):
        self.repo.create_cards([card("t1")])
        self.assertTrue(self.repo.transition("t1", ["ready"], "running"))
        self.assertEqual(self.repo.get_task("t1")["status"], "running")
        self.assertFalse(self.repo.transition("t1", ["ready"], "running"))

    def test_transition_rejects_unknown_field(self):
        self.repo.create_cards([card("t1")])
        with self.assertRaises(ValueError):
            self.repo.transition("t1", ["ready"], "running", evil="1 = 1")

    def test_concurrent_transition_only_one_wins(self):
        self.repo.create_cards([card("t1")])
        barrier = threading.Barrier(2)
        results = []

        def worker():
            conn = db.connect(self.data_dir)
            repo = db.Repository(conn)
            try:
                barrier.wait()
                results.append(repo.transition("t1", ["ready"], "running"))
            finally:
                repo.close()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sorted(results), [False, True])

    def test_claim_ready_concurrent_claim_has_single_winner(self):
        """两个连接同时 claim_ready 时只能有一个抢到任务。

        防的回归：把 `BEGIN IMMEDIATE` 去掉、或把 `WHERE status = 'ready'`
        守卫放宽后，同一任务会被派发两次（两个 codex 同改一个 worktree）。
        """
        self.repo.create_cards([card("t1")])
        barrier = threading.Barrier(2)
        claimed = []

        def worker():
            conn = db.connect(self.data_dir)
            repo = db.Repository(conn)
            try:
                barrier.wait()
                claimed.append([task["id"] for task in repo.claim_ready(1)])
            finally:
                repo.close()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(sorted(len(group) for group in claimed), [0, 1])
        self.assertEqual([task_id for group in claimed for task_id in group], ["t1"])
        self.assertEqual(self.repo.get_task("t1")["attempt_count"], 1)
        self.assertEqual(len(self.repo.list_attempts("t1")), 1)

    def test_claim_ready_skips_unmet_dependency(self):
        self.repo.create_cards([card("t1"), card("t2", blocked_by=["t1"])])
        claimed = self.repo.claim_ready(5)
        self.assertEqual([t["id"] for t in claimed], ["t1"])
        self.assertEqual(self.repo.get_task("t2")["status"], "ready")

        self.repo.transition("t1", ["running"], "done")
        claimed = self.repo.claim_ready(5)
        self.assertEqual([t["id"] for t in claimed], ["t2"])

    def test_claim_ready_records_attempt_and_counter(self):
        self.repo.create_cards([card("t1")])
        claimed = self.repo.claim_ready(1)
        self.assertEqual(claimed[0]["current_attempt_no"], 1)
        task = self.repo.get_task("t1")
        self.assertEqual(task["attempt_count"], 1)
        self.assertEqual(task["status"], "running")
        attempts = self.repo.list_attempts("t1")
        self.assertEqual(len(attempts), 1)
        self.assertEqual(attempts[0]["attempt_no"], 1)
        self.assertEqual(attempts[0]["phase"], "running")

    def test_claim_ready_respects_limit(self):
        self.repo.create_cards([card("t1"), card("t2"), card("t3")])
        claimed = self.repo.claim_ready(2)
        self.assertEqual(len(claimed), 2)

    def test_update_attempt_writes_whitelisted_fields(self):
        self.repo.create_cards([card("t1")])
        self.repo.claim_ready(1)
        self.repo.update_attempt("t1", 1, phase="failed", reason="timeout", exec_exit_code=1)
        attempt = self.repo.list_attempts("t1")[0]
        self.assertEqual(attempt["phase"], "failed")
        self.assertEqual(attempt["reason"], "timeout")
        self.assertEqual(attempt["exec_exit_code"], 1)
        with self.assertRaises(ValueError):
            self.repo.update_attempt("t1", 1, **{"phase = 'x'": 1})

    def test_recover_running_requeues_within_budget(self):
        self.repo.create_cards([card("t1")])
        self.repo.claim_ready(1)
        result = self.repo.recover_running()
        self.assertEqual(result, [("t1", "ready")])
        self.assertEqual(self.repo.get_task("t1")["status"], "ready")
        self.assertEqual(self.repo.list_attempts("t1")[0]["phase"], "interrupted")

    def test_recover_running_blocks_when_budget_exhausted(self):
        self.repo.create_cards([card("t1", max_attempts=1)])
        self.repo.claim_ready(1)
        result = self.repo.recover_running()
        self.assertEqual(result, [("t1", "blocked")])
        task = self.repo.get_task("t1")
        self.assertEqual(task["status"], "blocked")
        self.assertEqual(task["block_reason"], "interrupted_exhausted")

    def test_recover_review_task_requeues_within_budget(self):
        self.repo.create_cards([card("t1")])
        self.repo.claim_ready(1)
        self.assertTrue(self.repo.transition("t1", ["running"], "review"))
        result = self.repo.recover_running()
        self.assertEqual(result, [("t1", "ready")])
        task = self.repo.get_task("t1")
        self.assertEqual(task["status"], "ready")
        self.assertIsNone(task["block_reason"])
        self.assertEqual(self.repo.list_attempts("t1")[0]["phase"], "interrupted")

    def test_recover_review_task_blocks_when_budget_exhausted(self):
        self.repo.create_cards([card("t1", max_attempts=1)])
        self.repo.claim_ready(1)
        self.assertTrue(self.repo.transition("t1", ["running"], "review"))
        result = self.repo.recover_running()
        self.assertEqual(result, [("t1", "blocked")])
        task = self.repo.get_task("t1")
        self.assertEqual(task["status"], "blocked")
        self.assertEqual(task["block_reason"], "interrupted_exhausted")
        self.assertEqual(self.repo.list_attempts("t1")[0]["phase"], "interrupted")

    def test_show_task_returns_none_for_unknown_id(self):
        self.assertIsNone(self.repo.get_task("nope"))

    def test_record_event_appends_row(self):
        self.repo.create_cards([card("t1")])
        self.repo.record_event("t1", "human", "cancel", {"note": "manual"})
        row = self.repo.conn.execute(
            "SELECT * FROM events WHERE task_id = 't1'"
        ).fetchone()
        self.assertEqual(row["actor"], "human")
        self.assertEqual(row["type"], "cancel")
        self.assertEqual(json.loads(row["payload"]), {"note": "manual"})

    def test_transaction_rolls_back_on_keyboard_interrupt(self):
        with self.assertRaises(KeyboardInterrupt):
            with self.repo.transaction():
                self.repo.conn.execute("INSERT INTO meta(key, value) VALUES('k', 'v')")
                raise KeyboardInterrupt

        # 回滚后事务已关闭，可以立刻开启下一个事务
        with self.repo.transaction():
            self.repo.conn.execute("INSERT INTO meta(key, value) VALUES('k2', 'v2')")

        self.assertIsNone(self.repo.get_meta("k"))
        self.assertEqual(self.repo.get_meta("k2"), "v2")


    def test_update_attempt_records_review_category(self):
        """P0-2：打回归因要落库，否则失败分布统计不出来。"""
        self.repo.create_cards([card("t1")])
        self.repo.claim_ready(1)
        self.repo.update_attempt(
            "t1", 1, phase="rejected", review_verdict="reject", review_category="execute"
        )
        attempt = self.repo.list_attempts("t1")[0]
        self.assertEqual(attempt["review_verdict"], "reject")
        self.assertEqual(attempt["review_category"], "execute")

    def test_update_attempt_records_review_score(self):
        """P1-1：评分要落库，否则只能数通过率，画不出趋势。"""
        self.repo.create_cards([card("t1")])
        self.repo.claim_ready(1)
        self.repo.update_attempt(
            "t1", 1, phase="passed", review_verdict="pass", review_score=88
        )
        attempt = self.repo.list_attempts("t1")[0]
        self.assertEqual(attempt["review_score"], 88)

    def test_migration_from_v3_adds_review_score(self):
        conn = db.connect(self.data_dir)
        try:
            conn.executescript(
                "DELETE FROM meta WHERE key = 'schema_version';"
                "INSERT INTO meta(key, value) VALUES('schema_version', '3');"
            )
            conn.execute("DROP TABLE attempts")
            conn.execute(
                "CREATE TABLE attempts ("
                "id INTEGER PRIMARY KEY AUTOINCREMENT,"
                "task_id TEXT NOT NULL, attempt_no INTEGER NOT NULL,"
                "phase TEXT NOT NULL, reason TEXT,"
                "review_category TEXT,"
                "started_at TEXT NOT NULL, ended_at TEXT,"
                "UNIQUE(task_id, attempt_no))"
            )
            db.migrate(conn)
            columns = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(attempts)").fetchall()
            }
            version = conn.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()["value"]
        finally:
            conn.close()
        self.assertIn("review_score", columns)
        self.assertEqual(version, str(db.SCHEMA_VERSION))

    def test_migration_from_v5_adds_review_mode(self):
        conn = db.connect(self.data_dir)
        try:
            conn.executescript(
                "DELETE FROM meta WHERE key = 'schema_version';"
                "INSERT INTO meta(key, value) VALUES('schema_version', '5');"
                "ALTER TABLE attempts DROP COLUMN review_mode;"
            )
            db.migrate(conn)
            columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(attempts)").fetchall()
            }
            version = conn.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()["value"]
        finally:
            conn.close()
        self.assertIn("review_mode", columns)
        self.assertEqual(version, str(db.SCHEMA_VERSION))

    def test_create_cards_records_plan_schema_version(self):
        """P1-2：卡的契约版本要落库，否则事后分不清是哪版契约产出的。"""
        self.repo.create_cards([card("t1")])
        task = self.repo.get_task("t1")
        self.assertEqual(task["plan_schema_version"], versions.PLAN_SCHEMA_VERSION)
        self.assertEqual(task["planner_prompt_version"], versions.UNKNOWN_VERSION)

    def test_create_cards_records_planner_prompt_version(self):
        """planner 产出的卡与手写的卡要能分开统计。"""
        self.repo.create_cards(
            [card("t1")], planner_prompt_version=versions.PLANNER_PROMPT_VERSION
        )
        task = self.repo.get_task("t1")
        self.assertEqual(task["planner_prompt_version"], versions.PLANNER_PROMPT_VERSION)

    def test_migration_from_v4_adds_version_columns(self):
        conn = db.connect(self.data_dir)
        try:
            conn.executescript(
                "DELETE FROM meta WHERE key = 'schema_version';"
                "INSERT INTO meta(key, value) VALUES('schema_version', '4');"
                "ALTER TABLE tasks DROP COLUMN plan_schema_version;"
                "ALTER TABLE tasks DROP COLUMN planner_prompt_version;"
                "ALTER TABLE tasks DROP COLUMN template_version;"
                "ALTER TABLE attempts DROP COLUMN template_version;"
            )
            db.migrate(conn)
            task_columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()
            }
            attempt_columns = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(attempts)").fetchall()
            }
            version = conn.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()["value"]
        finally:
            conn.close()
        for name in ("plan_schema_version", "planner_prompt_version", "template_version"):
            self.assertIn(name, task_columns)
        self.assertIn("template_version", attempt_columns)
        self.assertEqual(version, str(db.SCHEMA_VERSION))

    def test_migration_from_v2_adds_review_category(self):
        conn = db.connect(self.data_dir)
        try:
            conn.executescript(
                "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);"
                "DELETE FROM meta WHERE key = 'schema_version';"
                "INSERT INTO meta(key, value) VALUES('schema_version', '2');"
            )
            conn.execute("DROP TABLE attempts")
            conn.execute(
                "CREATE TABLE attempts ("
                "id INTEGER PRIMARY KEY AUTOINCREMENT,"
                "task_id TEXT NOT NULL, attempt_no INTEGER NOT NULL,"
                "phase TEXT NOT NULL, reason TEXT,"
                "started_at TEXT NOT NULL, ended_at TEXT,"
                "UNIQUE(task_id, attempt_no))"
            )
            db.migrate(conn)
            columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(attempts)").fetchall()
            }
            version = conn.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()["value"]
        finally:
            conn.close()
        self.assertIn("review_category", columns)
        self.assertEqual(version, str(db.SCHEMA_VERSION))


    # ---- P2-2 优先级 ----
    def test_create_cards_records_priority(self):
        self.repo.create_cards([card("low"), card("high", priority=5)])
        self.assertEqual(self.repo.get_task("low")["priority"], 0)
        self.assertEqual(self.repo.get_task("high")["priority"], 5)

    def test_claim_ready_prefers_higher_priority(self):
        """插队只在派发顺序上生效：高优先级的 ready 卡先被认领，低的后。"""
        self.repo.create_cards([card("first"), card("later", priority=9)])
        self.assertEqual(self.repo.claim_ready(1)[0]["id"], "later")
        self.assertEqual(self.repo.claim_ready(1)[0]["id"], "first")

    def test_migration_from_v6_adds_priority(self):
        conn = db.connect(self.data_dir)
        try:
            conn.executescript(
                "DELETE FROM meta WHERE key = 'schema_version';"
                "INSERT INTO meta(key, value) VALUES('schema_version', '6');"
                "ALTER TABLE tasks DROP COLUMN priority;"
            )
            db.migrate(conn)
            columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()
            }
            version = conn.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()["value"]
        finally:
            conn.close()
        self.assertIn("priority", columns)
        self.assertEqual(version, str(db.SCHEMA_VERSION))

    def test_migration_repairs_v8_database_missing_priority(self):
        """历史 bug 可能把版本号写成 8 却没补 priority；迁移要按列存在性兜底。"""
        conn = db.connect(self.data_dir)
        try:
            conn.executescript(
                "DELETE FROM meta WHERE key = 'schema_version';"
                "INSERT INTO meta(key, value) VALUES('schema_version', '8');"
                "ALTER TABLE tasks DROP COLUMN priority;"
                "ALTER TABLE attempts DROP COLUMN exec_sandbox;"
                "ALTER TABLE attempts DROP COLUMN review_sandbox;"
            )
            db.migrate(conn)
            task_columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()
            }
            attempt_columns = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(attempts)").fetchall()
            }
        finally:
            conn.close()
        self.assertIn("priority", task_columns)
        self.assertIn("exec_sandbox", attempt_columns)
        self.assertIn("review_sandbox", attempt_columns)

    def test_migration_from_v7_adds_sandbox_columns(self):
        """隔离强度要能事后核对，旧库升级后必须有这两列。"""
        conn = db.connect(self.data_dir)
        try:
            conn.executescript(
                "DELETE FROM meta WHERE key = 'schema_version';"
                "INSERT INTO meta(key, value) VALUES('schema_version', '7');"
                "ALTER TABLE attempts DROP COLUMN exec_sandbox;"
                "ALTER TABLE attempts DROP COLUMN review_sandbox;"
            )
            db.migrate(conn)
            columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(attempts)").fetchall()
            }
            version = conn.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()["value"]
        finally:
            conn.close()
        self.assertIn("exec_sandbox", columns)
        self.assertIn("review_sandbox", columns)
        self.assertEqual(version, str(db.SCHEMA_VERSION))


if __name__ == "__main__":
    unittest.main()
