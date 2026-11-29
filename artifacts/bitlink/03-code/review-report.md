<!-- devflow-template: review-report@1.0 -->
# 代码审查报告

## 审查结论

结论：通过（无阻断问题，可放行）。本轮 P0 0 条、P1 0 条、P2 4 条。

上一轮 2 条 P1 与 6 条 P2 全部验收为已修复。两个此前被证伪的点已用独立探针复验，均得到预期结果：`db.connect(readonly=True)` 执行 `INSERT`/`UPDATE` 抛 `sqlite3.OperationalError` 且未落库，看板渲染路径只剩 `mode=ro` 连接；运行标记里是真实子进程 pid，进程存活时 `ensure_worktree` 抛 `worktree_in_use`，杀进程后可复用并清除标记。全量测试实跑 112 条全部通过。

剩余 4 条 P2 属于窄窗口、恢复策略或文档举例，不影响放行。最值得处理的两条：恢复时遇到存活标记直接把任务判为失败状态（只读 review 孤儿也被当成写占用），以及 daemon 占位 pid 到子进程 pid 覆盖之间的毫秒级窗口。

## 审查范围

- diff 清单：`git diff --stat` 共 40 个文件、6378 行新增，全为新增文件。核心是 `bitlink/` 14 个模块、2 个 JSON Schema、`bitlink.cmd`、`tests/` 下 8 个测试文件与 3 个 helper，另有 6 份 devflow 文档与 `workflow-state.json`。
- 逐条复核上一轮 8 个问题（2 条 P1 + 6 条 P2），见下节。
- 独立复验：只读连接是否真的不可写、看板是否残留读写连接；worktree 标记是否记录真实子进程 pid、判活与清理是否正确。
- 回归新代码：`running.py` 写入/覆盖/删除时序、`transaction()` 捕获 `BaseException` 后连接是否可用、`_drain_futures` 能否终止真实子进程、取消窄窗口清理是否可能误删别的任务目录。
- API 契约：按 `03-code/api-docs.md` 核对 `dashboard.py` 的 405/404、内容类型、只读语义与错误格式。
- 实跑：全量 unittest、`python3 -m bitlink --help`，以及 5 段独立探针（只读写、worktree 占用、WAL 异常退出、中断收尾、事务回滚）。

## 上一轮 8 条逐条验收

| 编号 | 结论 | 代码位置 | 证据 |
| --- | --- | --- | --- |
| P1-R1 worktree 占用检测 | 已修复 | `worktree.py:42-62`、`running.py:24-112`、`procs.py:127-143`、`daemon.py:285-301` | 标记写 `<data-dir>/running/<task_id>.json`；`procs.run_process` 在 Popen 后用子进程 pid 覆盖（`procs.py:129-133`），退出只清自己那条；daemon 先写占位 pid（`daemon.py:296`），复用前按 pid 判活。探针：child pid 46476 ≠ daemon pid 5428，`REUSE_WHILE_ALIVE: RAISED worktree_in_use`，杀进程后 `REUSE_AFTER_KILL True`、`MARKER_CLEARED True`。残留窄窗口见新 P2-2 |
| P1-R2 看板只读连接 | 已修复 | `db.py:131-145`、`dashboard.py:36-41`、`dashboard.py:267-275` | `file:...?mode=ro` + `PRAGMA query_only=ON`；`DashboardServer` 不再持有任何连接。探针：`QUERY_ONLY 1`，INSERT/UPDATE 均 `OperationalError`，`PERSISTED_PROBE 0`、`TASK_TITLE t`；全仓 grep 确认看板路径只有 `db.connect(..., readonly=True)` |
| P2-A 405 文档 | 已修复 | `api-docs.md:64`、`dashboard.py:229-243` | 文档已改为 JSON 405，与 `/api/*` 分支一致；`test_api_method_not_allowed_returns_json` 断言响应体与 `Allow: GET` |
| P2-B 只读测试 | 已修复 | `test_dashboard.py:145-163` | `test_readonly_connection_is_query_only`、`test_dashboard_open_readonly_rejects_insert` 直接执行 INSERT/UPDATE 断言异常并回查未落库；原 500 mock 用例保留为附加 |
| P2-C 中断事务回滚 | 已修复 | `db.py:183-194` | `transaction()` 捕获 `BaseException` 后 ROLLBACK 并原样抛出。探针：事务内抛 KeyboardInterrupt 后标题回滚为 `t`，紧接着 `recover_running()` 返回 `[('T','ready')]`，下一个事务仍可提交（`NEXT_TXN_OK ok`）。`BEGIN IMMEDIATE` 调用到进入 `try` 之间仍是理论极小窗口，未构造用例 |
| P2-D 终态错位 | 已修复 | `daemon.py:379-402`、`daemon.py:451-495` | pass 与 reject 的 attempt 终态和任务迁移同事务；两个注入 `KeyboardInterrupt` 的用例断言 attempt 为 interrupted、`review_verdict` 为 None、任务回 ready。`_fail` 路径仍是两段写入，见新 P2-3 |
| P2-E submit 窗口 | 已修复 | `daemon.py:216-243` | submit 与等待同处一个 `except KeyboardInterrupt`，收尾走 `_drain_futures`。测试断言 `_stop` 与 `terminate_all` 被调用；我用真实子进程探针验证：中断落在第二次 submit，`_drain_futures` 0.84 秒结束，子进程退出码 1，registry 清空 |
| P2-F 取消窄窗口 | 已修复 | `daemon.py:303-318`、`daemon.py:523-545` | transition 落空且状态为 cancelled 时带刚建路径调 `_handle_cancelled`；`test_cancel_between_worktree_creation_and_transition_removes_worktree` 断言目录删除、分支保留。删除路径由 `<data>/worktrees/<task_id>` 派生，未见跨任务误删 |

