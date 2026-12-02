"""worker：单实例文件锁、崩溃恢复、依赖门控派发、超时终止与优雅退出。

每张任务在独立 worktree 里执行；状态变化一律走 Repository 的条件更新，
人工命令与 worker 的竞争由 SQL 的 `WHERE status IN (...)` 裁决。
"""

import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import FIRST_COMPLETED
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from concurrent.futures import wait as wait_futures

from bitlink import config as config_module
from bitlink import db, procs, running, staticgate, versions, worktree
from bitlink.executors.codex import CodexExecutor
from bitlink.report import load_report
from bitlink.review import SCORE_UNKNOWN, VALID_CATEGORIES, CodexReviewer, ReviewResult
BLOCKING_DEP_STATUSES = {db.STATUS_CANCELLED, db.STATUS_FAILED, db.STATUS_BLOCKED}
MONITOR_INTERVAL_SECONDS = 0.5


class AlreadyRunning(RuntimeError):
    """已有 worker 实例持有文件锁。"""


class WorkerLock:
    """跨平台排他文件锁：Windows 用 msvcrt，POSIX 用 fcntl。"""

    def __init__(self, path):
        self.path = path
        self._handle = None

    def acquire(self):
        os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        handle = open(self.path, "a+b")
        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            handle.close()
            return False
        self._handle = handle
        return True

    def release(self):
        if self._handle is None:
            return
        try:
            if os.name == "nt":
                import msvcrt

                self._handle.seek(0)
                msvcrt.locking(self._handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(self._handle.fileno(), fcntl.LOCK_UN)
        finally:
            self._handle.close()
            self._handle = None


class Worker:
    def __init__(
        self,
        config,
        executor=None,
        reviewer=None,
        sleep_fn=time.sleep,
        max_iterations=None,
    ):
        self.config = config
        self.project_root = config["project_root"]
        self.data_dir = config["data_dir"]
        self.concurrency = int(config.get("concurrency") or 2)
        self.poll_interval = float(config.get("poll_interval_seconds") or 0)
        self.timeout_seconds = int(config.get("timeout_seconds") or 1800)
        self.worktrees_dir = os.path.join(self.data_dir, "worktrees")
        self.attempts_dir = os.path.join(self.data_dir, "attempts")
        self.sleep_fn = sleep_fn
        self.max_iterations = max_iterations

        self.registry = procs.ProcessRegistry()
        self._active = {}
        self._active_lock = threading.Lock()
        self._monitor_stop = threading.Event()
        # 常驻线程池：tick 只负责提交，不在调用线程里等执行结束。
        self._pool = None
        self._futures = set()
        self._futures_lock = threading.Lock()

        exec_config = config.get("exec") or {}
        review_config = config.get("review") or {}
        self.executor = executor or CodexExecutor(
            project_root=self.project_root,
            model=exec_config.get("model"),
            registry=self.registry,
            data_dir=self.data_dir,
            sandbox_mode=exec_config.get("windows_sandbox"),
        )
        self.reviewer = reviewer or CodexReviewer(
            project_root=self.project_root,
            model=review_config.get("model"),
            registry=self.registry,
            data_dir=self.data_dir,
            sandbox_mode=review_config.get("windows_sandbox"),
        )
        self.exec_sandbox = (exec_config.get("windows_sandbox") or "")
        self.review_sandbox = (review_config.get("windows_sandbox") or "")
        self.repo = None
        self.base_ref = None
        self._stop = False

    # --- lifecycle ------------------------------------------------------

    def run(self):
        if os.name == "nt" and isinstance(self.executor, CodexExecutor):
            exec_mode = (self.config.get("exec") or {}).get("windows_sandbox")
            if exec_mode not in ("bypass", "service"):
                raise config_module.ConfigError(
                    "Windows 上必须显式选择 Codex 执行模式。在 "
                    f"{os.path.join(self.data_dir, 'config.json')} 写入 "
                    '{"exec": {"windows_sandbox": "bypass"}}（隔离只靠 worktree，'
                    "agent 拥有当前用户权限）或 \"service\"（保留沙箱，但 agent "
                    "产出的文件可能因 ACL 无法被读取）"
                )
            if exec_mode == "bypass":
                print(
                    "警告：执行 agent 以 --dangerously-bypass-approvals-and-sandbox 运行，"
                    "拥有当前用户的完整权限；隔离边界只有 worktree。",
                    file=sys.stderr,
                )
        lock = WorkerLock(os.path.join(self.data_dir, "worker.lock"))
        if not lock.acquire():
            raise AlreadyRunning(f"已有 worker 实例持有锁：{lock.path}")

        self.repo = db.Repository(db.connect(self.data_dir))
        monitor = None
        try:
            db.migrate(self.repo.conn)
            self.base_ref = self.repo.get_meta("base_ref") or config_module.git_head(
                self.project_root
            )
            self.repo.recover_running()
            self._prune_worktrees("startup")
            monitor = threading.Thread(
                target=self._monitor_cancellations,
                name="bitlink-cancel-monitor",
                daemon=True,
            )
            monitor.start()
            iterations = 0
            while not self._stop:
                claimed = self.tick()
                # max_iterations 数的是「派发批次」，不是空转轮询次数：
                # 否则一张慢卡会把预算耗在等待上，重试和下游卡永远轮不到。
                if claimed or not self._snapshot_futures():
                    iterations += 1
                if self.max_iterations is not None and iterations >= self.max_iterations:
                    break
                self._wait_for_progress()
        except KeyboardInterrupt:
            self.stop()
            self._drain_futures(self._snapshot_futures())
        finally:
            self._monitor_stop.set()
            if monitor is not None:
                monitor.join(timeout=2)
            # 先等工作线程退出，再关闭数据库连接，避免 worker 用已关闭的 repo。
            self._shutdown_pool()
            if self._stop:
                # stop 可能由 worker 里的中断或外部调用触发；统一收敛遗留的
                # running/review，防止状态卡死。正常跑到 max_iterations 不走这里。
                self.repo.recover_running()
            self.repo.close()
            self.repo = None
            lock.release()

    def stop(self):
        """停止调度并终止所有登记在跑的子进程（Ctrl+C 与外部调用共用）。"""
        self._stop = True
        self.registry.terminate_all()

    def _monitor_cancellations(self):
        """轻量监督线程：发现有任务被人工 cancel 时终止它的子进程。

        CLI 只改数据库，不直接与 worker 通信；worker 也不能阻塞在
        `executor.run` 里轮询，所以用独立线程按固定间隔读状态。
        """
        while not self._monitor_stop.wait(MONITOR_INTERVAL_SECONDS):
            with self._active_lock:
                active = list(self._active)
            if not active:
                continue
            try:
                tasks = {task["id"]: task for task in self.repo.list_tasks()}
            except Exception:  # noqa: BLE001 - 监督线程不能因一次查询失败退出
                continue
            for task_id in active:
                task = tasks.get(task_id)
                if task is None or task["status"] == db.STATUS_CANCELLED:
                    self.registry.terminate(task_id)

    # --- scheduling -----------------------------------------------------

    def tick(self):
        """认领空闲槽位并立即返回；实际执行交给常驻线程池。

        不能在本方法里等 future 结束：单卡默认超时 1800 秒，等待期间
        worker 主循环停摆，新入队的卡即使还有空闲并发槽也完全不动。
        """
        if self._stop:
            return []
        self._block_unrecoverable_dependencies()
        free_slots = self.concurrency - self.repo.count_by_status(
            [db.STATUS_RUNNING, db.STATUS_REVIEW]
        )
        if free_slots <= 0:
            return []
        claimed = self.repo.claim_ready(free_slots)
        if not claimed:
            return []
        futures = []
        try:
            for task in claimed:
                futures.append(self._submit(task))
        except KeyboardInterrupt:
            # 中断落在提交窗口：已提交的任务也要先终止，不能只等池关闭。
            self.stop()
            self._drain_futures(futures)
            raise
        return claimed

    def _submit(self, task):
        if self._pool is None:
            self._pool = ThreadPoolExecutor(
                max_workers=max(1, self.concurrency), thread_name_prefix="bitlink-task"
            )
        future = self._pool.submit(self._process, task)
        with self._futures_lock:
            self._futures.add(future)
        future.add_done_callback(self._forget_future)
        return future

    def _forget_future(self, future):
        with self._futures_lock:
            self._futures.discard(future)

    def _snapshot_futures(self):
        with self._futures_lock:
            return list(self._futures)

    def _wait_for_progress(self):
        """有任务在跑时等任一完成；空闲时按轮询间隔醒来查看新卡。"""
        futures = self._snapshot_futures()
        timeout = self.poll_interval if self.poll_interval > 0 else 0.01
        if futures:
            wait_futures(futures, timeout=timeout, return_when=FIRST_COMPLETED)
        else:
            self.sleep_fn(timeout)

    def _shutdown_pool(self):
        """收尾线程池：正常退出等任务自然结束，stop 路径走有界终止。"""
        futures = self._snapshot_futures()
        if self._stop:
            self._drain_futures(futures)
        elif futures:
            wait_futures(futures)
        pool = self._pool
        self._pool = None
        if pool is not None:
            pool.shutdown(wait=True)

    def _drain_futures(self, futures):
        """有界等待本轮 future 结束，每轮先 stop() 兜住「terminate 后才登记」的窗口。"""
        pending = list(futures)
        while pending:
            self.stop()
            for future in pending:
                try:
                    future.result(timeout=1)
                except FuturesTimeoutError:
                    pass
                except BaseException:  # noqa: BLE001 - 中断路径只关心尽快收尾
                    pass
            pending = [future for future in pending if not future.done()]

    def _block_unrecoverable_dependencies(self):
        tasks = {task["id"]: task for task in self.repo.list_tasks()}
        for task in tasks.values():
            if task["status"] != db.STATUS_READY:
                continue
            for dependency_id in task["blocked_by"]:
                dependency = tasks.get(dependency_id)
                if dependency is None:
                    reason = f"dependency:{dependency_id}:missing"
                elif dependency["status"] in BLOCKING_DEP_STATUSES:
                    reason = f"dependency:{dependency_id}:{dependency['status']}"
                else:
                    continue
                if self.repo.transition(
                    task["id"], [db.STATUS_READY], db.STATUS_BLOCKED, block_reason=reason
                ):
                    self.repo.record_event(
                        task["id"], "worker", "blocked", {"reason": reason}
                    )
                break

    # --- one attempt ----------------------------------------------------

    def _process(self, task):
        task_id = task["id"]
        attempt_no = task["current_attempt_no"]
        with self._active_lock:
            self._active[task_id] = attempt_no
        try:
            self._run_attempt(task_id, attempt_no)
        except KeyboardInterrupt:
            # 测试注入或线程内中断：置 stop，交给 run 收尾时统一 recover。
            self.stop()
            raise
        except Exception as exc:  # noqa: BLE001 - 记录后转 failed，避免线程静默死亡
            self._fail(task_id, attempt_no, "internal_error", f"{type(exc).__name__}: {exc}")
        finally:
            with self._active_lock:
                self._active.pop(task_id, None)

    def _run_attempt(self, task_id, attempt_no):
        attempt_dir = os.path.join(self.attempts_dir, task_id, str(attempt_no))

        current = self.repo.get_task(task_id)
        dependencies = (current or {}).get("blocked_by") or []
        try:
            base_commit = worktree.resolve_chain_base(
                self.project_root, self.base_ref, dependencies
            )
        except worktree.WorktreeError as exc:
            self._fail(task_id, attempt_no, exc.reason, str(exc))
            return

        try:
            worktree_path = worktree.ensure_worktree(
                self.project_root,
                task_id,
                base_commit,
                self.worktrees_dir,
                data_dir=self.data_dir,
                on_create=lambda path: self._setup_worktree(path, attempt_dir),
            )
        except worktree.WorktreeError as exc:
            self._fail(task_id, attempt_no, exc.reason, str(exc))
            return

        running.write_marker(self.data_dir, task_id, pid=os.getpid())
        try:
            self._execute_attempt(
                task_id, attempt_no, attempt_dir, worktree_path, base_commit
            )
        finally:
            # 只清自己的标记：exec/review 子进程会把标记改成自己的 pid 并在退出时删除。
            running.clear_marker(self.data_dir, task_id, pid=os.getpid())

    def _setup_worktree(self, worktree_path, attempt_dir):
        """新建 worktree 后执行初始化命令（装依赖等）；失败转 setup 失败。"""
        settings = self.config.get("worktree") or {}
        command = settings.get("setup_command")
        if not command:
            return
        os.makedirs(attempt_dir, exist_ok=True)
        log_path = os.path.join(attempt_dir, "setup.log")
        timeout_seconds = settings.get("setup_timeout_seconds") or 900
        with open(log_path, "wb") as handle:
            try:
                completed = subprocess.run(
                    command,
                    shell=True,
                    cwd=worktree_path,
                    stdout=handle,
                    stderr=subprocess.STDOUT,
                    timeout=timeout_seconds,
                )
            except subprocess.TimeoutExpired as exc:
                raise worktree.WorktreeError(
                    f"worktree 初始化超时（{timeout_seconds} 秒）：{command}，详见 {log_path}",
                    reason="worktree_setup_failed",
                ) from exc
        if completed.returncode != 0:
            raise worktree.WorktreeError(
                f"worktree 初始化命令失败（退出码 {completed.returncode}）：{command}，详见 {log_path}",
                reason="worktree_setup_failed",
            )

    def _prune_worktrees(self, trigger):
        """按保留策略清理已完成任务的 worktree 目录，只删目录、保留分支。

        配置见 `worktree.keep_days_done` / `worktree.max_count`；非 done 任务
        一律不动，清理失败也不影响任务推进。
        """
        settings = self.config.get("worktree") or {}
        try:
            keep_days = int(settings.get("keep_days_done") or 0)
            max_count = int(settings.get("max_count") or 0)
        except (TypeError, ValueError):
            return []
        if keep_days <= 0 and max_count <= 0:
            return []
        if self.repo is None:
            return []
        try:
            removed = worktree.prune_worktrees(
                self.project_root,
                self.worktrees_dir,
                self.data_dir,
                self.repo.list_tasks(),
                keep_days_done=keep_days,
                max_count=max_count,
            )
        except Exception:  # noqa: BLE001 - 清理失败不能阻断任务执行
            return []
        for item in removed:
            task_id = item.get("task_id")
            try:
                # 目录已删：清掉 worktree_path，工作区看板不再展示失效入口。
                self.repo.transition(
                    task_id, [db.STATUS_DONE], db.STATUS_DONE, worktree_path=None
                )
                self.repo.record_event(
                    task_id,
                    "worker",
                    "worktree_pruned",
                    {
                        "path": item.get("path"),
                        "reason": item.get("reason"),
                        "age_days": item.get("age_days"),
                        "trigger": trigger,
                    },
                )
            except Exception:  # noqa: BLE001 - 单个任务清库失败不影响其它任务
                continue
        return removed

    def _execute_attempt(self, task_id, attempt_no, attempt_dir, worktree_path, base_commit):
        changed = self.repo.transition(
            task_id,
            [db.STATUS_RUNNING],
            db.STATUS_RUNNING,
            branch=worktree.branch_name(task_id),
            worktree_path=worktree_path,
            base_commit=base_commit,
        )
        if not changed:
            current = self.repo.get_task(task_id)
            if current is not None and current["status"] == db.STATUS_CANCELLED:
                # 取消落在「worktree 已建」与「路径落库」之间：task 里没有
                # worktree_path，必须带上刚建的路径清理，否则 git worktree
                # 注册项与目录都会残留。
                self._handle_cancelled(task_id, attempt_no, worktree_path=worktree_path)
                return

        if self._aborted(task_id, attempt_no):
            return

        current = self.repo.get_task(task_id)
        timeout_seconds = current["timeout_seconds"] or self.timeout_seconds
        result = self.executor.run(current, worktree_path, attempt_dir, timeout_seconds)
        self.repo.update_attempt(
            task_id,
            attempt_no,
            template_version=versions.TEMPLATE_VERSION,
            exec_sandbox=self.exec_sandbox,
            exec_exit_code=result.exit_code,
            exec_session_id=result.session_id,
            exec_jsonl_path=result.jsonl_path,
            report_path=result.report_path,
        )

        if self._aborted(task_id, attempt_no):
            return
        if result.timed_out:
            self._fail(task_id, attempt_no, "timeout", "execution timed out", phase="timeout")
            return
        if result.exit_code != 0:
            self._fail(task_id, attempt_no, "exec_failed", f"exec_exit_code={result.exit_code}")
            return

        report, error = load_report(result.report_path)
        if error is not None:
            self._fail(task_id, attempt_no, error, result.stderr_path)
            return
        if not report["evidence"]:
            self._fail(task_id, attempt_no, "empty_evidence", "report.evidence 为空")
            return

        summary = str(report.get("summary") or "")[:500]
        self.repo.update_attempt(task_id, attempt_no, report_summary=summary, phase="completed")
        if not self.repo.transition(task_id, [db.STATUS_RUNNING], db.STATUS_REVIEW):
            self._handle_cancelled(task_id, attempt_no)
            return

        if self._aborted(task_id, attempt_no):
            return

        current = self.repo.get_task(task_id)
        diff_path = os.path.join(attempt_dir, "diff.patch")
        diff_base = (current or {}).get("base_commit") or self.base_ref
        review_mode = staticgate.MODE_MODEL
        try:
            worktree.make_diff(worktree_path, diff_base, diff_path)
            gated = self._static_gate(current, result.report_path, diff_path)
            if gated is not None:
                review_mode, review_result = staticgate.MODE_STATIC, gated
            else:
                review_result = self.reviewer.review(
                    current,
                    worktree_path,
                    attempt_dir,
                    diff_path,
                    result.report_path,
                    timeout_seconds,
                )
        except Exception as exc:  # noqa: BLE001 - Popen OSError / SQLite 锁 / 文件权限一律收敛成 reject
            self._apply_rejection(
                task_id,
                attempt_no,
                f"review_error: {type(exc).__name__}: {exc}",
                mode=review_mode,
            )
            return

        if self._aborted(task_id, attempt_no):
            return

        if review_result.verdict == "pass":
            # 通过即提交到任务分支：依赖它的卡要能从这个提交起算，人工合并也只需
            # 沿依赖顺序 fast-forward。提交失败按 failed 处理，不留半提交状态。
            try:
                commit_sha = worktree.commit_worktree(
                    worktree_path, f"bitlink: {current['title']} ({task_id})"
                )
            except worktree.WorktreeError as exc:
                self._fail(task_id, attempt_no, exc.reason, str(exc))
                return

            # verdict、attempt 终态与任务状态迁移同一事务提交：进程在中间被杀
            # 不会留下「attempt passed 但 task 回 ready 再跑一遍」的错位。
            with self.repo.transaction():
                self.repo.update_attempt(
                    task_id,
                    attempt_no,
                    phase="passed",
                    review_verdict=review_result.verdict,
                    review_score=review_result.score,
                    review_mode=review_mode,
                    review_sandbox=self.review_sandbox,
                    review_reason=review_result.reason,
                    review_session_id=review_result.session_id,
                    review_jsonl_path=review_result.jsonl_path,
                    ended_at=db.now_iso(),
                )
                changed = self.repo.transition(
                    task_id,
                    [db.STATUS_REVIEW],
                    db.STATUS_DONE,
                    block_reason=None,
                    commit_sha=commit_sha,
                )
            if changed:
                self.repo.record_event(
                    task_id, "worker", "done", {"attempt_no": attempt_no, "commit": commit_sha}
                )
                self._prune_worktrees("done")
            else:
                self.repo.record_event(
                    task_id, "worker", "done_transition_missed", {"attempt_no": attempt_no}
                )
            return

        self._apply_rejection(
            task_id,
            attempt_no,
            review_result.reason,
            review_result.category,
            review_result.score,
            mode=review_mode,
        )

    # --- helpers --------------------------------------------------------

    def _aborted(self, task_id, attempt_no):
        """在每个阶段推进前检查人工取消与优雅退出；命中时收敛并返回 True。"""
        current = self.repo.get_task(task_id)
        if current is None or current["status"] == db.STATUS_CANCELLED:
            self._handle_cancelled(task_id, attempt_no)
            return True
        if self._stop:
            self._abort_attempt(task_id, attempt_no, "worker_stopped")
            return True
        return False

    def _fail(self, task_id, attempt_no, reason, detail, phase="failed"):
        """运行失败收敛；running 与 review 两个起点都能落到 failed。

        条件更新落空说明状态已被人工或恢复流程改掉，此时记事件，
        不静默丢弃。
        """
        self.repo.update_attempt(
            task_id, attempt_no, phase=phase, reason=reason, ended_at=db.now_iso()
        )
        changed = self.repo.transition(
            task_id,
            [db.STATUS_RUNNING, db.STATUS_REVIEW],
            db.STATUS_FAILED,
            block_reason=reason,
        )
        if not changed:
            current = self.repo.get_task(task_id)
            self.repo.record_event(
                task_id,
                "worker",
                "failed_transition_missed",
                {
                    "reason": reason,
                    "detail": detail,
                    "status": current["status"] if current else None,
                },
            )
            return
        self.repo.record_event(
            task_id, "worker", "failed", {"reason": reason, "detail": detail}
        )

    def _static_gate(self, task, report_path, diff_path):
        """小 diff 时用静态闸门替代 reviewer；不满足条件返回 None。"""
        threshold = (self.config.get("review") or {}).get("small_diff_lines", 0)
        try:
            threshold = int(threshold or 0)
        except (TypeError, ValueError):
            return None
        if threshold <= 0:
            return None
        payload, error = load_report(report_path, persist=False)
        if error is not None:
            # 报告本身不合约：交给 reviewer 判，别让闸门替它下结论
            return None
        try:
            with open(diff_path, "r", encoding="utf-8", errors="replace") as handle:
                patch_text = handle.read()
        except OSError:
            return None
        lines, _ = staticgate.parse_patch(patch_text)
        if not staticgate.should_gate(lines, threshold):
            return None
        verdict = staticgate.evaluate(payload, patch_text)
        detail = verdict["reason"] + f"（阈值 {threshold} 行，实际 {verdict['lines']} 行）"
        return ReviewResult(
            verdict=verdict["verdict"],
            reason=detail,
            findings=verdict["findings"],
            category=verdict["category"],
            score=SCORE_UNKNOWN,
        )

    def _apply_rejection(
        self,
        task_id,
        attempt_no,
        reason,
        category="unknown",
        score=-1,
        mode=staticgate.MODE_MODEL,
    ):
        """review 打回（含 review 异常兜底）：按尝试预算回 ready 或 blocked。

        attempt 终态与任务状态迁移同一事务提交，避免进程在中间被杀后留下
        「attempt 已 rejected 但 task 回 ready 再跑一遍」的错位。
        """
        if category not in VALID_CATEGORIES:
            category = "unknown"
        cancelled = False
        with self.repo.transaction():
            self.repo.update_attempt(
                task_id,
                attempt_no,
                phase="rejected",
                review_verdict="reject",
                review_reason=reason,
                review_category=category,
                review_score=score,
                review_mode=mode,
                review_sandbox=self.review_sandbox if mode == staticgate.MODE_MODEL else "",
                ended_at=db.now_iso(),
            )
            current = self.repo.get_task(task_id)
            if current is None or current["status"] == db.STATUS_CANCELLED:
                cancelled = True
            elif current["attempt_count"] < current["max_attempts"]:
                if self.repo.transition(
                    task_id, [db.STATUS_REVIEW], db.STATUS_READY, block_reason=None
                ):
                    self.repo.record_event(
                        task_id,
                        "worker",
                        "rejected",
                        {
                            "attempt_no": attempt_no,
                            "reason": reason,
                            "category": category,
                            "score": score,
                            "review_mode": mode,
                        },
                    )
                    return
            else:
                block_reason = f"review_rejected: {reason}"
                if self.repo.transition(
                    task_id, [db.STATUS_REVIEW], db.STATUS_BLOCKED, block_reason=block_reason
                ):
                    self.repo.record_event(
                        task_id, "worker", "blocked", {"reason": block_reason}
                    )
                    return
            if not cancelled:
                self.repo.record_event(
                    task_id, "worker", "reject_transition_missed", {"reason": reason}
                )
        if cancelled:
            self._handle_cancelled(task_id, attempt_no)

    def _abort_attempt(self, task_id, attempt_no, reason):
        """中断一次尝试（worker 停止）：attempt 标 interrupted，任务按预算回 ready/blocked。"""
        self.repo.update_attempt(
            task_id, attempt_no, phase="interrupted", reason=reason, ended_at=db.now_iso()
        )
        current = self.repo.get_task(task_id)
        if current is None or current["status"] == db.STATUS_CANCELLED:
            self._handle_cancelled(task_id, attempt_no)
            return
        if current["attempt_count"] < current["max_attempts"]:
            new_status, block_reason = db.STATUS_READY, None
        else:
            new_status, block_reason = db.STATUS_BLOCKED, "interrupted_exhausted"
        changed = self.repo.transition(
            task_id,
            [db.STATUS_RUNNING, db.STATUS_REVIEW],
            new_status,
            block_reason=block_reason,
        )
        self.repo.record_event(
            task_id,
            "worker",
            "interrupted",
            {"reason": reason, "status": new_status if changed else None},
        )

    def _handle_cancelled(self, task_id, attempt_no, worktree_path=None):
        """人工取消收敛：attempt 标 interrupted，删除 worktree，保留分支。

        `worktree_path` 用于「已建目录但尚未落库」的窄窗口：此时 task 行里
        还是空值，不能只按数据库字段删。
        """
        self.repo.update_attempt(
            task_id, attempt_no, phase="interrupted", reason="cancelled", ended_at=db.now_iso()
        )
        task = self.repo.get_task(task_id)
        removed = False
        path = worktree_path or (task["worktree_path"] if task else None)
        if path:
            try:
                removed = worktree.remove_worktree(self.project_root, path)
            except OSError:
                removed = False
        self.repo.record_event(
            task_id,
            "worker",
            "interrupted",
            {"reason": "cancelled", "worktree_removed": removed},
        )
