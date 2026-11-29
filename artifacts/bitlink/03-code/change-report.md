# 变更报告

## 变更摘要

新增一个零第三方依赖的 Python 3 包 `bitlink`：CLI（init/add/list/show/cancel/retry/approve/reject/daemon/dashboard）、SQLite 状态机、git worktree 隔离、codex 执行器、独立只读 review、daemon 调度循环与本机只读看板。运行数据（数据库、worktree、日志、锁、config.json）全部写在项目目录之外，默认 `%LOCALAPPDATA%\BitLink\<sha1(项目绝对路径)[:12]>`。

验收标准落点：AC1 建卡与列表、AC2 依赖门控、AC3 worktree 隔离且主工作区干净、AC4 结构化报告与空 evidence 判失败、AC5 review 独立只读且会话不同、AC6 打回三次熔断、AC7 崩溃恢复与单实例锁、AC8 看板列表/详情/刷新/转义、AC9 超时、AC10 人工命令与 daemon 不覆盖。

## 修改文件

全部为新增文件，未修改 `artifacts/bitlink/01-requirement/`、`02-design/` 与 `workflow-state.json`。

| 路径 | 目的 | 对应任务 |
| --- | --- | --- |
| `bitlink/__init__.py` | 版本号 | T1 |
| `bitlink/__main__.py` | `python3 -m bitlink` 入口，转发 `cli.main` 并落退出码 | T1 |
| `bitlink/config.py` | git 仓库校验、数据目录哈希推导、config.json 与默认值深合并 | T1 |
| `bitlink/db.py` | 连接（WAL/外键/busy_timeout）、幂等迁移、`Repository.transition`/`claim_ready`/`recover_running` 等 | T2 |
| `bitlink/cards.py` | 卡字段校验、同批次与库内依赖校验、自引用与环检测、整批拒绝 | T3 |
| `bitlink/cli.py` | 10 个子命令与统一退出码 0/2/3/4，人工命令写 events（actor=human） | T4 |
| `bitlink/procs.py` | 子进程执行、超时 taskkill→terminate→kill、JSONL 会话 id 解析（执行器与 review 共用） | T5 |
| `bitlink/executors/base.py` | `ExecResult` 与 `Executor` 协议 | T5 |
| `bitlink/executors/codex.py` | `codex exec -C ... -s workspace-write --json -o ... --output-schema ...`，提示词注入任务卡与 AGENTS.md 绝对路径 | T5 |
| `bitlink/executors/__init__.py` | 执行器子包 | T5 |
| `bitlink/schemas/report.schema.json` | 报告结构（status/summary/evidence/files_changed/blockers，evidence 允许空数组） | T5 |
| `bitlink/schemas/review.schema.json` | review 结构（verdict/reason/findings） | T5 |
| `bitlink/worktree.py` | `ensure_worktree`/`remove_worktree`/`make_diff`，分支 `bitlink/<id>` | T6 |
| `bitlink/review.py` | `-s read-only` 独立 review 进程、verdict 解析、异常即 reject | T7 |
| `bitlink/daemon.py` | 文件锁、崩溃恢复、依赖门控派发、超时与阶段推进、Ctrl+C 收敛 | T8 |
| `bitlink/dashboard.py` | `ThreadingHTTPServer` 只读看板，4 个 GET 接口、5 秒刷新、html.escape | T9 |
| `bitlink.cmd` | Windows 包装，设置 PYTHONPATH 后调用 `python3 -m bitlink` | T1 |
| `tests/__init__.py`、`tests/unit/__init__.py`、`tests/integration/__init__.py`、`tests/helpers/__init__.py` | 测试包结构 | T10 |
| `tests/helpers/temp_repo.py` | 临时 git 仓库（init + 初始提交） | T10 |
| `tests/helpers/fake_executor.py` | 不调用 codex 的假执行器（可配置报告、睡眠、退出码、回调） | T10 |
| `tests/helpers/fake_reviewer.py` | 按预设 verdict 返回的假 reviewer | T10 |
| `tests/unit/test_repository.py` | 迁移版本、批量建卡、非法迁移、并发 transition、依赖门控、attempt 计数、恢复 | T2 |
| `tests/unit/test_cards.py` | 合法单卡、批量互引、未知依赖、自引用、成环、缺 acceptance、类型、BOM | T3 |
| `tests/unit/test_codex_executor.py` | 参数拼装、stdout 落 events.jsonl、会话解析、超时、非零退出、两份 schema 字段 | T5 |
| `tests/unit/test_review.py` | read-only 沙箱、review/exec 会话不同、reject、非法 JSON、缺输出、非法 verdict | T7 |
| `tests/integration/test_cli.py` | 真实子进程跑 CLI，覆盖 AC1 与 AC10 命令面、退出码 2/3/4 | T4 |
| `tests/integration/test_worktree.py` | worktree 建/复用/删除、主仓库 status 干净、diff 生成 | T6 |
| `tests/integration/test_daemon.py` | AC2/AC4/AC6/AC7/AC9/AC10 与 worktree 绑定、双会话落库 | T8 |
| `tests/integration/test_dashboard.py` | 4 个接口、5 秒刷新、405、404、转义、无外链 | T9 |
| `artifacts/bitlink/03-code/api-docs.md` | 看板 HTTP 接口文档 | T11 |

## 验证结果

### passed

| 命令 | 结果 |
| --- | --- |
| `python3 -m unittest discover -s tests -v` | `Ran 77 tests in 65.3s` → `OK`；输出中可见 `test_ac1_` 到 `test_ac10_` 命名的方法（AC5/AC7/AC8/AC10 各有多条） |
| `python3 -m bitlink --help` | 退出码 0，列出 init/add/list/show/cancel/retry/approve/reject/daemon/dashboard 共 10 个子命令 |
| `.\bitlink.cmd --help` | 退出码 0，同上 |
| `python3 -c "from bitlink.config import load_config; print(load_config())"` | 打印合并配置：concurrency=2、poll_interval_seconds=2、timeout_seconds=1800、max_attempts=3、exec/review.model=None、dashboard.port=8787，以及 project_root 与 data_dir |
| 手工冒烟（临时 git 仓库，非自动化）：`bitlink init` → `bitlink add --file cards.json --json` → `bitlink dashboard --port 8791` → `GET /api/tasks` / `GET /` / `POST /` | init 返回项目路径、数据目录与 base_ref；add 返回任务 id；`/api/tasks` 返回含该任务的 JSON；`/` 含任务标题且含 `content="5"`；`POST /` 返回 405 |
| 手工冒烟（临时 git 仓库，非自动化）：`bitlink daemon` 启动后立刻再启动一个 `bitlink daemon` | 第一个实例保持运行；第二个实例退出码 3，stderr 为「已有 daemon 实例持有锁：…\daemon.lock」；`daemon.lock` 文件存在 |
| `git --version` / `python3 --version` / `sqlite3.sqlite_version` / `codex --version` | git 2.56.1.windows.1、Python 3.14.0、SQLite 3.50.4、codex-cli 0.163.0-alpha.11.2 |

### failed

无。

### not-run

- 真实 `codex exec` 端到端（会产生账号费用，按要求记为 not-run）。因此 `--output-schema` 在 Windows 带空格路径下的行为、codex 退出码语义、模型是否按 schema 写报告，只有假执行器与 CLI 帮助层面的证据。
- 真实超时：`taskkill /F /T /PID` 对 codex 派生进程树的终止效果未实测；自动化只覆盖到假执行器返回 `timed_out=True` 与 `procs.terminate_process` 的调用路径。

### 用户手工验证步骤（真实 codex，需登录且产生费用）

```powershell
cd <一个有多提交的 git 仓库>
python3 -m bitlink init
# cards.json 写入一张只检查工作区状态的卡：
# [{"title":"冒烟","description":"只运行 git status 并给出输出","acceptance":"报告里含 git status 的输出"}]
python3 -m bitlink add --file cards.json
python3 -m bitlink daemon          # 终端 A，保持运行
python3 -m bitlink dashboard       # 终端 B，打开 http://127.0.0.1:8787/
python3 -m bitlink show <id>       # 终端 C，看 attempts 与日志路径
```