## 问题清单

### 新 P2-1 恢复时遇到存活标记一律把任务判 failed，只读 review 孤儿也按写占用处理

- 位置：`bitlink/worktree.py:42-50`（pid 存活抛 `worktree_in_use`）、`bitlink/daemon.py:284-294`（直接 `_fail`）。
- 触发：daemon 被强杀而 codex 子进程因 `CREATE_NEW_PROCESS_GROUP` 存活。重启后 `recover_running` 把任务回 ready，下一轮 `_run_attempt` 命中存活标记，任务被写成 `failed`（`block_reason=worktree_in_use`），`claim_ready` 刚加过的尝试预算照常消耗。
- 影响：确实避免了两个写进程并发（上一轮 P1 的目标），但任务落在 `failed` 而非等待或 blocked。用户在孤儿退出前 `retry` 会再消耗一次尝试；连续硬杀可把任务推到 blocked。review 阶段标记的是只读 review 进程，按「写占用」处理偏严。
- 证据：`test_live_running_marker_marks_task_worktree_in_use` 断言 status=failed、block_reason=worktree_in_use；探针在存活子进程下 `REUSE_WHILE_ALIVE: RAISED worktree_in_use`。
- 建议：命中存活标记时保持 ready 等待孤儿退出，或转 blocked 并记录 pid；沿用 failed 时至少把 pid 与 `started_at` 写进 `block_reason`，并区分 exec 与 review 两种标记。

### 新 P2-2 占位 pid 到子进程 pid 的覆盖窗口

- 位置：`bitlink/daemon.py:296`（写 daemon pid 占位）、`bitlink/procs.py:118-133`（Popen 之后才写子进程 pid）。
- 触发：daemon 恰在 `Popen` 返回、`write_marker` 执行前被强杀。此时标记仍是已死的 daemon pid，子进程已存活；重启时 pid 判死、清标记、`git status` 返回 0，目录被复用。
- 影响：即上一轮 P1-R1 想消除的「两个 codex 同改一个目录」，但窗口从整个执行期缩到毫秒级，需要外部强杀恰好命中。未实测，按代码路径推得。
- 建议：写标记前先落一个「即将启动子进程」的状态，恢复时对 `started_at` 很近且 pid 已死的标记保守等待一轮；更彻底是让子进程自己持 worktree 文件锁。

### 新 P2-3 `_fail` 的 attempt 终态与任务迁移仍是两段写入

- 位置：`bitlink/daemon.py:425-449`。
- 触发：`update_attempt(phase=failed/timeout, ended_at=...)` 已提交，进程在随后 `transition(running/review→failed)` 之前被杀。
- 影响：`recover_running`（`db.py:354-372`）只把 `ended_at IS NULL` 的 attempt 标 interrupted，这条不会被动；任务按预算回 ready 重跑，看板出现「attempt 已 failed（超时/执行失败）但任务又 ready」。与 P2-D 修掉的错位同类、方向相反，超时任务会被多跑一次。
- 证据：按代码路径推得，未构造中断用例。
- 建议：把 `_fail` 的两步也包进 `transaction()`，与 pass/reject 保持同一写法。

### 新 P2-4 api-docs 的只读打开失败举例与实测不符

- 位置：`artifacts/bitlink/03-code/api-docs.md:14`（「例如 WAL 的 `-shm` 缺失、文件权限不足」）。
- 影响：实测保留 `-wal`、删掉 `-shm` 后，`mode=ro` 仍能打开并读到 2 行（目录可写时 SQLite 会重建 `-shm`）。按文档排障会误判原因。只影响文档举例，不影响只读语义本身。
- 建议：举例改为数据目录不可写、库文件不存在等实测会失败的场景，或注明 `-shm` 缺失只在目录不可写时才会失败。

## 严重级别

| 级别 | 数量 | 条目 |
| --- | --- | --- |
| P0 | 0 | 无 |
| P1 | 0 | 无 |
| P2 | 4 | 新 P2-1 存活标记一律 failed；新 P2-2 占位到子进程 pid 覆盖窗口；新 P2-3 `_fail` 两段写入；新 P2-4 文档举例不符 |

整体判定：通过。上一轮 8 条全部闭合，本轮无 P0/P1；4 条 P2 都是窄窗口或运维/文档问题，不构成发布阻断。

## 证据

### 必跑命令的实际输出

```text
> python3 -m unittest discover -s tests -v
Ran 112 tests in 116.948s
OK
（退出码 0；实跑 112 条，change-report 第三轮写的是 111 条，差 1 条，不影响结论）

> python3 -m bitlink --help
usage: bitlink [-h] [--project PROJECT] [--data-dir DATA_DIR] [--json]
               {init,add,list,show,cancel,retry,approve,reject,daemon,dashboard} ...
EXIT=0（10 个子命令齐备）
```

结果划分：自动化测试 112 条 passed、0 failed；真实 `codex exec` 端到端 not-run；真实 Ctrl+C 信号送达 not-run；`taskkill /F /T` 对真实 codex 进程树 not-run。

### 独立探针 1：只读连接是否真的不可写

```text
> python3 bl_probe_ro.py（PYTHONPATH 指向项目根）
QUERY_ONLY 1
SELECT_OK 1
INSERT_ON_READONLY: REJECTED OperationalError attempt to write a readonly database
SELECT_WITH_WRITER_OPEN 1
UPDATE_ON_READONLY: REJECTED OperationalError
PERSISTED_PROBE 0
TASK_TITLE t
=> 只读连接不可写、未落库；读写连接打开时只读仍可读（WAL 场景）
```

看板代码路径核对：`dashboard.py` 里所有 4 个渲染入口都走 `_open_readonly` → `db.connect(data_dir, readonly=True)`；`DashboardServer.__init__` 不打开任何连接，全仓无 keepalive 读写连接。

### 独立探针 2：worktree 占用检测

```text
> python3 bl_probe_wt.py
WORKTREE ...\data\worktrees\task1
CHILD_PID 46476
DAEMON_PID 5428
CHILD_PID_NE_DAEMON True
MARKER_PID 46476
MARKER_PID_IS_CHILD True
PID_ALIVE True
REUSE_WHILE_ALIVE: RAISED worktree_in_use
PID_ALIVE_AFTER_KILL False
REUSE_AFTER_KILL True
MARKER_CLEARED True
NON_WORKTREE_DIR: RAISED worktree_in_use
=> 标记写的是真实子进程 pid；存活拦截、退出后复用并清理均符合预期
```

### 回归探针 3：提交窗口中断后仍能终止真实子进程

```text
> python3 bl_probe_drain.py
TICK: raised KeyboardInterrupt as expected
ELAPSED_SEC 0.84
CHILD_PIDS [47124]
ALL_CHILDREN_EXITED True
EXIT_CODES [1]
REGISTRY_EMPTY True
DAEMON_STOP_FLAG True
=> `_drain_futures` 在第二次 submit 注入中断时 terminate 了已登记的子进程，未卡满超时
```

### 回归探针 4：事务中断后连接可用

```text
> python3 bl_probe_txn.py
INTERRUPTED True
TITLE_AFTER_ROLLBACK t
RECOVER_RESULT [('T', 'ready')]
STATUS_AFTER_RECOVER ready
NEXT_TXN_OK ok
```

### 回归探针 5：非正常退出后的只读打开

```text
> python3 bl_probe_wal.py
WAL_EXISTS True
SHM_EXISTS True
RO_ROWS 2
RO_AFTER_UNCLEAN: OK

> python3 bl_probe_wal2.py（保留 -wal、删除 -shm）
SHM_REMOVED True WAL_EXISTS True
RO_ROWS 2
RO_WITHOUT_SHM: OK
=> 本机上 -shm 缺失不会导致只读打开失败（新 P2-4 的依据）
```

### API 文档与实现核对

`api-docs.md:5/9/14/64/114` 与 `dashboard.py` 一致：`/api/*` 的 405 为 JSON 且带 `Allow: GET`，页面路径 405 为纯文本；`/api/tasks/<id>` 未知任务 404 JSON，`/tasks/<id>` 404 纯文本；数据库错误 500 纯文本；响应都带 `Content-Length`；页面 `content="5"`。只读语义描述（`mode=ro` + `query_only`、无读写连接）与代码一致，只有 `:14` 的失败举例与实测不符（新 P2-4）。

### 新增测试是否真的复现原问题

- `test_readonly_connection_is_query_only` / `test_dashboard_open_readonly_rejects_insert`：旧实现 `file:<path>` 默认读写，INSERT 会成功，断言直接红。
- `test_reuse_is_rejected_while_running_marker_pid_is_alive`、`test_run_process_records_child_pid_in_marker`：旧 `ensure_worktree`/`run_process` 没有 marker 参数，调用即 TypeError。
- `test_transaction_rolls_back_on_keyboard_interrupt`：旧实现只有 `_transaction` 且只捕 `Exception`，调用 `transaction()` 即 AttributeError。
- `test_interrupt_between_pass_write_and_done_transition_leaves_no_mismatch`、`test_interrupt_between_reject_write_and_ready_transition_leaves_no_mismatch`：旧代码先提交 attempt 终态再迁移，恢复后 attempt 仍是 passed/rejected，断言红。
- `test_interrupt_during_submit_still_stops_and_terminates_children`：旧 `tick` 的 submit 循环在 try 外，`terminate_all` 不会被调用，断言红；该用例只断言调用，真实终止由上面的探针补齐。
- `test_cancel_between_worktree_creation_and_transition_removes_worktree`：旧代码 transition 落空直接返回，目录残留，断言红。

### 未验证项