预期观察：`%LOCALAPPDATA%\BitLink\<hash>\attempts\<id>\1\` 下出现 `events.jsonl`、`stderr.log`、`report.json`、`diff.patch`、`review.jsonl`、`review.json`；`git status --porcelain` 在主仓库为空；看板 attempts 从 0 变 1 且 5 秒内反映状态；`exec_session_id` 与 `review_session_id` 不相等；不通过时 `block_reason` 可从 `bitlink show` 看到。

## 计划偏差

1. 新增 `bitlink/procs.py`（计划未列）：执行器与 review 都需要「超时终止 + JSONL 会话 id 解析」，抽公共模块避免两份复制。
2. 任务卡接受可选 `id`（计划只写 `uuid4().hex`）：计划要求「批量互引」校验，但自动生成的 id 无法在输入里互相引用。未提供 id 时仍生成 uuid4；提供时校验同批次不重复、库内不存在。
3. `make_diff` 用 `git add -A` + `git diff --cached <base_ref>`，而非计划中的 `git diff <base_ref>...HEAD`：codex 通常不在 worktree 里提交，后者会得到空补丁，review 无证据可看。改后同时覆盖已提交与未提交改动。
4. 看板保留一个读写连接以维持 WAL 的 `-shm` 文件，每个请求再用 `mode=ro` 打开：Windows 上 WAL 库在没有任何连接时，单独的只读连接可能打不开。只读语义不变，所有查询走只读连接。
5. 读卡片文件与 `config.json` 用 `utf-8-sig`：冒烟时 PowerShell `Set-Content -Encoding utf8` 写入的 BOM 让 JSON 解析失败，容错后 Windows 用户手工建卡不会被 BOM 卡住。
6. daemon 每轮用 `ThreadPoolExecutor` 并发执行本轮认领的任务，并等本轮结束再进入下一轮：并发上限语义与计划一致，同时让「一轮」的状态可断言，避免测试里出现竞态。
7. `daemon` 子命令只加了 `--concurrency` 覆盖，未实现计划外的迭代次数开关；自动化测试直接构造 `Daemon(max_iterations=N)`。
8. 人工 `reject` 允许从 `ready/blocked/failed` 回到 `ready`，理由写入 `events`（actor=human, type=reject），不写 `block_reason`：ready 状态不应携带阻塞原因，否则看板与调度语义混乱。

## API 接口文档

已生成：`03-code/api-docs.md`（4 个 GET 接口：`/`、`/tasks/<id>`、`/api/tasks`、`/api/tasks/<id>`，含字段、示例、错误与兼容性说明）。

## 剩余风险

- 真实 codex 行为未验证（not-run）：报告缺失、schema 不合法、evidence 为空都会判 `failed` 并由人工 `retry`，不会污染 review 或静默成功，但首次真实运行可能需要调整提示词措辞。
- `taskkill /F /T /PID` 对 codex 进程树的效果只做了软路径验证；若树未杀净，下一轮 worktree 可能被占用，当前实现会因 `git worktree` 冲突把任务判 `failed` 并保留日志。
- 看板只读依赖同进程的 keepalive 连接；当数据目录权限变化或 daemon/看板由不同用户启动时，只读连接可能失败并返回 500。
- 单实例锁是文件锁，只在同一台机器、同一用户语义下可靠；共享数据目录的多用户场景不在保证范围。
- 状态机只允许 `cancelled` 由人工触发，超时与空 evidence 直接 `failed` 且不自动重试（与 AC4/AC9 措辞一致）；如果用户期望自动重试执行失败，需要改调度策略。
- worktree 与分支在 `done/blocked/failed` 时保留，磁盘占用随尝试次数增长，首版没有自动清理策略。
- 执行阶段是 `workspace-write` 沙箱，模型仍可修改 worktree 内文件；提示词禁止 push/合并 main 只是约束，不是技术阻断（review 只读沙箱只保护 review 阶段）。

## 第二轮修复（REVIEW 打回后，2026-11-25）

对应 `03-code/review-report.md` 的 2 条 P1 与 6 条 P2。全部按红—绿推进：先补失败用例，再改实现。

### P1-1 review 阶段失败收敛

- `bitlink/daemon.py`：`_fail` 的期望状态集改为 `[running, review]`，transition 返回 False 时写 `failed_transition_missed` 事件（含当前状态），不再静默丢弃；review 的 `make_diff` + `reviewer.review` + 回写 attempt 包进 try/except，`OSError`、SQLite 锁超时、`PermissionError` 统一走 `_apply_rejection`，attempt 记 `phase=rejected`、`review_verdict=reject`、`review_reason=review_error: ...`，再按尝试预算回 ready 或 blocked。打回逻辑抽成 `_apply_rejection`，正常 reject 与异常 reject 共用。
- `bitlink/db.py`：`recover_running` 查询条件改为 `status IN ('running','review')`，最新的未结束 attempt 标 `interrupted`（reason `daemon_restarted`），`attempt_count < max_attempts` 回 ready，否则 blocked + `interrupted_exhausted`；`recovered` 事件带 `from` 字段。
- `bitlink/cli.py`：`RETRYABLE` 与 `REJECTABLE` 加入 `review`，人工出口不再只有 `approve`。
- 测试：`test_recover_review_task_requeues_within_budget`、`test_recover_review_task_blocks_when_budget_exhausted`、`test_restart_recovers_task_stuck_in_review`、`test_review_start_failure_converges_to_reject`、`test_fail_converges_from_review_status`、`test_fail_records_event_when_transition_misses`、`test_reject_review_task_returns_ready`、`test_retry_review_task_returns_ready`。

### P1-2 Ctrl+C 与人工 cancel 终止子进程

- `bitlink/procs.py`：新增 `ProcessRegistry`（按任务 id 登记 Popen，支持 `terminate(key)` 与 `terminate_all()`）；`run_process` 增加 `registry`/`registry_key` 参数，Popen 后登记、`finally` 注销。
- `bitlink/executors/codex.py`、`bitlink/review.py`：构造器接收 `registry`，调用 `run_process` 时以 task id 登记，执行与 review 进程都能被终止。
- `bitlink/daemon.py`：Daemon 自建 registry 并注入默认执行器与 reviewer；`stop()` 置标志并 `registry.terminate_all()`；`tick` 捕获 KeyboardInterrupt 时先 `stop()` 再等 futures，避免 `ThreadPoolExecutor.__exit__` 的 `wait=True` 卡满一个超时周期；新增 `_monitor_cancellations` 监督线程（0.5 秒轮询数据库，发现任务 `cancelled` 就终止对应进程），CLI 与 daemon 无需直接通信；`_aborted` 在每次阶段推进前检查取消与停止，中断的 attempt 标 `interrupted`，任务按预算回 ready 或 blocked（`_abort_attempt`）。
- `bitlink/worktree.py`：`ensure_worktree` 复用已有目录前先跑 `git -C <path> status --porcelain`，失败抛 `WorktreeError(reason='worktree_in_use')`；daemon 直接用它作 `block_reason`，避免两个 codex 同改一个目录。
- 测试：`test_cancel_terminates_running_subprocess_and_skips_review`（真实子进程睡 30 秒，取消后 daemon 15 秒内返回且 attempt 为 interrupted）、`test_stop_terminates_registered_subprocess`、`test_worktree_in_use_marks_task_failed`、`test_existing_directory_that_is_not_a_worktree_is_reported_in_use`。

### P2

| 条目 | 改动 | 测试 |
| --- | --- | --- |
| P2-1 取消清理 worktree | `daemon._handle_cancelled` 标记 interrupted 后调 `worktree.remove_worktree`，分支保留，`interrupted` 事件带 `worktree_removed` | `test_cancelled_task_removes_worktree_and_keeps_branch` |
| P2-2 看板连接只读 | `dashboard._open_readonly` 去掉读写回退，只读打开失败由 `do_GET` 的 `sqlite3.Error` 分支返回 500；keepalive 连接保留并写明原因 | `test_readonly_open_failure_returns_500_without_write_fallback` |
| P2-3 id 校验 | `cards.py` 用 `[A-Za-z0-9_-]{1,64}` 全匹配，`..`、`/`、`\`、超长一律整批拒绝 | `test_id_with_path_separators_or_traversal_is_rejected`、`test_add_card_with_path_like_id_returns_2_and_writes_nothing` |
| P2-4 405 与文档一致 | `/api/*` 的 405 返回 JSON `{"error": "method not allowed", "allow": "GET"}`，页面路径仍纯文本；`api-docs.md` 同步 | `test_api_method_not_allowed_returns_json` |
| P2-5 approve 备注 | `approve` 增加可选 `--note`，写进 `approve` 事件 payload | `test_approve_with_note_records_note_in_event_payload` |
| P2-6 三条缺失用例 | 报告文件缺失、依赖 id 不存在、review 可执行文件不存在 | `test_ac4_missing_report_file_fails`、`test_dependency_on_missing_task_marks_blocked`、`test_review_start_failure_converges_to_reject` |

### 实际命令与输出

```text
> python3 -m unittest discover -s tests -v
Ran 98 tests in 93.357s
OK
（退出码 0；上一轮 77 条，本轮新增 21 条）

> python3 -m bitlink --help
EXIT=0（10 个子命令齐备）

> python3 -m bitlink approve --help
EXIT=0，options 中出现 `--note NOTE  人工放行备注，写进事件`
```

### 仍未验证

- 真实 `codex exec` 端到端仍未运行（费用与凭据原因，not-run），包括 `review` 启动失败在真实 codex 路径下的表现。
- Windows `taskkill /F /T /PID` 能否杀净 codex 派生的整棵进程树：自动化只验证到「结束 Python 子进程后 daemon 快速返回」，没有验证真实 codex 进程树。
- 真实 Ctrl+C 的信号送达未实测：Windows 上主线程阻塞在 `future.result()` 时 `_thread.interrupt_main()` 不会立即送达（写过一个模拟用例，实测跑满 30 秒，已删除）。自动化用 `Daemon.stop()` 覆盖同一条「置停止标志 + terminate_all」路径；第二次 Ctrl+C 落在线程池收尾阶段的行为同样未实测。
- 看板 keepalive 连接在「只读打开失败」场景下的实际表现由 mock 覆盖，未用不同用户/权限变化实测。

## 第三轮修复（REVIEW 第二轮打回后，2026-11-25）

对应 `03-code/review-report.md` 的 2 条 P1 与 6 条 P2。全部按红—绿推进：先补失败用例，再改实现。

### P1-R1 worktree 占用检测识别存活进程

- 新增 `bitlink/running.py`：运行标记写在 `<data-dir>/running/<task_id>.json`（pid、task_id、started_at），不写进 worktree；`pid_is_alive` 在 Windows 用 `tasklist /FI "PID eq <pid>" /NH`（不可用时退回 ctypes `OpenProcess`），POSIX 用 `os.kill(pid, 0)`。`clear_marker(pid=...)` 只删属于指定进程的标记，避免后写入者被前一个进程误删。
- 标记里的 pid 是**真正的写进程**：daemon 派发时先写自己的 pid 占位；`procs.run_process` 新增 `marker_dir`/`marker_task_id`，Popen 后用子进程 pid 覆盖标记，退出时只清自己那条。daemon 被强杀而 codex 存活时，留下的就是 codex 的 pid，复用前能判出来。`CodexExecutor`/`CodexReviewer` 接收 `data_dir` 并向下传递。
- `bitlink/worktree.py`：`ensure_worktree` 增加 `data_dir` 参数（缺省取 worktrees 目录的父目录）；复用前先查标记，pid 存活抛 `WorktreeError(reason="worktree_in_use")`，pid 已死或标记损坏则清理后复用；原有「目录存在但不是 worktree」判定保留。
- `bitlink/daemon.py`：`_run_attempt` 在 `ensure_worktree` 成功后写标记，`finally` 删除；尝试主体抽到 `_execute_attempt`，成功/失败/取消/中断都走同一清理路径。
- 测试：`test_reuse_is_rejected_while_running_marker_pid_is_alive`（真实存活子进程）、`test_reuse_after_marker_writer_exits_clears_marker`、`test_stale_marker_is_cleared_before_reuse`、`test_live_running_marker_marks_task_worktree_in_use`、`test_running_marker_exists_during_attempt_and_is_removed_after`、`test_run_process_records_child_pid_in_marker`（断言标记 pid 是子进程而非 daemon，且退出后清理）。

### P1-R2 看板只读连接（含 P2-B）

- `bitlink/db.py`：`connect(readonly=True)` 改为 `file:<path>?mode=ro`（`uri=True`）并执行 `PRAGMA query_only=ON`。
- `bitlink/dashboard.py`：删除 `DashboardServer` 的读写 keepalive 连接；看板进程不再持有任何读写连接。`mode=ro` 打开失败由 `do_GET` 的 `sqlite3.Error` 分支返回 500 文本，不回退。
- 测试：`test_readonly_connection_is_query_only`（`PRAGMA query_only` 为 1）、`test_dashboard_open_readonly_rejects_insert`（真实 `INSERT`/`UPDATE` 断言 `sqlite3.OperationalError`，并确认未落库）、`test_list_api_survives_daemon_closing_database`（daemon 关闭数据库后列表与页面仍 200）；保留 `test_readonly_open_failure_returns_500_without_write_fallback` 作为附加用例。

### P2

| 条目 | 改动 | 测试 |
| --- | --- | --- |
| P2-A 405 文档 | `api-docs.md` 的 `/api/tasks` 405 改为 JSON；删除 keepalive 描述，改为不持有读写连接 + `mode=ro`/`query_only` + 打开失败 500；错误格式与测试对应关系同步 | 无新增（文档） |
| P2-B 只读测试 | 与 P1-R2 合并，直接断言写操作失败，原 500 用例保留为附加 | 同上 |
| P2-C 中断事务 | `Repository._transaction` 改为公开 `transaction()`，捕获 `BaseException` 回滚后原样抛出 | `test_transaction_rolls_back_on_keyboard_interrupt` |
| P2-D 终态错位 | pass 的 review 字段/`phase=passed`/任务迁移收进同一事务；`_apply_rejection` 的 rejected 终态与 ready/blocked 迁移收进同一事务 | `test_interrupt_between_pass_write_and_done_transition_leaves_no_mismatch`、`test_interrupt_between_reject_write_and_ready_transition_leaves_no_mismatch` |
| P2-E submit 窗口 | `tick` 增量提交 future，submit 与等待同处一个 `except KeyboardInterrupt`，收尾抽到 `_drain_futures` | `test_interrupt_during_submit_still_stops_and_terminates_children` |
| P2-F 取消窄窗口 | transition 落空且已 cancelled 时，用刚建的路径调 `_handle_cancelled(worktree_path=...)`，立即删目录、保留分支 | `test_cancel_between_worktree_creation_and_transition_removes_worktree` |

### 实际命令与输出

```text
> python3 -m unittest discover -s tests -v
Ran 111 tests in 114.896s
OK
（退出码 0；上一轮 98 条，本轮新增 13 条）

> python3 -m bitlink --help
EXIT=0（10 个子命令齐备）

> python3 validate_artifacts.py ... --path 03-code/change-report.md
见下方自检结果
```

### 仍未验证

- 真实 `codex exec` 端到端仍未运行（费用原因，not-run）。存活标记判活针对「daemon 被强杀后残留 codex」的路径：自动化用真实 Python 子进程写入 pid 验证判活与清理，真实 codex 进程树下的 pid 行为未实测。
- 真实 Ctrl+C 信号送达未实测；P2-E 用假线程池在 submit 阶段注入 `KeyboardInterrupt`，验证的是兜底代码路径。
- Windows `taskkill /F /T /PID` 能否杀净真实 codex 进程树仍未验证。
- `mode=ro` 在「daemon 正常关闭数据库」后可用已由自动化验证（SQLite 3.50.4）；不同用户/权限导致只读打开失败时，只有 mock 覆盖 500 路径。



## 交付后补充（2026-11-26）：真实端到端验证与集成修正

DevFlow 流程完成后，在临时 git 仓库里用真实 `codex exec` 跑了完整链路。三次运行暴露了假执行器覆盖不到的环境问题，均已修正。

### 运行结果

- 最终一次：任务 `running → review → done`，`review_verdict=pass`；`diff.patch` 127 字节（非空）；执行会话 `01a213cb-d889-7491-856c-1b2d70e3ff7a` 与 review 会话 `01a213cc-0b27-7b10-adb1-4b8fe6750a07` 不同；主工作区除测试用的 `cards.json` 外保持干净，分支 `bitlink/<id>` 留在仓库里。

### 发现与修正

1. **沙箱禁读 `.git`**：codex 在 worktree 里执行 `git status` 得到 `fatal: gitfile does not point to a valid repository`，随后进入长达 7 分钟的自证循环，任务一直停在 running。
   - 修正：执行提示明确「不要执行任何 git 命令，版本控制由 BitLink 负责」，不再要求 agent 读工作区外的 `AGENTS.md`，改为把内容内联（上限 8000 字符）。
2. **`--output-schema` 不生效**：当前模型（`qoder-cn/dfmodel`）把最终消息写成散文，`-o report.json` 拿到的是说明文字，daemon 判 `report_invalid`。
   - 修正：新增 `bitlink/jsonout.py` 从散文或 markdown 围栏里提取 JSON；提示要求同时在**工作区内**写 `.bitlink-report.json` 作为兜底，执行器读走后删除，避免污染 diff；报告支持 `changes`/`verification` 别名并规范化后写回磁盘。
3. **沙箱 ACL 把 agent 产物封在另一个用户下**：Windows 上 `git add -A` 报 `Permission denied`，diff 恒为空，人工也无法合并。
   - 实测对比：`features.windows_sandbox_service=false`、`stdin=DEVNULL`、`CREATE_NEW_PROCESS_GROUP` 三种组合都会复现；只有 `--dangerously-bypass-approvals-and-sandbox` 产出的文件可读。
   - 修正：新增配置 `exec.windows_sandbox`（默认 `bypass`）与 `review.windows_sandbox`（默认 `service`）。exec 用 bypass 换取可读产物，daemon 启动时打印警告；review 不改文件，保留沙箱让 `-s read-only` 真正生效。

### 安全取舍（需要知会）

exec 默认 `bypass` 意味着执行 agent 拥有当前用户的完整权限，隔离边界只有 git worktree，不再有 OS 级沙箱。这是在本机让工具可用的唯一可行路径：保留沙箱时 daemon 读不到 agent 写出的文件，diff、review 与人工合并全部失效。要恢复沙箱可把 `config.json` 的 `exec.windows_sandbox` 设为 `service`，代价是上面第 3 条会重现。

### 验证

```text
python3 -m unittest discover -s tests -v
Ran 130 tests in 127.277s
OK
```

新增用例覆盖：散文/围栏 JSON 提取、别名规范化、工作区兜底报告、提示内联 AGENTS.md、Windows bypass 参数、review 不使用 bypass。

### 仍未验证

- 真实 Ctrl+C 信号送达与 `taskkill /F /T` 杀树。
- 大改动时 diff 内联会被截断到 60000 字符，截断后的 review 质量未验证。
- 换用支持结构化输出的模型时 `--output-schema` 是否恢复生效未验证。

### 复审修正（同日）

独立复审对上述改动提出 3 条 P1，已修：

1. **兜底报告被误删**：`-o` 输出合法 JSON 但不是报告（回显任务卡、`{"ok":true}`）时，原逻辑会删掉正确的 `.bitlink-report.json`。现改为按报告契约判定，契约抽到 `bitlink/report.py` 供 daemon 与执行器共用。
2. **兜底报告跨尝试残留**：daemon 在写入与采纳之间被强杀时，残留文件会被下一次尝试直接当成本次结果。现在 `executor.run` 开头先删工作区内的残留兜底文件。
3. **bypass 默认不设防且泄漏内部路径**：改为 fail-closed——Windows 上必须显式在 `<data-dir>/config.json` 写 `{"exec": {"windows_sandbox": "bypass"}}`，否则 daemon 退出码 3 并给出说明；提示里不再暴露 `attempt_dir` 路径；review 启动前删除已存在的 `review.json`，防止执行 agent 预写伪造 pass。

同时修了 P2：status 只接受 `completed/failed/blocked`；空白 evidence 项按空处理；JSON 提取改为扫描全部对象取第一份符合契约的（避免先回显任务卡时取错）；review 提示要求「看到不可读或截断必须 reject」；补齐对应用例。

验证：

```text
python3 -m unittest discover -s tests -v
Ran 137 tests in 129.508s
OK (skipped=1)
```

真实端到端复跑（临时仓库）：未写 config 时 daemon 退出码 3；写入 bypass 后 `running → review → done`，`diff.patch` 155 字节，执行会话 `01a213d9…` 与 review 会话 `01a213da…` 不同，主工作区干净。

## P0 契约升级与对话层（2026-11-29）

来源：`bitlink 差距与改进路线` 评估里的三条 P0，均为契约级改动；同日另有一次独立复审，其 P1 也一并修完。

### 一、验收标准可测性 lint

- `bitlink/cards.py` 新增 `_MECHANICAL_PATTERN` 与 `lint_acceptance(text)`：命中命令（pytest/npm test/python/node/git/curl）、退出码、HTTP 状态码（含「返回 405」这类可观察输出）、断言、文件扩展名之一即视为可测。
- **只告警不拒绝**：正则判不全，硬拦会把合法卡片挡在门外；告警走 stderr（文本模式）与 `warnings` 键（JSON 模式）。
- 三个入口都接上：`bitlink add`（`cli.py` 的 `cmd_add`）、`bitlink plan`（`planner.normalize_plan`）、`bitlink say` 的任务模式（`_print_say_result` 打印 router 回传的 warnings）。

### 二、review 归因字段 `category`

- `bitlink/review.py`：`VALID_CATEGORIES = ("parse", "execute", "criteria")`，`CATEGORY_UNKNOWN = "unknown"`。语义分别是「卡本身有问题」「实现偏离」「验收标准本身有问题」。
- `_normalize_category(value, verdict)`：非 reject 恒为空串；reject 时缺失或非法一律落 `unknown`——不能因为模型没写就把归因丢掉。
- `bitlink/db.py`：`SCHEMA_VERSION = 3`，attempts 表新增 `review_category`，`migrate()` 里 `if version < 3:` 做 ALTER TABLE，旧库可直接打开。
- `bitlink/daemon.py`：`_apply_rejection(..., category=...)` 校验合法值后与 verdict、attempt 终态、任务状态同事务落库。
- `bitlink/dashboard.py` 与 `bitlink show` 都能看到这个字段。

### 三、证据从字符串改为可复核对象

- `bitlink/schemas/report.schema.json`：`evidence` 每项改为对象，`required` 只有 `output_digest`，`additionalProperties: false`。
- `bitlink/report.py`：`_normalize_evidence_item` 接受 `{command, exit_code, output_digest}` 及别名 `cmd/exit/output/digest`；纯字符串被包装成只有摘要的条目（保序、不丢历史报告）；命令与摘要都空的条目丢弃。
- `has_verifiable_evidence(payload)`：要求**至少一条**同时具备非空命令与退出码。`bitlink show` 打印「可复核 / 不可复核」的直白结论。
- review 提示里显式告知本次报告是否可复核，并要求「可复核证据为『无』时必须 reject」——把「复述」扭成「二次校验」。

### 四、独立复审的 P1 修复

| 问题 | 修法 |
| --- | --- |
| `bitlink say` 用 `worker.run_once()` 会认领队列里最早的一条，可能去执行别人的消息 | 新增 `hub.claim_message(message_id)`，`cli._wait_for_message` 只认领自己那条 |
| 消息卡在 `classifying/executing` 后无回收入口（含 Ctrl+C） | 新增 `hub.reclaim_stale(max_age_seconds=5400)`，`serve` 启动时回收并打印条数；阈值严格大于「执行 1800 + 复审 1800」，避免抢走仍在复审的消息 |
| `load_report` 无条件写回，`bitlink show` 会改写历史证据；写入非原子 | `load_report(path, persist=True)`，show/review 传 `persist=False`；写回走 `.tmp` + `os.replace` |
| `server` handler 只捕 ValueError，非预期异常客户端拿不到响应 | `do_GET`/`do_POST` 包一层，异常统一 500 `{"error": "internal"}` |
| `Worker._loop` 无 try，一次认领失败线程静默退出（`/health` 仍 200） | 包 try/except 记 `last_error` 后继续循环 |
| 人工 reject 不记录归因 | 由 `_apply_rejection` 的 category 参数统一处理 |

### 验证

```text
python3 -m unittest discover -s tests -t .
Ran 249 tests
OK (skipped=1)
```

真实端到端（真实 `codex exec`，非假执行器）：README 卡 `66f9148…` 从 `ready` 走到 `done`，执行会话 `01a222d3…` 与 review 会话 `01a222d4…` 不同；随后追加的两张依赖卡 `readme-faq`、`readme-changelog` 依次以依赖卡提交为基线分支叠加成功（`527c64e` → `6f3de73` → `ae48605`）。这正是 AC0/AC2 的首次真实验证。

### 增量修正：`BITLINK_HOME` 没有搬走项目数据目录

用临时 home 做冒烟时发现：`bitlink say --no-wait` 写进的消息，被 serve 的 worker 判成 `failed`，错误是「没有任何已初始化的项目，先对目标仓库执行 bitlink init」——可是同一轮已经 `init` 过了。

原因：根目录被解析了两次。`bitlink/hub.py` 的 `home_dir()` 认 `BITLINK_HOME`，而项目数据目录来自 `bitlink/config.py` 的 `default_data_dir()`，它只认 `LOCALAPPDATA`。于是 `init` 写进 `%LOCALAPPDATA%\BitLink\<hash>`，中枢却在 `BITLINK_HOME` 下扫项目，两边永远对不上。

修法是把根目录收敛到一处：

- `bitlink/config.py` 新增 `HOME_ENV = "BITLINK_HOME"` 与 `home_dir()`（有覆盖就用覆盖，否则 `<LOCALAPPDATA>/BitLink`），`default_data_dir()` 改为拼在 `home_dir()` 下。
- `bitlink/hub.py` 的 `home_dir()` 改成转发 `config.home_dir()`，`HOME_ENV` 也指向 config，避免两份实现再次漂移。

验证：临时 home + 临时仓库里 `init` 后，`serve` 的 `GET /projects` 直接列出该项目（`data_dir` 在 home 内）；`tests/unit/test_hub.py` 新增 `HomeOverrideTest` 两条（数据目录落在 home 下、按默认路径建出的项目能被 `scan_projects` 找到）。

**对既有用户的影响（迁移说明）**：此前若在环境里设了 `BITLINK_HOME` 并已用旧版本 `init` 过项目，项目数据目录仍留在 `%LOCALAPPDATA%\BitLink\<hash>`；升级后同一仓库的数据目录会变成 `<BITLINK_HOME>/<hash>`，旧任务记录不会被自动搬运。两种收尾方式：

- 想继续用旧数据：把 `%LOCALAPPDATA%\BitLink` 下的对应哈希目录整体移到 `<BITLINK_HOME>` 下（哈希由仓库绝对路径决定，路径不变则哈希不变）。
- 想重新开始：对仓库重新 `bitlink init`，旧目录可删除。

不设 `BITLINK_HOME` 的用户不受影响（默认根目录仍是 `%LOCALAPPDATA%\BitLink`）。

### 增量修正：`--project` 被静默忽略（真实冒烟）

用临时仓库跑真实 `bitlink say ... --project <temp repo>` 时，回答来自 `D:\DevRepository\BitLink`：`project_hint` 只落库，判定器从未读过它。修法与验证见 `03-code/review-report.md` 第七轮，要点：

- `router.process` 用 `project_hint` 约束候选项目与会话；解析不到就 `RouteError`，不退化成「随便挑一个」。
- `cmd_say` 在入队前校验 `--project`，解析不到直接退出码 3 且不入队（环境没准备好，不是「没拿到结果」）。
- `resolve_project` 改用 `os.path.realpath` 比较，兼容 Windows 8.3 短名（`SOLITA~1`）。
- 新增 `hub.project_for_data_dir` 与 `cli._projects_for`：`init --data-dir X` 的库不在根目录下，`scan_projects()` 扫不到，显式数据目录要单独补进候选。

真实链路复跑：`项目` 变为指定仓库、`模式 new`、退出码 0；未初始化目录退出码 3 且不入队。新增 8 条用例，全量 `Ran 264 tests in 137.313s`、`OK (skipped=1)`。

### 增量修正：review 打分（P1-1）

路线里 P1 第一条是「只有二值 pass/reject，画不出趋势」。这一轮把它落成 0-100 粗分，并一路打通到看板：

| 位置 | 改动 |
| --- | --- |
| `bitlink/schemas/review.schema.json` | 加 `score`（integer 0-100）。**没有放进 required**：模型漏写分数不该让整轮 review 直接失败，代价比缺一个分大 |
| `bitlink/review.py` | `SCORE_UNKNOWN = -1`、`_normalize_score(value)`（bool/非数字/越界 → unknown）、`ReviewResult.score`；`_parse_review` 改为返回五元组；提示词加了评分口径（100 = 每条验收标准都有可复核证据）与 JSON 模板里的 `"score":0` |
| `bitlink/db.py` | `SCHEMA_VERSION = 4`，`attempts.review_score INTEGER`，迁移里补齐旧库 |
| `bitlink/daemon.py` | pass 与 reject 两条路径都把分数写进 attempt；打回事件 payload 带 score |
| `bitlink/cli.py` | `show` 打印 `review_score=`，`_score_note` 把 -1/None 显示成 `unknown` |
| `bitlink/dashboard.py` | 尝试时间线加「分数」列，`_score_text` 同样把缺分显示成 `unknown` |

验证：全量 `Ran 280 tests in 143.366s`、`OK (skipped=1)`；新增 16 条（评分归一化 5、review 传播 4、提示词 1、repository 2、daemon 2、看板 2）。

### 增量修正：聚合统计（P2-1）

路线里 P2 第一条是「看板有明细无统计」。这一轮把统计做成一份共享实现，终端与看板同时用：

| 位置 | 改动 |
| --- | --- |
| `bitlink/dashboard.py` | `summary_stats(conn)` 一次算出八项指标；`render_stats_html` 渲染到首页「统计」块；新增 `GET /api/stats` |
| `bitlink/cli.py` | 新增 `bitlink stats [--json]`，打印同一份数据（走 `_open_repository`，连接会跑迁移） |
| 归因与评分 | 打回归因按 `review_category` 分组；平均分只算 `review_score >= 0` 的，没给分的单独计数 |

口径说明（写死在实现里，避免以后各算一套）：

- 一次通过率 = `attempt_count <= 1` 的 done 任务 / done 任务；没有 done 任务时返回 `null` 而不是 0。
- 平均分只统计「给了分」的 attempt；`reviewed_without_score` 单独计数，用来发现提示词失效。
- 旧库缺列（只读连接不跑迁移）时，平均分是 `null`、归因归到 `unknown`，不伪装成 0。

验证：全量 `Ran 290 tests in 147.629s`、`OK (skipped=1)`；新增 10 条（统计口径 6、看板 2、CLI 2）。真实数据上跑出的第一份统计：8 个 done 任务、一次通过率 87.5%（7/8）、平均 attempts 1.12、平均单次耗时 194.6 秒、9 次 review 没给分（评分功能是后加的）。

### 增量修正：三个版本号（P1-2）

路线里 P1 第二条是「产物说不清是哪一版契约/提示词/模板产出的」。库的 `schema_version` 只描述库结构，回答不了这个问题，于是一拆为三：

| 位置 | 改动 |
| --- | --- |
| `bitlink/versions.py` | 新增。`PLAN_SCHEMA_VERSION = 1`、`PLANNER_PROMPT_VERSION = "planner-2026-11-29.1"`、`TEMPLATE_VERSION = "template-2026-11-29.1"`、`UNKNOWN_VERSION = ""`、`as_dict()` |
| `bitlink/db.py` | `SCHEMA_VERSION = 5`；`tasks` 加 `plan_schema_version INTEGER`、`planner_prompt_version TEXT`、`template_version TEXT`；`attempts` 加 `template_version TEXT`；`create_cards(cards, planner_prompt_version=None)` 写入卡的两个版本；迁移补齐旧库并回填 |
| `bitlink/daemon.py` | 执行开始时把 `versions.TEMPLATE_VERSION` 写进 attempt |
| `bitlink/cli.py` | `plan --apply` 传 `planner_prompt_version`；`show` 打印 `plan_schema_version:`、`planner_prompt_version:` 与每次尝试的 `attempt_template=`；顺手删掉 `cmd_dashboard` 里重复的局部 import |
| `bitlink/router.py` | `say` 的 task 模式建卡时同样带 `planner_prompt_version`（否则对话产出的卡与 CLI 产出的卡统计不出来） |

设计取舍：

- 三个版本各自独立增减：改提示词不该让卡的结构版本跳号，否则回顾时无法区分「换了提示词」和「换了卡格式」。三者都只增不改。
- 手写的卡没有 planner 版本，落空串而不是 `NULL`：库里 `NULL` 与 `''` 混用会让 `GROUP BY` 多出一格。
- 故意**不**在 `plan.schema.json` 里加字段：版本是产出物的元数据，不该由 planner 自己声明（模型声明的版本号不可信）。

验证：全量 `Ran 295 tests in 148.301s`、`OK (skipped=1)`；新增 5 条（版本模块 2、repository 3，另有 daemon / CLI / router 的断言并入既有用例）。

### 增量修正：小 diff 静态闸门（P1-4）

| 位置 | 改动 |
| --- | --- |
| `bitlink/staticgate.py` | 新增。`parse_patch` 数改动行与文件集、`evaluate` 判三条、`should_gate` 管阈值与开关；顺带把 `has_verifiable_evidence` 判不了的非 dict 证据先过 `normalize_report` |
| `bitlink/config.py` | `review.small_diff_lines` 默认 0（关闭） |
| `bitlink/db.py` | `SCHEMA_VERSION = 6`，`attempts.review_mode`，迁移补齐 |
| `bitlink/daemon.py` | `_static_gate()`：报告不合约或超阈值时返回 `None` 退回 reviewer；命中则用静态结论代替 `ReviewResult`；pass/reject/异常三条路径都记录 `review_mode` |
| `bitlink/report.py` | `has_verifiable_evidence` 容忍字符串等非 dict 条目（旧产物仍是字符串数组） |
| `bitlink/cli.py`、`bitlink/dashboard.py` | `show` 打印 `review_mode=`；看板尝试表加「方式」列；统计加「静态闸门判定」次数（`static_reviews`），CLI 同样输出 |

验证：全量 314 条测试（`Ran 314 tests in 157.651s`）、`OK (skipped=1)`；新增 19 条（静态闸门 12、daemon 4、统计 2、repository 1）。真实 codex 小改动卡走闸门：单卡 36 秒、`review_session=None`、无 review 产物。

### 增量修正：慢环经验回流（P1-3）

| 位置 | 改动 |
| --- | --- |
| `bitlink/lessons.py` | 新增。`collect_lessons(conn, limit)` 按归因聚合次数与近期样例；`render_lessons` 渲染成提示词段落（无经验返回空串） |
| `bitlink/planner.py` | `build_plan_prompt(..., lessons=None)` 与 `Planner.plan(..., lessons=None)`：有经验才追加「## 历史打回经验」 |
| `bitlink/config.py` | `plan.lessons` 默认 5，0 关闭 |
| `bitlink/versions.py` | `PLANNER_PROMPT_VERSION` → `planner-2026-11-29.2`（与 .1 的唯一差异是经验段） |
| `bitlink/cli.py` | `plan` 先读经验再规划；新增 `bitlink lessons [--json]` 暴露「会注入什么」 |
| `bitlink/router.py` | `say` 的 task 模式同样注入经验（否则对话入口与 CLI 入口的卡质量不可比） |

验证：全量 327 条、`OK (skipped=1)`；新增 13 条（聚合 9、提示词注入 3、CLI 1）。真实数据上 `bitlink lessons --project D:\DevRepository\BitLink` 输出 1 条 `unknown` 经验（历史那次 `review_output_invalid`），样例里带卡标题与理由。

### 增量修正：派发优先级（P2-2）

| 位置 | 改动 |
| --- | --- |
| `bitlink/cards.py` | `ALLOWED_FIELDS` 加 `priority`；`DEFAULT_PRIORITY = 0`；非整数（含 bool）报 `CardError` |
| `bitlink/db.py` | `SCHEMA_VERSION = 7`；`tasks.priority INTEGER NOT NULL DEFAULT 0`；`CREATE` 与 `INSERT` 带上该列；migrate `if version < 7` 补列；`CLAIM_QUERY` 按 `priority DESC, created_at, id` 排序 |
| `bitlink/cli.py` | `list` 加 `prio` 列；`show` 打 `priority:`（旧库缺列显示 0） |
| `bitlink/dashboard.py` | 首页任务表加「优先」列 |
| `bitlink/schemas/plan.schema.json` | `priority` 为可选整数，供 planner 在明显该插队时使用 |

验证：全量 335 条、`OK (skipped=1)`；真实 codex 冒烟——`daemon --concurrency 1` 上三张卡（priority 9 / 0 / -5）实际执行顺序为 9 → 0 → -5，全部 done；新增 8 条用例（`parse_cards` 4、落库/派发顺序/迁移 3、`lessons` 无关），另在既有 show 与看板列表用例里补了断言。

### 增量修正：隔离强度可核对（P2-3）

| 位置 | 改动 |
| --- | --- |
| `bitlink/db.py` | `SCHEMA_VERSION = 8`；`attempts.exec_sandbox` / `attempts.review_sandbox`；migrate `if version < 8` 补两列 |
| `bitlink/daemon.py` | 初始化时从 config 记下 `exec_sandbox` / `review_sandbox`；执行开始写 `exec_sandbox`，pass 与 reject 写 `review_sandbox`（静态闸门时为空串） |
| `bitlink/cli.py` | `show` 逐条打印 `exec_sandbox=` 与 `review_sandbox=`；`stats` 打「无沙箱执行：N 次」 |
| `bitlink/dashboard.py` | `summary_stats` 增 `unsandboxed_executions`（`exec_sandbox = 'bypass'` 计数，缺列时 0），首页统计块展示 |

验证：全量 339 条、`OK (skipped=1)`；真实 codex 冒烟——`show` 打印 `exec_sandbox=bypass` / `review_sandbox=service`，`stats` 的「无沙箱执行」为 1；新增 4 条（迁移 1、统计 2、per-attempt 记录 1），另在既有 show 用例里补断言。

## 增量修正：浏览器看板（2026-11-29，AC25）

`bitlink serve` 现在同时托管前端与只读 API，打开 `127.0.0.1:8788/` 就是看板。

| 层 | 改动 |
| --- | --- |
| 后端 | 新增 `bitlink/live.py`：`board_snapshot()` 拼全量快照、`fingerprint()` 按内容判变化、`Watcher` 后台每 1 秒重算并向订阅者广播、`static_root()` 定位 `web/dist` |
| 服务 | `bitlink/server.py` 新增 `GET /api/board`、`GET /api/events`（SSE）、`GET /api/tasks/<id>?project=`，以及 `web/dist` 静态托管（`index.html` 不缓存、hash 资源长缓存、禁止路径穿越、未知前端路由回 index） |
| 前端 | 新增 `web/`（Vite + React 19 + TS + Tailwind 4，组件按 shadcn 风格手写）：状态分列看板、单卡抽屉（描述/验收/依赖/时间线/分数/归因/沙箱）、项目切换、聚合统计条、连接态与重连 |
| 交互 | `?project=` / `?task=` 深链 + `localStorage` 记忆选择；`?sse=0` 退化为 2 秒轮询；默认项目选「最近有动静」的那个而不是路径排序第一个 |

取舍：
- **整份快照而非增量事件**：几十条卡的数据量不值得换「漏事件就永久错」的风险；客户端只做替换。
- **详情单独取**：attempts 里有终端摘要，塞进每秒的快照会把推送撑大。
- **不让前端写**：所有连接都是 `mode=ro`，拖拽改状态、审批这类写操作等「谁有权改」定下来再做。

验证：全量测试通过（新增 13 条）；真 codex 无关，但用真实项目库跑通了「`bitlink add` 加卡 → 已打开的页面 1 秒内出现新卡」与抽屉读取 `attempts`；headless Chrome 截图确认看板与抽屉渲染。

## 增量修正：看板写操作（2026-11-29，AC26）

看板此前只读：状态由 daemon 推进，人只能在命令行 `cancel/retry/approve/reject`。这一轮把同样四个动作搬到抽屉里，并把信任边界定在连接层。

| 文件 | 改动 |
| --- | --- |
| `bitlink/actions.py`（新增） | `ACTIONS`（四个动作各自的状态前置与目标状态）、`ActionError`（`action.unknown` / `tasks.not_found` / `state.not_allowed`）、`apply_action(repo, task_id, action, reason, note)`——状态迁移 + `record_event(task_id, "human", action, payload)` 一次完成 |
| `bitlink/cli.py` | 三个状态集合从 cli 迁到 `actions`；`_manual_transition` 换成 `_run_action`，四个命令变薄封装，错误码映射 `action.unknown → 2`、`tasks.not_found → 3`、`state.not_allowed → 4` |
| `bitlink/server.py` | `POST /api/tasks/<id>/actions`；`_is_loopback()`（含 `::ffff:127.0.0.1` 与 `%zone`）；`_write_allowed()`——回环放行，其它来源要求 `X-BitLink-Token` 且服务端配了 token |
| `bitlink/config.py` | `serve.token`（默认 `null`） |
| `bitlink/cli.py` `cmd_serve` | 绑非回环地址又没配 token 时启动即警告，并把 token 传给 `server.serve` |
| `web/src/components/ActionBar.tsx`（新增） | 按状态给按钮；打回展开必填原因；取消两次点击；错误显示服务端 `detail` |
| `web/src/lib/api.ts` | `useTaskDetail` 增加 `refresh()`；新增 `useTaskAction()`——成功后不做乐观更新，由 SSE 快照刷新 |

几个决定：

1. **动作可用性由状态决定，不由前端猜**。前端只按状态隐藏按钮，真正的判定在 `repo.transition(expect=[...])`，不匹配回 `409`。两处都写一遍是故意的：前端隐藏是为了不让人点错，后端拒绝是为了不被绕过。
2. **打回必须带原因**。打回归因会进 `review_category` 之外的自由文本字段并随事件留存，慢环回流靠它；允许空原因等于把这条通道关掉。
3. **写权限不做身份系统**。本地单人工具加一套登录只会把复杂度转移到用户身上，而真正的边界是「谁能连到这个端口」。回环放行 + 跨机要 token，足够挡住局域网里随手打开的浏览器。
4. **前端不做乐观更新**。动作成功后本地改状态在 SSE 正常情况下更「跟手」，但一旦服务端拒绝或状态已被 daemon 改走，界面就会长期显示一个不存在的状态；宁可慢半秒。

验证：
- `Ran 373 tests in 157.997s` / `OK (skipped=1)`（新增 17 条：`test_actions` 8、`test_server.TaskActionTest` 8、`LoopbackTest` 1）。
- 真实服务（`127.0.0.1:8788`）跑通：临时项目加卡 → `POST .../actions {action: cancel}` 回 `200 {"result":{...,"from":"ready","to":"cancelled"}}` 且库里 `events` 有 `actor=human, type=cancel`；`approve` 对 `cancelled` 回 `409 state.not_allowed`；未知动作回 `400 action.unknown`；缺 `project` 回 `400 project.required` 且状态不变。
- headless Chrome 截图确认 `review` 状态的抽屉显示「通过 / 打回 / 重试 / 取消」。

## 增量修正：收件箱与前端单测（2026-11-29，AC27）

看板按状态分列适合看全局，但一天里真正要做的判断只有几条。这一轮加「需我处理」条，并给前端补上第一组单测。

| 文件 | 改动 |
| --- | --- |
| `web/src/lib/inbox.ts`（新增） | `NEEDS_ATTENTION = ["review", "failed", "blocked"]`、`needsAttention()`、`asksForAttention()`（每种状态一句「等的是什么」）、`inboxOf()`（先按状态序 `review → failed → blocked`，再按 `updated_at` 倒序；时间缺失或非法按 0 处理，不抛错） |
| `web/src/components/Inbox.tsx`（新增） | 横向卡片条，为空时整体返回 `null`；点卡片打开同一个抽屉（复用 `onOpen`） |
| `web/src/App.tsx` | 在 `StatsBar` 与 `Board` 之间挂 `Inbox` |
| `web/vite.config.ts`、`web/package.json`、`web/tsconfig.json` | 接入 vitest（`environment: "jsdom"`、`src/**/*.test.{ts,tsx}`、`pnpm test`）、`types` 加 `vitest/globals` |
| `web/src/lib/inbox.test.ts`（新增） | 9 条：三种状态入选、四种进行中状态排除、排序（复审优先 / 同状态按时间倒序 / 时间缺失不炸）、空列表不改入参、每种状态都有提示文案 |
| `web/src/components/ActionBar.test.tsx`（新增） | 6 条：`review` 出四个动作、`done` 只说「没有可执行的人工动作」、`ready` 只能取消、打回必填原因（按钮先禁用、提交 body 带 reason 与 `project.data_dir`）、取消两次点击才发请求、`409` 时显示 `detail` 且不触发 `onChanged` |

两个决定：

1. **收件箱只放「有动作可做」的状态**。`done`/`cancelled`/`ready`/`running` 不进收件箱——前者不需要人，后者还在自己跑。收件箱里每一条都对应抽屉里的一个按钮，看到就能处理。
2. **前端测试用 vitest + jsdom，不引 e2e**。这里要守的是「按钮什么时候出现、点下去发什么请求、失败怎么显示」，纯组件行为；Playwright 那套成本高一个数量级，留给真正的跨进程流程（那部分已由 Python 集成测试覆盖）。

验证：
- `cd web && pnpm test` → 2 个文件 15 条通过；`pnpm build`（`tsc -b` 严格类型）通过。
- 后端 `Ran 373 tests` / `OK (skipped=1)`。
- headless Chrome 截图确认：临时项目三张卡（1 复审 / 1 失败 / 1 待派发）时，顶部显示「需我处理 2」，复审在前、失败在后，各带一句说明。

## 界面整页化（2026-11-29，AC28–AC32）

把看板从「一页 + 抽屉」扩成 HiFox 式的三区壳，并补上单卡事件流（动态）。改动全部在前端 + 一个只读后端接口，仍不碰状态机。

### 后端（只读）

| 文件 | 改动 |
| --- | --- |
| `bitlink/dashboard.py` | 新增 `task_events(conn, task_id)`：按事件 id 升序取 `events`，payload 解码成对象；任务不存在返回 `None`（≠ 空列表） |
| `bitlink/server.py` | 新增 `_send_task_events` 与路由 `GET /api/tasks/<id>/<span>events</span>`；`_find_project` 加 `if not wanted: return None` 空参防御 |

### 前端

| 文件 | 改动 |
| --- | --- |
| `web/src/index.css` | 改浅色为主（9 个语义令牌），`@media (prefers-color-scheme: dark)` 覆盖为深色；滚动条走令牌 |
| `web/src/components/ui/badge.tsx`、`button.tsx` | tone/variant 改双档（浅/暗各一套），不再硬编码深色 |
| `web/src/components/StatsBar.tsx` | 8 个孤立数字改成一条 56px 指标带（label 11px / value 18px 半粗 tabular-nums） |
| `web/src/App.tsx` | 三区壳：`Rail`(56) + `Sidebar`(280) + 内容区；`?view=` 四页路由（replaceState）；`activePath` 从 `?project=` 或 localStorage 初始化；选中任务时内容区整页显示 `TaskDetail` |
| `web/src/components/Rail.tsx`（新增） | 图标轨：看板/收件箱/统计/设置 + 底部机器图标 |
| `web/src/components/Sidebar.tsx`（新增） | 产品名 + 项目列表 + 加号占位（提示用 CLI 初始化）+ 进阶指引占位 |
| `web/src/components/SearchPalette.tsx`（新增） | Ctrl/Cmd+K 模糊过滤全部任务，选中切项目再开会话所属项目详情 |
| `web/src/components/Board.tsx` | 有卡列宽 340 去掉底板；0 张卡收进右侧「折叠的列」窄条；落点只允许取消、其余给 callout |
| `web/src/components/TaskCard.tsx` | 加 `draggable` + `dataTransfer.setData("text/task-id")` |
| `web/src/components/TaskDetail.tsx`（新增） | 整页详情：面包屑 + 24px 标题 + meta + 描述 + 验收 + 动态/尝试双 tab + 右属性栏动作 |
| `web/src/components/TaskDrawer.tsx` | 改成 `export { TaskDetail as TaskDrawer }` 兼容壳 |
| `web/src/components/Inbox.tsx` | 升级为整页三 tab（收件箱/稍后/已清理），稍后存 `localStorage["bitlink.snoozed"]` |
| `web/src/lib/actions.ts`（新增） | 前端动作可用状态集合，与后端 `bitlink/actions.py` 对齐 |
| `web/src/lib/api.ts` | 新增 `useTaskEvents(project, taskId)`（独立取事件，避免拖慢详情） |

### 测试

- 后端新增 5 条：`tests/unit/test_dashboard_stats.py::TaskEventsTest`（3：不存在回 None / 排序 + payload 解码 / 解不出原样给字符串）+ `tests/unit/test_server.py`（2：缺 project 400 / 有序历史与 404）。全量 `Ran 378 tests` / `OK (skipped=1)`。
- 前端 vitest 15 条保持通过；`tsc -b` 0 错误；`vite build` 通过（`dist/assets/index-*.js` ~298 kB）。
- headless Chrome 逐页截图核对：看板（浅/暗两种）、整页详情（动态 tab 显示「派发认领·第 1 次」「完成·第 1 次·提交 ae486055」）、收件箱（三 tab，全 done 时收件箱空、已清理 8）、统计页（8 张指标卡）。

### 两处修正（截图后）

1. 详情深链 `?task=&project=` 原本会被「最近活跃项目」覆盖 → `activePath` 初值改为 `rememberedProject()`（先读 `?project=`）；并把详情从叠加抽屉改成内容区整页。
2. 事件类型表覆盖的键与 daemon 实际写入的 type 不一致（写的是 `claimed/done/failed/rejected/blocked/interrupted` 及 `*_transition_missed`）→ 补齐 `EVENT_LABELS`，payload 摘要额外识别 `attempt_no`（「第 N 次」）与 `commit`（「提交 xxxxxxxx」）。

### 对话页（2026-11-29，AC33）

1. 新增 `bitlink/chat.py`：封装 `dsh headless`，NDJSON→事件回调；修了两个真实坑——①`--session-id` 只能续已存在会话，首轮必须省略并回填 id；②Windows 上 `dsh` 是 `.cmd`，Popen 要完整路径。
2. `bitlink/server.py`：新增 `POST /api/chat`，SSE 逐事件回推，`Connection: close` + `close_connection=True` 收尾；每个项目缓存 dsh session id。
3. `bitlink/config.py`：DEFAULTS 加 `chat`（dsh 路径 / provider=magpie / model / approval_policy / timeout）。
4. 前端：新增 `Chat.tsx`（fetch+ReadableStream 读 SSE，text 流式气泡、tool_call/tool_result 工具卡片可展开、error 条）；`Rail` 加「对话」项，`App` 挂载并加入 `VALID_VIEWS`。
5. 决策：dsh headless 没有交互式审批握手，不做「点 Allow 才放行」的假审批卡，只做真实工具卡；如实告知用户。

## 第十七轮 · 视觉重做（DeepSeek 品牌卡，AC34）

- `web/src/index.css`：令牌层整体换成 DSH DeepSeek 品牌卡（accent `#4d6bfe`、浅 `#fbfcff`/深 `#13161d` 画布、气泡 `#ecf0ff`/`#262b36`、hover `#f0f1f4`/`#2b2f37` 等），加 4/8/16 圆角变量、`bl-code`/`bl-inline-code`/`bl-caret`/`bl-shimmer` 工具类；浅色默认 + `prefers-color-scheme` 暗色。
- `web/src/components/ui/button.tsx`、`ui/badge.tsx`：按新令牌重写（primary 实心蓝、default 描边、ghost、danger 四档；badge pill + 状态色）。
- `web/src/components/Rail.tsx`：改成 56px 图标轨，品牌蓝 B 标 + 手写线性图标（看板/收件箱/对话/统计/设置），激活项 accent 洗色 + accent 图标。
- `web/src/components/Sidebar.tsx`：项目侧栏 268px，选中行 accent 洗色 + 项目色点 + 计数。
- `web/src/App.tsx`：返回结构改为「左（轨+栏） | 内容区」两列直接坐满窗口（去掉圆角浮层），选中任务时整页详情；顶栏 40px，居中搜索 pill；统计页/设置页卡片改用 16px 圆角与令牌。
- `web/src/components/Chat.tsx`：新增 `ProcessGroup` + `ToolRow`（一组工具调用收成一张过程卡：8px 圆角、36px 行高、0.5px 行分隔、行尾 chevron、输出可点开全展开），读者气泡改 `--color-bubble` 洗色，composer 改实体卡片（`rounded-16` + 轻投影 + focus 加强），空状态居中徽标。
- `web/src/components/Board.tsx`/`TaskCard.tsx`/`StatsBar.tsx`/`Inbox.tsx`/`TaskDetail.tsx`/`ActionBar.tsx`/`SearchPalette.tsx`：rounded/描边/hover/浅暗适配统一到新令牌；任务卡 12px 圆角带轻投影，统计条 60px。
- 同轮一并提交上一轮已完成但未提交的 composer 四项后端：`bitlink/chat.py`（`--permission-mode`/`--add-dir`/model 不透明 id/`CURATED_MODELS`/`available_models`/`compose_user_text`/`scratch_dir_for`）、`bitlink/server.py`（`/api/chat` 透传 model/permission/attachments + `POST /api/chat/upload` + `GET /api/chat/options`）、`tests/unit/test_chat.py`、`tests/unit/test_server.py`。
- 验证：后端 `Ran 405 tests / OK (skipped=1)`；前端 `tsc -b` 0 错、`vitest run` 15 条、`vite build` 通过（index-OJRoSN2j.css 32.83KB / index-CbuviZc-.js 311KB）；CDP 真实点击四页 + 暗色逐页截图核对。