- 真实 `codex exec` 端到端：not-run（费用原因）；`--output-schema` 在 Windows 带空格路径下的行为、codex 退出码语义仍只有帮助层证据。
- 真实 Ctrl+C 在 Windows 上送达主线程：not-run；自动化用 `Daemon.stop()` 与伪造线程池覆盖同一路径。第二次 Ctrl+C 落在 `_drain_futures` 收尾时的行为仍未实测。
- `taskkill /F /T /PID` 能否杀净真实 codex 派生进程树：not-run；探针只到「结束 Python 子进程后 daemon 快速返回」。
- 新 P2-2 的毫秒级覆盖窗口：未实测，按代码路径推得。
- 不同用户/权限导致 `mode=ro` 打开失败：只有 mock 覆盖 500 路径。

### 关键引用

- `bitlink/daemon.py:140-175`（run 与 lock）、`:177-200`（stop 与取消监督线程）、`:204-243`（tick 与 `_drain_futures`）、`:281-301`（ensure 与标记占位/清理）、`:303-318`（取消窄窗口）、`:379-402`（pass 事务）、`:419-449`（`_fail`）、`:451-495`（`_apply_rejection`）、`:523-545`（`_handle_cancelled`）
- `bitlink/db.py:131-151`（连接）、`:183-194`（transaction）、`:338-388`（recover_running）
- `bitlink/running.py:16-112`、`bitlink/procs.py:15-149`、`bitlink/worktree.py:32-101`
- `bitlink/dashboard.py:36-41`、`:162-175`、`:229-243`、`:267-275`
- `bitlink/executors/codex.py:78-106`、`bitlink/review.py:107-138`
- `tests/integration/test_daemon.py:380-491`、`tests/integration/test_dashboard.py:137-177`、`tests/integration/test_worktree.py:94-146`、`tests/unit/test_repository.py:176-187`
- `artifacts/bitlink/03-code/api-docs.md:5,9,14,64,114`

## 第四轮（增量）：P0 契约与对话层（2026-11-29）

审查对象是 `a276c7b feat: P0 契约升级与对话层实验` 引入的全部改动（P0 三项契约升级 + `hub.py`/`router.py`/`server.py` + `bitlink serve`/`say`）。审查方式为只读，不做修改。

### 结论

无 P0 阻断，可放行；P1 六条（全部已修）、P2 六条（本次不修，留档）。

### P1（已全部修复）

| 编号 | 位置 | 问题 | 修法 | 固化用例 |
| --- | --- | --- | --- | --- |
| P1-1 | `bitlink/cli.py` 的 `cmd_say` | 用 `worker.run_once()` 反复认领，摘的是队列里最早一条：`say --no-wait B` 后执行 `say A`，A 会先跑 B，甚至改到别的项目，A 自己还可能等到 1800s 超时 | 新增 `hub.claim_message(message_id)`，`cli._wait_for_message` 只认领自己那条 | `test_cli_say.test_only_claims_its_own_message`、`test_already_claimed_message_times_out_without_stealing`、`test_hub.test_claims_only_the_named_message` |
| P1-2 | `bitlink/hub.py` | claim 后立刻提交，崩在 `classifying`/`executing`（含 Ctrl+C，`router.process` 只捕 `Exception`）消息永久卡住，无回收入口 | 新增 `hub.reclaim_stale(5400)`，`serve` 启动时回收并把 `error` 标成 `reclaimed: ...` | `test_hub.test_reclaims_only_stale_middle_states`、`test_reclaim_keeps_fresh_middle_states` |
| P1-3 | `bitlink/report.py` | `load_report` 无条件写回 `report.json`，`bitlink show` 会改写历史证据；`open(path,"w")` 非原子，中途被杀留下空报告被判非法 | `load_report(path, persist=True)`；show 与 review 传 `persist=False`；写回改 `.tmp` + `os.replace` | `test_report_parsing.test_persist_false_does_not_touch_the_file`、`test_persist_normalizes_atomically` |
| P1-4 | `bitlink/server.py` | handler 只捕 `ValueError`，`sqlite3.OperationalError`/`OSError` 时客户端拿不到响应，traceback 落 stderr | `do_GET`/`do_POST` 包一层，异常统一 500 `{"error": "internal"}` | `test_server.test_unexpected_store_error_returns_500_json` |
| P1-5 | `bitlink/server.py` | `Worker._loop` 无 try，一次 claim 异常线程静默退出，`/health` 仍 200 但不再处理消息 | 循环体包 try/except 记 `last_error` 后继续 | `test_server.test_worker_survives_claim_error` |
| P1-6 | `bitlink/daemon.py`、`bitlink/cli.py` | 可复核性只写在 prompt，daemon 只判 `if not report["evidence"]`，纯字符串证据仍进 review；`_print_say_result` 丢弃 router 的 `warnings` | review 提示显式给出「本次报告的可复核证据：有/无」并要求「无」时必须 reject；`_print_say_result` 打印 warnings | `test_review.test_prompt_flags_unverifiable_evidence`、`test_prompt_marks_verifiable_evidence`、`test_missing_report_is_reported_as_unverifiable`、`test_cli.test_add_warns_about_unverifiable_acceptance` |

### P2（未修，留档）

1. ~~`hub.messages.project_hint` 写入后从不读取~~ —— 已在第七轮修掉：真实冒烟证明它会让执行落到错误仓库（见下）。
2. `{"exit_code": 0}` 这类只有退出码、没有命令与摘要的条目被 `_normalize_evidence_item` 静默丢弃。
3. 警告输出流不一致：`add` 走 stderr，`plan` 的「注意：」走 stdout。
4. `serve --host 0.0.0.0` 无鉴权（本机服务定位下接受，未加）。
5. 人工 `reject` 命令不落 `review_category`（只有自动打回走 `_apply_rejection`）。
6. `say` 的判定与执行零重试（`router.py`），失败后只能人工重发。

### 已核查无问题

lint 三个入口齐全（add / plan / say）；`category` 语义自洽且与 attempt 终态、任务状态同事务；`migrate` 幂等、旧库可读；hub 单连接 + 锁在多线程下串行安全；子进程用 `taskkill /F /T` 杀树；`normalize_report` 幂等；SQL 全参数化。

### 验证

- 全量测试 249 条通过（1 条 POSIX 专有用例在 Windows 跳过）。
- 关键路径探针：`bitlink show` 前后比对 `report.json` 字节不变；`claim_message` 的第二次调用返回 `None`；`reclaim_stale` 只动逾龄条目；mock 掉 `list_messages` 后 `GET /messages` 回 500 JSON 而非断连。

### 第五轮（冒烟）：一条新缺陷

| 编号 | 位置 | 问题 | 修法 | 固化用例 |
| --- | --- | --- | --- | --- |
| N1 | `bitlink/config.py:default_data_dir` | 只认 `LOCALAPPDATA`，`BITLINK_HOME` 不生效，导致中枢扫不到用同一 home 初始化出来的项目（`say` 202 后异步失败） | 新增 `config.home_dir()` 单点解析，`default_data_dir` 与 `hub.home_dir` 都走它 | `unit.test_hub.HomeOverrideTest`（2 条） |

发现方式：用临时 home 起 serve 冒烟，`GET /messages` 里看到 `failed + 没有任何已初始化的项目`。全量单测当时是绿的——项目数据目录在测试里都是显式传入的。

### 第六轮（双轴复审）：`/code-review` 的 19 条发现

以 `a276c7b` 为固定基准，对 `ea921ed`、`9e9d462`、`97c577d` 三个提交（22 文件 +908/−35）做「标准轴 + 规格轴」并行复审。仓库没有 CODING_STANDARDS/CONTRIBUTING/AGENTS，标准轴按「本仓库既有做法是否自洽」判断；规格轴以 `01-requirement` 的 AC11–AC16 与 `02-design` 增量小节为准。

**已修（本轮同步）**

| 轴 | 位置 | 问题 | 修法 |
| --- | --- | --- | --- |
| 规格 | `bitlink/cli.py:479/516/532` | AC15 与 api-docs 都写「超时、执行失败返回 4」，代码却返回 `EXIT_ENV`(3)，而 `EXIT_STATE`(4) 只在 cancel 分支用过 | `say` 的执行失败与等待超时改 `EXIT_STATE`；`serve` 启动失败保持 3；`cli.py` 头部退出码说明写清 3/4 的边界 |
| 标准 | `bitlink/cli.py:521-546` | `_wait_for_message` 里 `except Exception: pass`：处理链抛错后消息停在 `classifying`，`claim_message` 永远返回 `None`，循环空转到超时，最后报一句假的「消息仍在队列」 | 捕获后抛 `CliError(EXIT_STATE, "处理消息时出错：<真实异常>（消息 … 停在 <状态>）")`；超时提示改为「仍停在 `<status>`」而不是「仍在队列」 |
| 标准 | `bitlink/cli.py:545` | 轮询间隔硬编码 `0.5`，与 `server.WORKER_INTERVAL` 两处独立 | 取 `server_module.WORKER_INTERVAL`，睡眠取 `min(interval, remaining)` |
| 规格 | `bitlink/review.py:70` | AC13 说「可复核证据为无必须 reject」，提示词却加了「除非补丁本身已足以证明…」的例外，等于给 pass 留后门 | 删掉例外，改为「不留例外：补丁能看出来做了改动，也不等于验收标准被证明达成」 |
| 规格 | `bitlink/hub.py:29-31` | 注释称阈值「大于单任务超时 1800 秒」，实际 `STALE_MESSAGE_SECONDS = 3600` 与「执行 1800 + 复审 1800」恰好相等，正在复审的消息会被抢回队列重复执行 | 阈值改 `5400` 并把口径写进注释与设计文档 |
| 标准 | `bitlink/report.py:104` | `_write_report_atomic` 固定用 `<report>.tmp`，两个进程同时规范化会互相覆盖半成品 | 临时名带 pid：`f"{path}.{os.getpid()}.tmp"` |
| 标准 | `bitlink/config.py:3` | 模块 docstring 仍描述「默认放在 `%LOCALAPPDATA%`」，与新增的 `BITLINK_HOME` 覆盖不符 | docstring 改为「根目录默认 `%LOCALAPPDATA%\BitLink`，可被 `BITLINK_HOME` 覆盖；中枢库与项目数据目录都只在这里解析一次」 |
| 标准 | `tests/unit/test_hub.py:165` | `if __name__ == "__main__"` 写在 `HomeOverrideTest` 之前，直接跑该文件时新用例不执行 | 挪到文件末尾 |
| 标准 | `tests/unit/test_cli_say.py:54` | 断言 `ctx.exception.code == EXIT_ENV`，把错误的退出码锁死，掩盖了规格轴的漂移 | 改为 `EXIT_STATE`；把「失败→4、done→0、入队→0」抽成 `_say_exit_code` 单独覆盖；新增「router 抛错带真实异常信息」「失败消息正常收尾不抛错」两条 |
| 标准/规格 | `03-code/api-docs.md`、`04-test/test-report.md`、`03-code/review-report.md` | 引用了不存在的用例名（`test_waits_for_its_own_message` 等）、错位的行号引用（`hub.py:77`/`:138`）、`serve` 启动失败写成退出码 4 | 改成真名 `test_only_claims_its_own_message`、`test_already_claimed_message_times_out_without_stealing`；行号改 `hub.py:82`/`:143`；`serve` 改 3 并补边界说明 |
| 规格 | `02-design/execution-plan.md:162` | 写「本轮没有新增验收标准」，但同批任务加了 AC11–AC16，也没记 `BITLINK_HOME` 修复 | 改为逐条对应（I1–I3→AC11–AC13、I4→AC14–AC15、I6→AC16），并登记 `BITLINK_HOME` 属既有契约的 bug 修复 |
| 规格 | `03-code/change-report.md`（`BITLINK_HOME` 节） | 没有说明既有用户升级后数据目录会变、旧数据不自动迁移 | 补「对既有用户的影响（迁移说明）」两条收尾方式 |