## 第十八轮 · 工作区连续性、响应式与可访问性（AC35）

- `web/src/App.tsx`：统一 `navigate()`，Rail 切页会退出任务详情；新增手机项目抽屉与选中项目联动；每个项目的 `Chat` 常驻挂载，通过外层 `hidden` 切页，保留草稿、消息与 busy 状态。
- `web/src/components/Chat.tsx`：自动滚底改为「距底 <96px 才跟随」，向上阅读显示「回到最新」；助手正文接入安全 Markdown；textarea 与附件移除补可访问名称。
- 新增 `web/src/components/Markdown.tsx`：零依赖渲染段落、列表、粗体、行内/围栏代码及 http(s) 链接；HTML 与 `javascript:` 不生成可执行节点。
- `web/src/components/Board.tsx`：移除无处理器「更多/新建」；折叠列也注册 dragover/drop，空 cancelled 列可直接接收首次取消拖拽，其它列仍只提示合法状态边界。
- `web/src/components/TaskDetail.tsx`：主区与属性栏在 `lg` 以下上下排列；`web/src/App.tsx` 顶栏、侧栏与遮罩适配手机；`web/src/index.css` faint 浅/深改为 `#6f7580` / `#8e97a3`。
- `web/src/components/SearchPalette.tsx`：补 dialog 语义、焦点圈定、Escape 关闭与触发点焦点恢复，窄屏宽度使用 `calc(100%-24px)`。
- 新增 `web/src/App.test.tsx` 2 条、`web/src/components/Board.test.tsx` 2 条、`web/src/components/Markdown.test.tsx` 4 条；总计前端 5 文件 23 条。`tsc -b`、`vitest`、`vite build` 全过；后端全量 405 条 `OK (skipped=1)`。
- CDP 实测 1280/768/375px：详情→对话导航一致、切页草稿保留、搜索焦点圈定与恢复、手机抽屉、详情上下布局、整页无横向溢出；浅/暗截图逐项核对。真实 agent 对话同时验证粗体、列表和代码块 DOM。