**未修（留档，判断项）**

| 位置 | 观察 | 为什么不改 |
| --- | --- | --- |
| `hub.claim_message` 与 `claim_next_message` | 两者的 UPDATE…WHERE status='pending' 骨架重复 | 一个是按 id 单条、一个是取最早一条（带排序与 `LIMIT 1`），合并后要引入参数化的策略分支，反而更难读；等出现第三种认领方式再抽 |
| `hub.home_dir` 转发 `config.home_dir` | 中间人函数 | 保留是为了让调用方不用同时 import 两个模块；删掉会把 config 的依赖泄漏到 router/server |
| `server` 的 500 分支 | 不记 `Worker._last_error` | 500 来自请求线程，`_last_error` 是 worker 线程的字段，写进去会污染「worker 是否还活着」的判断；错误已通过响应体暴露 |
| `report.load_report` 在 review 里被读两次 | 一次判定可复核性，一次内联到提示词 | 两次读之间报告不会变（文件已落盘、本轮不再重写）；合并需要把「内联文本」提前到判定之前，反而把两件事耦合起来 |
| `test_hub.ReclaimStaleTest.set_updated_at` | 直接拿 `store._lock` + UPDATE 造陈旧时间 | 生产代码没有「改 `updated_at`」的合法入口，为测试加一个公开 API 会让不该有的能力变成契约；`reclaim_stale` 本身仍通过公开 API 断言 |
| `say` 判定与执行零重试；`project_hint` 写入后从不读；`{"exit_code": 0}` 条目被丢弃；警告输出流不一致；`--host 0.0.0.0` 无鉴权；人工 `reject` 不落 `category` | 见「P2（未修，留档）」六条 | 与本轮 AC 无关，改动面大于收益；已作为下一步候选记录 |

### 第七轮（真实冒烟）：`--project` 被静默忽略

第六轮把「`hub.messages.project_hint` 写入后从不读取」记为 P2（判断项：改动面大于收益）。同一天的 `bitlink say` 真实冒烟证明它不是理论问题，而是会让执行落到错误仓库的实际缺陷。

**现象**：在临时仓库 `…\Temp\bitlink-say\repo` 上执行

```
bitlink say "这个仓库现在有几个任务卡？" --project <该仓库>
```

返回 `状态：done`、`模式：continue`，但 `项目：D:\DevRepository\BitLink`——回答的是另一个仓库。`project_hint` 落了库、也显示在 `GET /messages` 里，判定器却完全没看见它（`bitlink/router.py:160` 起只喂 `projects_provider()` 的全量项目）。

**为什么危险**：`mode=task` 时 codex 会在判定出来的项目目录里改代码。用户指了 A，改了 B，命令还返回成功。

**修法（四处）**

| 层 | 改动 |
| --- | --- |
| `bitlink/router.py:161-186` | `process()` 先解析 `message["project_hint"]`：能匹配就只把这个项目喂给判定器，并把会话清单过滤到该项目；匹配不上直接 `RouteError`（不再退化成「随便挑一个」） |
| `bitlink/router.py:31`、`build_classify_prompt` | 新增 `project_hint` 参数，提示词里加「## 约束：用户已用 --project 指定项目：…，只能输出这个路径」 |
| `bitlink/router.py:79` `resolve_project` | 比较改用 `os.path.realpath`：Windows 的 `%TEMP%` 常以 8.3 短名（`SOLITA~1`）出现，与登记时的长名不是同一字符串但同一目录，用 `abspath` 会漏匹配 |
| `bitlink/cli.py:486` `cmd_say` | 入队前先校验 `--project`：解析不到就抛 `CliError(EXIT_ENV, "指定的项目没有初始化：…")`，退出码 3 且**不入队**——不再让用户等 worker 异步判死（那是退出码 4，语义不同） |
| `bitlink/hub.py:119` `project_for_data_dir` + `bitlink/cli.py:_projects_for` | `init --data-dir X` 的库不在根目录下，`scan_projects()` 扫不到；显式给了 `--data-dir` 时补一条候选，`say` 与 `serve` 的 `projects_provider` 都用它 |