## 第十九轮增量（2026-11-29）：真实停止生成与进程生命周期（AC36）

- `bitlink/chat.py`：启用 `_ACTIVE` 注册表；新增 `stop_turn` 与 `_terminate_process`；每轮 turn 独立取消事件，Windows/POSIX 都清理进程树；回调异常和客户端断开同样终止子进程。取消发 `cancelled`，不伪造 final。
- `bitlink/server.py`：`/api/chat` 校验并透传 `turn_id`；新增 `POST /api/chat/stop`，含项目写权限、400/404 错误契约。
- `web/src/components/Chat.tsx`：每轮生成 turn_id，发送按钮原位切换停止；停止后工具、过程卡、消息与 composer 一致进入取消态，可继续下一轮。
- 测试：`tests/unit/test_chat.py` +3、`tests/unit/test_server.py` +3（含原有用例透传断言）、新增 `web/src/components/Chat.test.tsx`；前端总数 6 文件 24 条，后端总数 411。

验证：后端 `Ran 411 tests in 173.493s / OK (skipped=1)`；前端 `tsc -b`、24 条 vitest、`vite build` 全过；CDP 真实停止 60 秒工具命令，取消 UI 正确，系统进程检查无残留 headless agent 或 Start-Sleep 子进程。

## 第二十轮增量（2026-11-29）：对话刷新连续性（AC37）

### 改动

| 文件 | 改动 |
| --- | --- |
| `web/src/components/Chat.tsx` | 新增 `TURN_STORAGE_PREFIX = "bitlink.turn.v1:"`、`MAX_STORED_MESSAGES = 100`、`MAX_STORED_RESULT_CHARS = 4000`；`StoredChat` 去掉 `activeTurnId`；新增 `turnStorageKey/readActiveTurn/rememberActiveTurn/forgetActiveTurn` 与 `compactForStorage`；mount effect 读 sessionStorage 并幂等 POST `/api/chat/stop`；持久化 effect 写 `compactForStorage(messages)`；pagehide 先读 sessionStorage 再回退 ref；`send` 记录活动轮次，`finally` 仅在流正常读完时清除，异常/刷新卸载保留记录交给下次停止。 |
| `web/src/components/Chat.persistence.test.tsx`（新增） | 8 条前端行为用例：按项目恢复消息与草稿、未完成输出恢复为中断、pagehide sendBeacon、刷新只停本标签页轮次、跨标签页不误停、看板快照换对象不误停、超长工具输出截断、流异常保留轮次。 |

### 关键修复（真实浏览器验证抓到）

- 首版在刷新时 UI 正确但后端进程未停：`reader.read()` 被卸载中断 → `send` 的 `finally` 先清掉 sessionStorage → pagehide/mount 均无 turn_id 可停。
- 改为 `let finished = false`，仅正常 EOF 置 true；`finally` 中 `finished ? forgetActiveTurn(...) : rememberActiveTurn(...)`。pagehide 读取顺序改为「存储优先、ref 兜底」，mount 停止成功后才清记录。
- 自审补一处：mount 停止 effect 的依赖从 `project` 对象改为 `project?.data_dir`。看板 SSE 每次快照都会换新对象，按对象身份重跑会在生成中途误停当前轮次；新增回归用例锁住。
- 真实验证：临时 headless Chrome 发送 `Start-Sleep -Seconds 60`，刷新时 netwatch 捕获 `POST /api/chat/stop`，body 含 `project=C:\Users\Solitaryoas\AppData\Local\BitLink\6ecae993f44f`、`turn_id=m1795946657212-1`，响应 200；刷新后截图 `D:/tmp/ui9/r20b-after-refresh.png` 显示「已中断 · 1 步未完成 / 中断 运行命令 / 页面刷新，输出未完整接收 / 发送」，sessionStorage 已清空；系统进程检查无残留 `powershell.exe Start-Sleep -Seconds 60` / `cmd.exe *BitLink*_chat*`。