**验证**

- 真实链路复跑同一条命令：`项目：C:\Users\…\Temp\bitlink-say\repo`、`模式：new`、退出码 0，回答「0 个任务卡」。
- 指向未初始化目录：退出码 3、stderr 为「指定的项目没有初始化：…」，`hub.sqlite` 都没有生成（不入队）。
- 新增 8 条用例：`unit.test_router.ProjectHintTest`（约束判定与执行、未初始化项目当场失败且不跑 codex、会话清单被过滤、8.3 短名匹配）、`unit.test_hub.ProjectForDataDirTest`（2 条）、`test_cli.test_say_unknown_project_returns_3`、`test_say_uses_the_project_it_was_given`。

## 第八轮（自审）：三个版本号（2026-11-29）

无外部审查，按本轮改动自查三条：

| 检查项 | 结论 |
| --- | --- |
| 版本号是否由模型声明 | 否。`plan.schema.json` 故意不加版本字段，版本只由代码写入，模型自报的值不可信 |
| 旧库能否继续用 | 是。v4 → v5 补齐 `tasks` 三列与 `attempts.template_version`，缺列为 `NULL`，`show` 打印空串不崩 |
| 落库时机是否合理 | 是。卡的结构版本在 `add` 落，提示词版本只在 planner 产出时落（否则手写卡会被误标），模板版本在执行开始时落 |

顺带清理：`cmd_dashboard` 里与模块级 import 重复的局部 import 已删；`plan --apply`、`say` 的 task 模式、`add` 三条建卡路径都已确认传参一致。

## 第九轮（自审）：小 diff 静态闸门（2026-11-29）

| 检查项 | 结论 |
| --- | --- |
| 默认是否会偷偷降保证 | 否。`review.small_diff_lines` 默认 0，行为与升级前一致；开启必须显式改配置 |
| 闸门能否证明验收达成 | 不能，只能证明改动自洽（文件集、证据、非空）。所以它只在小 diff 上生效，且记录 `review_mode=static` 以便回捞复核 |
| 会不会误吞结构问题 | 不会。`load_report` 报错时直接退回 reviewer；空 diff 不进闸门 |
| 有没有留下假数据 | 没有。静态判定 `review_score = -1`（显示 `unknown`），统计里单列 `static_reviews` |

顺带修：`report.has_verifiable_evidence` 原先遇到字符串证据会 `AttributeError`，现改为跳过非 dict 条目（旧产物仍是字符串数组）。

## 第十轮（自审）：慢环经验回流（2026-11-29）

| 检查项 | 结论 |
| --- | --- |
| 经验会不会污染判定 | 不会。回流只进 planner 提示词，reviewer 与执行模板不受影响 |
| 会不会变成黑盒 | 不会。`bitlink lessons [--json]` 打印上限、每类次数与样例 |
| 旧库会不会崩 | 不会。缺 `review_category` 列时全归 `unknown`，有单测 |
| 能否对照实验 | 能。`plan.lessons = 0` 关闭注入；提示词版本号从 .1 升到 .2 记录这次变化 |

边界留档：经验里不写「必须避免 X」这类硬规则——观察到硬规则会让 planner 过度收窄拆卡（卡变少、验收标准变窄），代价转移到执行端。

## 第十一轮（自审）：派发优先级（2026-11-29）

| 检查项 | 结论 |
| --- | --- |
| 优先级会不会绕过依赖门控 | 不会。只进 `ORDER BY`，门控仍是 `CLAIM_QUERY` 里的 `NOT EXISTS`；被阻塞的高优先级卡照旧不派发 |
| `bool` 会不会被当成整数 | 不会。`isinstance(priority, bool)` 显式拒绝，`"priority": true` 退出码 2 |
| 旧库升级会不会崩 | 不会。`ALTER TABLE ... DEFAULT 0`，`list`/`show`/看板对缺失列按 0 渲染 |
| 顺序是否可预期 | 是。`priority DESC, created_at ASC, id`，同优先级回到「先来先跑」 |
| 插队是否可观测 | 是。`list` 的 `prio` 列、`show` 的 `priority:`、看板「优先」列 |

边界留档：不做运行中抢占（已开始的卡不会被高优先级卡打断）——抢占会让 attempt 语义变复杂，单人本地收益很小。

## 第十二轮（自审）：隔离强度可核对（2026-11-29）

| 检查项 | 结论 |
| --- | --- |
| 会不会伪造「复审沙箱生效」 | 不会。静态闸门未启动 reviewer 时 `review_sandbox` 记空串，有单测 |
| 旧库能否打开 | 能。v8 迁移补两列，统计缺列时返回 0，`show` 显示空串 |
| 统计口径是否正确 | 是。`unsandboxed_executions` 只数 `exec_sandbox = 'bypass'`，service 与空串不计 |
| 是否阻断 bypass | 否，刻意不阻断：Windows 沙箱服务写出的产物 ACL 读不到，bypass 常是唯一可跑选项；改为让代价可见 |

边界留档：沙箱模式取配置原值，不自造枚举；每条 attempt 各记各的，任务级聚合会掩盖同卡内的模式变化。

## 第十三轮（增量）：看板写操作（2026-11-29）