### 验证

- `cd web && pnpm test` → 7 文件 32 条通过；`pnpm build`（`tsc -b` + `vite build`）通过。
- 后端未改，回归 `Ran 411 tests / OK (skipped=1)`（172s）。

## 第二十一轮增量（2026-11-29）：daemon tick 非阻塞派发（AC38）

### 改动

| 文件 | 改动 |
| --- | --- |
| `bitlink/daemon.py` | 新增常驻线程池 `_pool`、`_futures` 集合与 `_futures_lock`；`tick()` 改为只检查依赖、算空闲槽、`claim_ready` 并 `_submit`，立即返回；新增 `_submit/_forget_future/_snapshot_futures/_wait_for_progress/_shutdown_pool`；`run()` 用 `FIRST_COMPLETED` 等待并使 `max_iterations` 只计派发批次；`_process` 捕 `KeyboardInterrupt`；`_drain_futures` 兜底改捕 `BaseException`。 |
| `tests/integration/test_daemon.py` | 新增 `test_tick_returns_without_waiting_for_execution`、`test_new_ready_card_starts_while_another_is_running` 两条集成用例；`_DoneFuture` 补 `add_done_callback`。 |

### 关键设计

- 旧 `tick()` 在 `with ThreadPoolExecutor(...)` 内逐个 `future.result()`，整个批次跑完才返回；慢卡执行期间新入队卡完全不动。
- 新实现把执行放进常驻池，`tick()` 只做认领与提交；主循环用 `FIRST_COMPLETED` 等待，空闲槽下一轮轮询即可用。
- `max_iterations` 的语义从「循环次数」改为「派发批次」：本次 tick 有认领，或当前没有在跑任务时才计数，避免慢卡把预算耗在等待上。
- 收尾先 `_shutdown_pool()` 再 `repo.close()`；stop 路径有界 `_drain_futures`，只有 stop 时 `recover_running()`。

### 验证

- `PYTHONUTF8=1 PYTHONPATH=tests python3 -m unittest tests.integration.test_daemon` → `Ran 47 tests in 56.411s / OK`。
- 新增用例证明 `tick()` 在 executor 仍阻塞时已返回，以及 A 卡阻塞时 B 卡能启动、释放后两张卡均 `done`。
- 全仓后端：`Ran 413 tests in 176.326s / OK (skipped=1)`。
- 前端未改，回归 `cd web && pnpm test` → 7 文件 32 条通过。
- `git diff --stat`：2 个代码文件 + 8 个文档文件，代码 158 insertions(+)、18 deletions(-)。