范围：`bitlink/actions.py`（新增）、`bitlink/server.py` 的动作端点与授权、`bitlink/cli.py` 的动作命令薄封装、`web/src/components/ActionBar.tsx`（新增）与 `web/src/lib/api.ts` 的 `useTaskAction`。

结论：无阻断问题；自审发现并当场修掉 1 条，留档 2 条。

| 编号 | 位置 | 问题 | 处理 |
| --- | --- | --- | --- |
| P1 | `bitlink/server.py` `_task_action` | 缺 `project` 时若先迁移状态再解析项目，会写错库 | 先解析项目、再判动作与状态；单测 `test_missing_project_is_rejected_before_writing` 固定「400 且状态不变」 |
| P2-1 | `bitlink/actions.py` `ACTIONS` | `reject` 的目标状态依赖是否超预算，表里只写了 `ready` | 目标状态在 `daemon._apply_rejection` 侧决定（既有逻辑），`actions` 只描述人工打回；表注释已说明 |
| P2-2 | `bitlink/cli.py` 四个动作命令 | 仍各自做 `repo.close()` 等收尾 | 保留：命令层负责资源生命周期，动作层只负责语义 |

已核查无问题：
- 四个动作在 CLI 与 HTTP 两条路上走同一个 `apply_action`，不会出现行为分叉。
- 授权判定只看 `self.client_address`，不看 body 里的自述字段。
- 动作成功后 `record_event` 与 `transition` 在同一连接、同一事务边界内。
- 前端 `useTaskAction` 不在本地改状态，SSE 断开时也不会显示未落库的状态。

验证探针：
- `tests/unit/test_actions.py` 8 条、`tests/unit/test_server.py::TaskActionTest` 8 条、`LoopbackTest` 1 条。
- 真实服务：`cancel` → 200 且 `events` 有 `actor=human`；`approve` 对 `cancelled` → 409；未知动作 → 400；缺 `project` → 400 且状态不变。

## 第十四轮（增量）：收件箱与前端单测（2026-11-29）

范围：`web/src/lib/inbox.ts`、`web/src/components/Inbox.tsx`（新增）、`web/src/App.tsx` 挂载、vitest 配置、两组前端用例。

结论：无阻断问题；自审留下 2 条判断项。

| 编号 | 位置 | 问题 | 处理 |
| --- | --- | --- | --- |
| P1 | `web/src/components/Inbox.tsx` | 用 `STATUS_META[task.status]` 直接索引，状态多一个值时 `meta` 是 `undefined` | 已加 `?? "neutral"` / `?? task.status` 兜底，前端不会因为后端新增状态而白屏 |
| P2-1 | `web/src/lib/inbox.ts` `inboxOf` | 对传入数组排序前先 `filter` 生成新数组，不改入参 | 保留现状并加用例固定（`空列表返回空，不改动入参顺序`） |
| P2-2 | 前端测试范围 | 只测组件行为，不测 SSE 与网络栈 | 有意为之：跨进程链路由 Python 集成测试守（`test_live`、`test_server`），e2e 的成本高一个数量级 |

已核查无问题：
- 收件箱与看板共享同一份快照数据，不额外请求，离线态下不会出现「收件箱有、看板没有」。
- 空态返回 `null` 而不是占位元素，避免每天都要处理一条「暂无待办」。
- 时间字段缺失或非法时排序稳定（按 0 处理，不抛错）。

## 第十五轮自审（2026-11-29，AC28–AC32，界面整页化）

| 关注点 | 结论 | 依据 |
| --- | --- | --- |
| 详情深链会不会打开错的库 | 已修 | `activePath` 初值改为 `rememberedProject()`（先读 `?project=` 再读 localStorage），`?task=&project=` 实测直达目标项目 |
| 事件 type 是否覆盖 daemon 实际写入的字面量 | 已修 | 实际是 `claimed/done/failed/rejected/blocked/interrupted` 与 `*_transition_missed`，`EVENT_LABELS` 已按 `daemon.py`/`db.py` 字面量补齐 |
| 事件接口与详情接口职责 | 分开 | `GET /api/tasks/<id>/events` 单向增长、详情一次读；不存在回 404 而非空列表 |
| payload 脏数据 | 不崩 | `task_events` 解码失败原样返回字符串，`test_undecodable_payload_returned_as_raw` 覆盖 |
| 拖拽会不会造假状态 | 已限制 | 只有「取消」列可执行落点，其余弹 callout；代码注释写明是刻意限制（AC31） |
| 主题会不会漏改 | 走令牌 | badge/button/StatsBar 全部改 `var(--color-*)` 引用，浅/暗两套由 `@media` 驱动；截图核对两套均正确 |
| 前端测试 | 保持通过 | 本轮未新增前端用例（行为由截图核对），vitest 15 条仍通过；`tsc -b` 0 错误 |
| 兼容性 | 保留壳 | `TaskDrawer` 改为 `export { TaskDetail as TaskDrawer }`，旧 import 不断 |

未覆盖、留待后续：

- 三区壳/空列折叠/拖拽/命令面板暂无 jsdom 自动化用例，以 headless 截图核对为主；下次改动这些 UI 时应先补最小用例再动。
- 折叠列「点击展开」的交互只有鼠标验证，无键盘可达性测试。
