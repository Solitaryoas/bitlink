<!-- devflow-template: test-report@1.1 -->
# 测试报告

## 测试范围

覆盖需求报告 AC1–AC10 与设计「验证策略」列出的高风险项：依赖成环与同批次互引、`claim_ready` 并发抢占、超时/中断/取消三条路径的 worktree 与 attempt 终态、看板 405/404、HTML 转义与只读写失败、CLI 退出码 0/2/3/4 每个分支、报告缺失/非法/evidence 为空三种失败判定。

被测对象是 `bitlink/` 全部模块（CLI、SQLite 状态机、cards 校验、daemon 调度、worktree、执行器与 review 适配、看板）。本次只补测试，未改生产代码。

## 项目测试能力

仓库只有标准库 `unittest` 三层，无 pytest、无浏览器 E2E、无 CI 配置：

- 单元（`tests/unit/`，4 个文件）：`test_repository.py` 状态迁移、事务、`claim_ready`；`test_cards.py` 卡片校验与环检测；`test_codex_executor.py` 命令拼装、超时、JSONL 会话解析、两份 schema；`test_review.py` 只读沙箱、verdict 解析、异常转 reject。
- 集成（`tests/integration/`，4 个文件）：`test_cli.py` 用 `subprocess` 跑真实 `python3 -m bitlink`；`test_daemon.py` 在临时 git 仓库里用真 SQLite + `FakeExecutor`/`FakeReviewer` 跑真实调度；`test_worktree.py` 真 `git worktree`；`test_dashboard.py` 真 `ThreadingHTTPServer` + `http.client`。
- 夹具（`tests/helpers/`）：`temp_repo.py`（git init + 初始提交）、`fake_executor.py`（按脚本写报告/JSONL，可配睡眠、退出码、缺失报告）、`fake_reviewer.py`（预设 verdict）。

## 风险与覆盖矩阵

| 验收标准 / 风险 | 测试层级 | 用例或命令 | 结果 |
| --- | --- | --- | --- |
| AC1 建卡：`add` 退出码 0、库内 status=ready、`list` 可见 | CLI 集成 | `integration.test_cli.CliTest.test_ac1_add_card_exit_zero_and_list_json_shows_it` | passed |
| AC1「看板可见」 | HTTP 集成 | `test_ac8_json_list_api`、`test_ac8_list_page_shows_task_and_auto_refresh`（同一 `tasks` 读取路径） | passed |
| AC2 依赖未完成不派发、完成后下一轮派发 | 集成 + 单元 | `test_ac2_dependent_task_waits_for_prerequisite`（执行顺序断言为 `["B","A"]`）、`unit.test_repository.test_claim_ready_skips_unmet_dependency` | passed |
| AC2 依赖已失败则任务转 blocked | 集成 | `test_blocked_dependency_marks_task_blocked`、`test_dependency_on_missing_task_marks_blocked`（block_reason 精确到 `dependency:B:failed` / `dependency:ghost:missing`） | passed |
| AC3 独立 worktree 与分支、主工作区 `git status` 干净 | 集成 | `test_ac3_worktree_is_isolated_and_main_worktree_stays_clean`、`test_worktree_is_created_per_task`（daemon 落库 branch=`bitlink/T`） | passed |
| AC4 报告五字段、evidence 为空判 failed 且不进 review | 集成 + 单元 | `test_ac4_empty_evidence_fails_without_review`（reviewer 未被调用）、`unit.test_codex_executor.test_report_schema_is_parseable_and_requires_fields` | passed |
| AC4 报告缺失 / 非法 JSON / 非零退出 | 集成 | `test_ac4_missing_report_file_fails`、`test_ac4_invalid_report_fails`、`unit.test_codex_executor.test_non_zero_exit_code_is_propagated` | passed |
| AC5 review 是独立进程、只读沙箱、写入数据库 | 单元 + 集成 | `test_ac5_review_uses_read_only_sandbox`（argv 含 `-s read-only`、不含 `workspace-write`）、`test_ac5_review_session_differs_from_execution_session`、`test_workflow_records_distinct_exec_and_review_sessions`（两个 session id 与两份 JSONL 路径都不同） | passed |
| AC5 review 异常不把任务卡在 review | 单元 + 集成 | `test_invalid_json_becomes_reject_with_readable_reason`、`test_missing_output_becomes_reject`、`test_review_start_failure_converges_to_reject` | passed |
| AC6 打回回 ready、attempts 累加、第 3 次 blocked 且理由可查 | 集成 | `test_ac6_reject_three_times_blocks_task`（attempt_count=3、block_reason 含理由、末次 attempt phase=rejected） | passed |
| AC7 重启后不双跑、单实例锁 | 集成 + 单元 + CLI | `test_ac7_restart_recovers_running_task_without_double_execution`、`test_restart_recovers_task_stuck_in_review`、`test_ac7_second_daemon_is_rejected_by_lock`、`unit.test_repository.test_recover_running_requeues_within_budget`、**新增** `test_daemon_with_held_lock_returns_3` | passed |
| AC8 列表/详情/5 秒刷新/转义/只读 | HTTP 集成 | `test_ac8_list_page_shows_task_and_auto_refresh`（`content="5"`）、`test_ac8_detail_page_shows_review_reason_and_logs`、`test_ac8_json_detail_api`、`test_ac8_script_in_title_is_escaped`（`&lt;script&gt;`） | passed |
| AC8 405/404 与只读连接写失败 | HTTP 集成 + 单元 | `test_post_is_method_not_allowed`、**新增** `test_put_patch_delete_return_405`、`test_api_method_not_allowed_returns_json`、`test_unknown_path_returns_404`、`test_unknown_task_returns_404`、`test_readonly_connection_is_query_only`、`test_dashboard_open_readonly_rejects_insert`、`test_readonly_open_failure_returns_500_without_write_fallback` | passed |
| AC9 超时不进 review，worktree 与分支保留 | 集成 + 单元 | `test_ac9_timeout_fails_without_review`（本次补断言：worktree 目录仍在、`bitlink/T` 分支仍在、attempt `ended_at` 非空）、`unit.test_codex_executor.test_timeout_marks_timed_out` | passed |
| AC10 cancel/retry/approve/reject 改状态，daemon 不覆盖人工结果 | CLI 集成 | `test_cancel_done_task_returns_4`、**新增** `test_cancel_ready_task_returns_0_and_records_event`、`test_retry_failed_task_returns_to_ready`、`test_retry_review_task_returns_ready`、**新增** `test_retry_ready_task_returns_4`、`test_approve_review_task_returns_done`、`test_approve_with_note_records_note_in_event_payload`、`test_reject_review_task_returns_ready`、`test_reject_blocked_task_returns_ready_and_records_event` | passed |
| AC10 daemon 尊重 cancel/人工 done | 集成 | `test_ac10_cancel_during_execution_skips_review`、`test_ac10_manual_done_is_not_overwritten`、`test_ac10_cancelled_task_is_not_dispatched`、`test_cancel_terminates_running_subprocess_and_skips_review` | passed |
| 依赖成环、自引用、同批次互引：整批拒绝不落半批 | 单元 + CLI | `unit.test_cards.test_two_card_cycle_is_rejected`、`test_self_reference_is_rejected`、`test_batch_cards_can_reference_each_other`、`test_duplicate_batch_id_is_rejected`；`test_add_invalid_card_returns_2_and_writes_nothing`、`test_add_card_with_path_like_id_returns_2_and_writes_nothing`（断言 `list_tasks()` 为空） | passed |
| `claim_ready` 并发抢占只能有一行成功 | 单元 | **新增** `unit.test_repository.test_claim_ready_concurrent_claim_has_single_winner`（两线程 barrier 同抢，断言一胜一空、attempt_count=1、attempts 仅 1 行） | passed |
| 状态迁移并发（人工命令与 daemon 竞争） | 单元 | `test_concurrent_transition_only_one_wins`、`test_transition_honours_expected_status` | passed |
| 中断（daemon stop）后的 attempt 与 worktree 终态 | 集成 | `test_stop_terminates_registered_subprocess`（本次补断言 worktree 保留）、**新增** `test_stop_when_budget_exhausted_blocks_task`（budget 用尽转 blocked，reason=`interrupted_exhausted`） | passed |
| 取消后的 attempt 与 worktree 终态 | 集成 | `test_cancelled_task_removes_worktree_and_keeps_branch`、`test_cancel_between_worktree_creation_and_transition_removes_worktree`、`test_ac10_cancel_during_execution_skips_review` | passed |
| 并发上限（超出上限的任务本轮不执行） | 集成 | **新增** `test_concurrency_limit_serializes_tasks`（concurrency=1、两任务，峰值并发断言为 1，两者最终 done） | passed |
| worktree 被存活进程占用时不并发写 | 单元 + 集成 | `test_reuse_is_rejected_while_running_marker_pid_is_alive`、`test_live_running_marker_marks_task_worktree_in_use`、`test_worktree_in_use_marks_task_failed`、`test_run_process_records_child_pid_in_marker` | passed |
| 事务中断后不留错位 | 单元 + 集成 | `test_transaction_rolls_back_on_keyboard_interrupt`、`test_interrupt_between_pass_write_and_done_transition_leaves_no_mismatch`、`test_interrupt_between_reject_write_and_ready_transition_leaves_no_mismatch`、`test_interrupt_during_submit_still_stops_and_terminates_children` | passed |

## 测试命令

```bash
cd D:\DevRepository\BitLink

# 改动前基线（现有 112 条）
python3 -m unittest discover -s tests -v

# 改动后全量
python3 -m unittest discover -s tests -v
```

实际输出尾部：改动前 `Ran 112 tests in 117.396s` / `OK`；改动后 `Ran 119 tests in 128.550s` / `OK`。（临时输出文件不在交付范围内，已删除，结论以本报告记录的命令与计数为准。）

## 测试结果

通过 119 条、失败 0、阻断 0。改动前基线 `Ran 112 tests in 117.396s` → `OK`；改动后 `Ran 119 tests in 128.550s` → `OK`，退出码 0。

本次新增 7 条用例，并补强 2 条已有用例的断言：

| 文件 | 新增用例 | 防的回归 |
| --- | --- | --- |
| `tests/unit/test_repository.py` | `test_claim_ready_concurrent_claim_has_single_winner` | 去掉 `BEGIN IMMEDIATE` 或放宽 `WHERE status='ready'` 后同一任务被派发两次（两个进程同改一个 worktree） |
| `tests/integration/test_cli.py` | `test_cancel_ready_task_returns_0_and_records_event` | `CANCELLABLE` 漏掉 ready，导致新建任务无法人工撤销 |
| `tests/integration/test_cli.py` | `test_retry_ready_task_returns_4` | `RETRYABLE` 被放宽到包含 ready，重复 retry 静默成功 |
| `tests/integration/test_cli.py` | `test_daemon_with_held_lock_returns_3` | `cmd_daemon` 不再把 `AlreadyRunning` 映射成退出码 3，单实例约束失效 |
| `tests/integration/test_daemon.py` | `test_stop_when_budget_exhausted_blocks_task` | `_abort_attempt` 忽略 `max_attempts`，连续中断会无限重排队 |
| `tests/integration/test_daemon.py` | `test_concurrency_limit_serializes_tasks` | 线程池 `max_workers` 改为按本轮认领数，并发上限=1 时仍并行跑 |
| `tests/integration/test_dashboard.py` | `test_put_patch_delete_return_405` | 删掉 `do_PATCH`/`do_DELETE` 后返回 501 而非明确的 405 |

补强断言：`test_ac9_timeout_fails_without_review` 增加 worktree 目录、`bitlink/T` 分支、attempt `ended_at` 断言（防止超时被错误接到取消路径而删掉证据）；`test_stop_terminates_registered_subprocess` 增加 worktree 保留断言（防止中断被错误接到取消路径）。

新用例均为对照实现行为编写：例如 `test_daemon_with_held_lock_returns_3` 在测试进程持有 `DaemonLock` 时启动真实 `bitlink daemon` 子进程，断言退出码 3 且 stderr 含「已有」；`test_claim_ready_concurrent_claim_has_single_winner` 用两个独立连接 + `threading.Barrier` 同时调用，断言只有一个返回非空。

未发现需要交回 IMPLEMENT 的生产缺陷：上述路径的实际行为与 `02-design/tech-design.md` 的状态迁移表一致。审查报告遗留的 4 条 P2 按指示未修；其中新 P2-1（存活标记一律判 failed）的现状被 `test_live_running_marker_marks_task_worktree_in_use` 固化，日后若按审查建议改成 blocked/等待，需要同步修改该用例。

## 未运行项与剩余风险

- 真实 `codex exec` 端到端 not-run：需要登录凭据、网络与费用，且模型输出不稳定，不适合当回归用例。影响：`--output-schema` 在 Windows 带空格路径下的行为、codex 退出码语义、模型是否按 schema 写报告，只有假执行器与 `codex exec --help` 层面的证据；报告缺失、schema 不合法、evidence 为空三条失败路径已用假执行器覆盖，失败时判 `failed` 并交人工，不会污染 review。
- 真实超时终止 not-run：`taskkill /F /T /PID` 对真实 codex 派生进程树的效果未实测。自动化只验证到假执行器返回 `timed_out=True` 与真实 Python 子进程被终止后 daemon 快速返回。
- 真实 Ctrl+C 信号送达 not-run：Windows 上主线程阻塞在 `future.result()` 时信号是否即时送达未实测；自动化用 `Daemon.stop()` 与伪造线程池覆盖同一条「置停止标志 + terminate_all」路径。
- AC8 的浏览器真实刷新 not-run：验证停在 HTTP 响应含 `content="5"` 与 5 秒 meta refresh 的渲染层，未开浏览器观察 10 秒内的状态变化。
- 不同用户/权限导致只读连接打开失败：只有 mock 覆盖 500 路径，未用真实权限变化实测。
- 审查报告新 P2-2（占位 pid 到子进程 pid 的毫秒级覆盖窗口）未构造用例，按代码路径推得。
- `_fail` 的两段写入（审查报告新 P2-3）未被用例固化，代码中断后可能出现「attempt 已 failed 但任务又 ready」的错位；本次未新增用例，因为修复该类问题属于改实现，超出测试阶段边界。

## 增量轮次：P0 契约与对话层（2026-11-29）

上一轮交付后又在同一天做了两批改动（三条 P0 契约升级 + 对话层实验代码并入主干 + 独立复审的六条 P1 修复），本节记录这轮的测试结论。

### 结果

```text
PYTHONUTF8=1 PYTHONPATH=tests python3 -m unittest discover -s tests -t .
Ran 249 tests in 143.590s
OK (skipped=1)
```

改动前基线 235 条，本轮净增 14 条，失败 0、阻断 0。跳过的一条仍是 Windows 上不适用的大小写敏感路径用例。

### 新增用例

| 文件 | 用例 | 防的回归 |
| --- | --- | --- |
| `tests/unit/test_hub.py` | `test_claims_only_the_named_message`、`test_unknown_message_returns_none` | `claim_message` 退回成「认领队列里最早一条」，`say A` 会去执行 `say B` 的消息 |
| `tests/unit/test_hub.py` | `test_reclaims_only_stale_middle_states`、`test_fresh_middle_state_is_kept` | `reclaim_stale` 把刚认领的消息也回队（同一消息被两个 worker 处理）或漏收陈旧消息 |
| `tests/unit/test_server.py` | `test_unexpected_store_error_returns_500_json` | handler 只捕 `ValueError`，SQLite 异常时客户端收到断连而不是 500 JSON |
| `tests/unit/test_server.py` | `test_worker_survives_claim_error` | `Worker._loop` 一次认领异常就静默退出，`/health` 仍 200 但消息不再被处理 |
| `tests/unit/test_report_parsing.py` | `test_persist_false_does_not_touch_the_file` | `bitlink show` 通过 `load_report` 改写历史报告 |
| `tests/unit/test_report_parsing.py` | `test_persist_normalizes_atomically` | 写回退化成原地截断写，中途被杀留下空报告被判非法；`.tmp` 残留 |
| `tests/unit/test_review.py` | `test_prompt_flags_unverifiable_evidence`、`test_prompt_marks_verifiable_evidence`、`test_missing_report_is_reported_as_unverifiable` | review 提示不再告知证据是否可复核，模型继续凭字符串证据判 pass |
| `tests/unit/test_cli_say.py` | `test_only_claims_its_own_message`、`test_already_claimed_message_times_out_without_stealing` | `say` 又退回 `run_once()`：偷别人的消息、自己等到超时 |
| `tests/integration/test_cli.py` | `test_say_no_wait_writes_message_without_running` | `say --no-wait` 真的去执行，或消息 id 由调用方而非 hub 生成 |

### 本轮顺带修正的测试自身问题

- `tests/unit/test_server.py` 一度用 `class ServerErrorHandlingTest(ServerTest)` 承载新用例，`unittest` 会把基类的 4 条用例在新类里再跑一遍（总数虚高 4 条）。改为直接加进 `ServerTest`，同一断言只跑一次。
- `tests/integration/test_cli.py` 是仓库里唯一 CRLF 文件，脚本插入用例时必须按 CRLF 复写，否则整文件换行被统一成 LF，`git diff` 里会出现全文件改动。

### 仍未覆盖（与上一轮相同的边界）

- 真实 `codex exec` 端到端仍未进自动化：本轮用真实 codex 手工验证了 AC0（README 卡从 `ready` 到 `done`）与 AC2（两张依赖卡依次以依赖卡提交为基线），但凭据、网络、模型不确定性使其不适合做回归用例。
- `serve --host 0.0.0.0` 的鉴权缺失只有代码层结论，无用例：当前设计定位是本机服务。
- 浏览器真实刷新（AC8）仍停在「响应含 5 秒 meta refresh」的渲染层。

### 增量验收标准 AC11–AC16 的用例映射

| 验收标准 | 用例 | 结果 |
| --- | --- | --- |
| AC11 可测性 lint 只告警、退出码仍 0 | `test_cli.test_add_warns_about_unverifiable_acceptance`、`test_add_json_includes_acceptance_warnings`、`unit.test_cards.AcceptanceLintTest`（6 条） | passed |
| AC12 reject 必须带归因、缺失落 `unknown`、非 reject 为空 | `unit.test_review`（reject 传播 / 缺失→unknown / 拼错→unknown / pass 清空 / 输出缺失→unknown）、`test_daemon.test_reject_records_category_on_attempt`、`unit.test_repository.test_update_attempt_records_review_category`、`test_migration_from_v2_adds_review_category` | passed |
| AC13 证据对象化与可复核判据 | `unit.test_report_parsing.ObjectEvidenceTest`（4 条）、`VerifiableEvidenceTest`（5 条）、`test_review.test_prompt_flags_unverifiable_evidence`、`test_prompt_marks_verifiable_evidence`、`test_missing_report_is_reported_as_unverifiable` | passed |
| AC14 中枢服务接口契约 | `unit.test_server.ServerTest`（`/health`、`/projects`、`/say` 202 与校验、404、`test_unexpected_store_error_returns_500_json`、`test_worker_survives_claim_error`） | passed |
| AC17 `--project` 约束判定与执行、未初始化项目退出码 3 不入队 | `unit.test_router.ProjectHintTest.test_hint_restricts_classification_and_execution`、`test_hint_must_point_at_initialized_project`、`test_hint_filters_conversations`、`test_short_8dot3_path_matches_long_registered_path`、`unit.test_hub.ProjectForDataDirTest`（2 条）、`test_cli.test_say_unknown_project_returns_3`、`test_say_uses_the_project_it_was_given` | passed |
| AC15 只认领自己那条、超时与执行失败退出码 4 | `unit.test_cli_say.test_only_claims_its_own_message`、`test_already_claimed_message_times_out_without_stealing`、`test_router_failure_surfaces_real_error`、`test_failed_message_is_waited_out_not_raised`、`unit.test_cli_say.SayExitCodeTest`（失败→4、done→0、入队→0）、`test_cli.test_say_no_wait_writes_message_without_running` | passed |
| AC16 中间态回收 | `unit.test_hub.test_reclaims_only_stale_middle_states`、`test_fresh_middle_state_is_kept`、`test_hub.test_claims_only_the_named_message` | passed |
| 只读不改盘（AC13 的副作用面） | `unit.test_report_parsing.test_persist_false_does_not_touch_the_file`、`test_persist_normalizes_atomically` | passed |

### 冒烟修正后的回归

- 全量：`Ran 251 tests in 146.020s`，`OK (skipped=1)`（比上一轮多 2 条，来自 `unit.test_hub.HomeOverrideTest`）。
- 冒烟链路（临时 home + 临时仓库，不动真实数据）：`init` → `add`（模糊验收打警告、退出码 0）→ `say --no-wait` 返回 `pending` → `serve --port 8790` 的 `GET /projects` 列出该项目、`GET /health` 200、未知路径 404、`POST /say` 缺 text 400、正常 202。

### 双轴复审后的计数修正（2026-11-29）

`/code-review` 的双轴复审（见 `03-code/review-report.md` 第六轮）改了 12 处代码与文档，其中 5 处带新用例，全量回归现在是 `Ran 256 tests in 136.621s`、`OK (skipped=1)`（比上一条的 251 条多 5 条）：

| 用例 | 守的是什么 |
| --- | --- |
| `unit.test_cli_say.test_router_failure_surfaces_real_error` | 处理链抛错必须变成「带真实异常」的 `CliError`（退出码 4），而不是被 `except: pass` 咽掉后空转到超时 |
| `unit.test_cli_say.test_failed_message_is_waited_out_not_raised` | 消息被判 `failed` 属正常收尾，不抛异常，由退出码表达 |
| `unit.test_cli_say.SayExitCodeTest.test_failed_message_exits_4` | AC15 的失败退出码锁在 4（旧用例把它锁在 3，掩盖了漂移） |
| `unit.test_cli_say.SayExitCodeTest.test_done_message_exits_0` | 成功仍是 0 |
| `unit.test_cli_say.SayExitCodeTest.test_no_wait_enqueue_exits_0` | `--no-wait` 入队也是 0 |

`unit.test_review.ReviewPromptTest.test_prompt_flags_unverifiable_evidence` 追加了两条断言：提示词必须含「必须 reject，不留例外」且不含「除非」，把 AC13 的例外口子堵死。`unit.test_hub` 的 `if __name__ == "__main__"` 保护也挪到了文件末尾——它原先挡在 `HomeOverrideTest` 前面，直接跑这个文件时那两条用例不会执行。

### 真实冒烟后的计数（2026-11-29，第三轮）

`--project` 修复带 8 条新用例，全量回归 `Ran 264 tests in 137.313s`、`OK (skipped=1)`。这 8 条的共同点：**它们都在断言「用户显式给出的东西没有被丢掉」**，而不是断言某个函数返回值——原先那类断言全绿，正是因为它只测了参数解包。

另外这两条真实链路的用例没法自动化（要真跑 codex，约 100 秒一条），所以只在本轮手工验证并写进了 `03-code/review-report.md` 第七轮的「验证」小节：指定项目后回答来自该仓库；未初始化目录不入队。

### review 打分后的计数（2026-11-29，第四轮）

全量回归 `Ran 280 tests in 143.366s`、`OK (skipped=1)`，比上一轮 264 条多 16 条：

| 用例 | 位置 | 防的回归 |
| --- | --- | --- |
| 分数随 review 结果传播 | `unit.test_review.reviewTest.test_score_is_propagated` | 解析出来但不往外传 |
| 缺分落 unknown 而不是 0 | `unit.test_review.reviewTest.test_missing_score_is_unknown_not_zero` | 用 0 冒充「很差」 |
| 越界分数落 unknown | `...test_out_of_range_score_is_unknown` | 150 分被原样落库，趋势被拉花 |
| 没有 review 输出时分数 unknown | `...test_review_output_missing_score_is_unknown` | 兜底分支漏带分数 |
| 归一化边界（0/100/字符串/bool/负数） | `unit.test_review.ScoreNormalizeTest`（5 条） | 非法输入混进统计 |
| 提示词要求打分且模板带 `"score":0` | `unit.test_review.ReviewPromptScoreTest` | 改了代码没告诉模型 |
| attempt 落分 | `unit.test_repository.test_update_attempt_records_review_score` | 字段名写错、写不进去 |
| v3 → v4 迁移补列 | `...test_migration_from_v3_adds_review_score` | 老库升级后列缺失 |
| pass / reject 都落分 | `integration.test_daemon.test_review_score_records_on_attempt`、`test_reject_records_score_too` | 只在一侧写分 |
| show 打印分数 | `integration.test_cli.test_show_prints_review_category_and_evidence_summary` | 分数算出来但看不到 |
| 看板分数列与 unknown 兜底 | `integration.test_dashboard.test_ac8_detail_page_shows_review_score`、`test_missing_score_shows_unknown_not_zero` | 缺分被渲染成 0 |

`AC18` 映射：`test_score_is_propagated`、`test_update_attempt_records_review_score`、`test_ac8_detail_page_shows_review_score`、`test_missing_score_shows_unknown_not_zero`。

### 聚合统计后的计数（2026-11-29，第五轮）

全量回归 `Ran 290 tests in 147.629s`、`OK (skipped=1)`，比上一轮 280 条多 10 条：

| 用例 | 位置 | 防的回归 |
| --- | --- | --- |
| 空库时指标为 null 而不是 0 | `unit.test_dashboard_stats.StatsTest.test_empty_database_returns_none_not_zero` | 把「没有数据」显示成「成绩是 0」 |
| 一次通过率分母是 done | `...test_first_pass_rate_counts_tasks_done_in_one_attempt` | 把 failed 任务算进分母，通过率被拉低 |
| 平均分跳过 -1 | `...test_scores_and_categories_are_aggregated` | 哨兵值被算进平均（曾出现 49.8 而非 66.7） |
| 缺 review_score 列时是 null | `...test_missing_score_column_is_none_not_zero` | 旧库升级前把缺列当成 0 分 |
| 缺 review_category 列归 unknown | `...test_missing_category_column_still_counts_as_unknown` | 缺列直接报错或静默丢条目 |
| 耗时均值 | `...test_attempt_seconds_average` | 时间差按秒算错（julianday 单位） |
| `/api/stats` 契约 | `integration.test_dashboard.test_stats_json_reports_first_pass_rate` | 接口字段改名/口径漂移 |
| 首页统计块 | `...test_list_page_shows_stats_block` | 只加接口不加页面 |
| CLI 文本摘要 | `integration.test_cli.test_stats_prints_summary` | 终端口径与看板不一致 |
| CLI JSON | `...test_stats_json_matches_dashboard_contract` | `--json` 输出的键名与看板不同 |

`AC19` 映射：以上 10 条。

### 三个版本号后的计数（第六轮）

| 用例 | 防的回归 |
| --- | --- |
| `unit.test_versions.VersionsTest.test_three_versions_are_distinct_and_named` | 三个版本被合并成一个字段 |
| `...test_unknown_version_is_empty_not_none` | 空版本用 `NULL`，导致分组多一格 |
| `unit.test_repository.test_create_cards_records_plan_schema_version` | 建卡时没写结构版本 |
| `...test_create_cards_records_planner_prompt_version` | planner 产出的卡与手写卡分不开 |
| `...test_migration_from_v4_adds_version_columns` | v4 旧库迁移后缺列 |
| `integration.test_daemon`（既有用例内的断言） | 执行时没把模板版本写到 attempt |
| `integration.test_cli`（既有用例内的断言） | `show` 不显示卡的版本 |
| `unit.test_router`（既有用例内的断言） | `say` 的 task 模式建卡漏写提示词版本 |

`AC20` 映射：以上 8 条。

### 静态闸门后的计数（第七轮）

| 用例 | 防的回归 |
| --- | --- |
| `unit.test_staticgate.ParsePatchTest`（3 条） | 把文件头算进改动行数 |
| `unit.test_staticgate.EvaluateTest`（7 条） | 未声明文件被放过、空 diff 判 pass、字符串证据被当可复核 |
| `unit.test_staticgate.ShouldGateTest`（3 条） | 阈值为 0/非法时误开闸门；空 diff 进闸门 |
| `integration.test_daemon.test_small_diff_gate_passes_without_starting_reviewer` | 闸门开着却仍然启动 reviewer |
| `...test_small_diff_gate_rejects_undeclared_file` | 改了文件没声明却判 pass |
| `...test_large_diff_still_uses_reviewer` | 超过阈值仍走闸门 |
| `...test_gate_is_off_by_default` | 默认开启，静默跳过审查 |
| `unit.test_dashboard_stats.test_static_reviews_are_counted_separately` | 静态判定被算成 reviewer 产出 |
| `...test_missing_mode_column_counts_zero_not_error` | 旧库缺列时报错 |
| `unit.test_repository.test_migration_from_v5_adds_review_mode` | v5 旧库迁移缺列 |

`AC21` 映射：以上 19 条（含 CLI `stats` 与 `show` 的断言各 1 条并入既有用例）。

### 慢环经验回流后的计数（第八轮）

| 用例 | 防的回归 |
| --- | --- |
| `unit.test_lessons.CollectLessonsTest`（7 条） | 空库造出假经验、按类别聚合错、limit 0 仍注入、样例不按时间倒序、缺列时报错、长样例不截断、多行理由污染提示词 |
| `unit.test_lessons.RenderLessonsTest`（2 条） | 无经验仍占提示词预算 |
| `unit.test_planner.PromptTest.test_prompt_includes_history_lessons` | 段落没进提示词 |
| `...test_prompt_has_no_lessons_section_without_history` | 没经验也出现空标题 |
| `unit.test_planner.PlannerProcessTest.test_lessons_reach_the_prompt` | 经验只传到 `build_plan_prompt`，没到命令行（参数断链） |
| `integration.test_cli.test_lessons_prints_nothing_when_history_is_clean` | 无历史时命令报错 |
| `...test_lessons_shows_rejection_history_grouped_by_category` | 注入内容人看不到，或 `--json` 字段漂移 |

`AC22` 映射：以上 13 条。

### 派发优先级后的计数（第九轮）

| 用例 | 防的回归 |
| --- | --- |
| `unit.test_cards.PriorityTest.test_priority_defaults_to_zero` | 缺省值漂移，老卡被当成高优先级 |
| `...test_priority_is_kept` | 字段在 normalize 时被丢掉 |
| `...test_negative_priority_is_allowed` | 把「排队尾」误判成非法输入 |
| `...test_non_integer_priority_is_rejected` | `true`/`1.5`/`"high"` 被静默转成数字 |
| `unit.test_repository...test_create_cards_records_priority` | 落库丢字段（只在内存里排序） |
| `...test_claim_ready_prefers_higher_priority` | 排序没生效，等于功能没做 |
| `...test_migration_from_v6_adds_priority` | 旧库升级后 `SELECT *` 崩 |
| `integration.test_cli` 的 show 断言 | `priority` 只在 JSON 里有，人看不到 |
| `integration.test_dashboard...list_page` | 看板看不出谁插了队 |

`AC23` 映射：以上 9 条。

### 隔离强度可核对后的计数（第十轮）

| 用例 | 防的回归 |
| --- | --- |
| `unit.test_dashboard_stats.test_unsandboxed_executions_are_counted` | 只数 service、把 bypass 漏掉（安全口径算不出来） |
| `...test_missing_sandbox_column_counts_zero` | 旧库缺列直接 500 |
| `unit.test_repository.test_migration_from_v7_adds_sandbox_columns` | 迁移漏列，`show` 崩 |
| `integration.test_daemon.test_sandbox_modes_are_recorded_per_attempt` | 只记配置不落库，事后无法核对 |
| `integration.test_daemon.test_review_score_records_on_attempt`（补断言） | 执行沙箱与配置不一致 |
| `integration.test_cli` 的 show 断言 | 只有 JSON 里能看到，人看不到 |

`AC24` 映射：以上 6 条。

### 当前基线（HEAD `5185164`）

`PYTHONUTF8=1 PYTHONPATH=tests python3 -m unittest discover -s tests -t .` → `Ran 339 tests in 169.612s`、`OK (skipped=1)`；数据库 schema v8（tasks 有 `priority`，attempts 有 `review_mode` / `review_score` / `exec_sandbox` / `review_sandbox`）。

计数沿革：138（初版）→ 208（P0 之前）→ 235（P0）→ 249/251（对话层与 BITLINK_HOME）→ 256（双轴复审）→ 264（`--project`）→ 280（评分）→ 290（聚合统计）→ 295（三版本号）→ 314（静态闸门）→ 327（慢环）→ 335（优先级）→ 339（隔离强度）。差值为 249→251 的两次统计口径（`ServerTest` 继承重复 4 条已删，另加 BITLINK_HOME 2 条）。

### 浏览器看板后的计数（第十一轮）

| 用例 | 防的回归 |
| --- | --- |
| `unit.test_live.test_snapshot_carries_tasks_and_stats` | 快照漏字段，前端只能显示空看板 |
| `...test_unreadable_data_dir_reports_error_instead_of_failing` | 一个坏项目把整份快照打成 500 |
| `...test_fingerprint_ignores_generated_at_but_sees_task_changes` | 用时间戳判变化，每秒都推；或反过来，任务变了却不推 |
| `unit.test_live.WatcherTest.test_subscriber_gets_current_snapshot_immediately` | 客户端连上后要等下一个变更才有画面 |
| `...test_change_is_broadcast_once_and_quiet_afterwards` | 没有变化也推，或者变了却不推 |
| `...test_unsubscribe_stops_delivery` | 断开连接仍往死队列里灌数据 |
| `...test_slow_subscriber_keeps_latest_snapshot` | 队列满时把最新状态丢了，界面停在旧快照 |
| `unit.test_server.test_board_endpoint_returns_snapshot` | `/api/board` 与 SSE 首帧不一致 |
| `...test_events_stream_starts_with_snapshot` | SSE 只建了连接不发首帧，客户端白屏 |
| `...test_task_detail_requires_known_project` | 缺 `project` 时回 500 而不是 400 |
| `...test_task_detail_reads_project_database` | 详情取不到 attempts，或项目名解析不到 |
| `unit.test_server.StaticSiteTest.test_root_serves_index_without_cache` | index.html 被缓存，改了前端看不到 |
| `...test_assets_are_served_with_long_cache` | 带 hash 的资源不给缓存头，每次全量重下 |
| `...test_unknown_route_falls_back_to_index_but_missing_asset_404s` | 前端路由 404；或缺失资源也回 index，浏览器报 MIME 错 |
| `...test_api_still_wins_over_static` | 静态兜底把 `/api/*` 吃掉 |
| `...test_path_traversal_is_refused` | `/../bitlink/config.py` 能读到源码 |

`AC25` 映射：以上 16 条。

### 当前基线（第十一轮后）

`Ran 356 tests in 162.805s`、`OK (skipped=1)`；数据库 schema v8 不变；前端构建 `pnpm build` 产出 `web/dist`（JS 268 KB / gzip 83 KB，CSS 34 KB / gzip 6 KB）。

### 看板写操作（AC26）的用例映射

全量 `Ran 373 tests in 157.997s` / `OK (skipped=1)`（上一轮 356 → 新增 17）。

| 契约 | 用例 | 防的回归 |
| --- | --- | --- |
| 四个动作各自的前置状态与目标状态 | `tests/unit/test_actions.py::test_actions_target_states_are_known` | 动作表被改坏导致落到非法状态 |
| cancel / retry 清掉 `block_reason` | `test_cancel_clears_block_reason`、`test_retry_clears_block_reason` | 重试后卡还带着上一轮的阻塞原因 |
| approve / reject 的事件带 note / reason | `test_approve_records_event_with_note`、`test_reject_records_event_with_reason` | 人工判断的上下文丢失（慢环回流靠它） |
| 状态不允许时拒绝 | `test_approve_on_ready_is_rejected`、`test_cancel_done_is_rejected` | 绕过状态机硬改 |
| 未知 task / 未知动作 | `test_unknown_task_is_rejected`、`test_unknown_action_is_rejected` | 错误被当成成功 |
| 回环地址免 token 可写 | `test_server.py::test_loopback_write_is_allowed_without_token` | 本地自己被自己的鉴权挡住 |
| 状态不匹配 409、未知动作 400、未知卡 404 | `test_state_mismatch_is_conflict`、`test_unknown_action_is_bad_request`、`test_unknown_task_is_404` | 错误码与 api-docs 不一致 |
| 缺 `project` 400 且不写库 | `test_missing_project_is_rejected_before_writing` | 写操作落到错误的库 |
| 跨机无 token 403 且不写库 | `test_remote_client_without_token_is_forbidden` | 同网段随手打开的浏览器就能改状态 |
| 跨机带 token 200 | `test_remote_client_with_token_is_allowed` | 配了 token 却用不了 |
| 服务端没配 token 时跨机一律 403 | `test_remote_client_is_forbidden_when_server_has_no_token` | 「没配 token」被解释成「不需要 token」 |
| 回环判定本身 | `LoopbackTest::test_loopback_variants` | `::1` / `::ffff:127.0.0.1` / 私网地址判错 |

### 收件箱与前端单测（AC27）的用例映射

前端 `cd web && pnpm test` → `Test Files 2 passed / Tests 15 passed`；后端仍是 `Ran 373 tests` / `OK (skipped=1)`（本轮只改前端，后端计数未变）。

| 契约 | 用例 | 防的回归 |
| --- | --- | --- |
| 只有停下等人的三种状态入选 | `inbox.test.ts::把停下等人判断的三个状态算进来` | 把 `running` 也塞进收件箱，制造假待办 |
| 进行中的状态不入选 | `把进行中的状态排除在外：它们还在自己跑` | 收件箱变成「所有卡」 |
| 复审排最前 | `复审排最前，因为它挡着依赖链` | 排序退化成插入顺序 |
| 同状态按更新时间倒序 | `同状态内按更新时间倒序：刚出的事先看` | 老失败压住刚失败的 |
| 时间缺失/非法不炸 | `时间缺失或非法时不炸，也不抢前面` | 脏数据让整条收件箱消失 |
| 空列表不改入参 | `空列表返回空，不改动入参顺序` | `sort` 就地改数组导致看板顺序错乱 |
| 每种状态都有提示文案 | `asksForAttention::每种待处理状态都给一句说明` | 出现空白提示卡 |
| 动作按钮按状态给 | `ActionBar.test.tsx::复审中的卡给出四个动作`、`待派发的卡只能取消，不能通过`、`已完成的卡没有动作可做` | 按钮和状态机不一致，点了必 409 |
| 打回必填原因 | `打回必须填原因：确认按钮先禁用，填了才能提交` | 空原因打回，慢环回流失去输入 |
| 取消二次确认 | `取消要点两次，第一次不发请求` | 误点取消不可恢复 |
| 服务端拒绝如实显示 | `服务端拒绝时把 detail 原样显示，不当成功` | 界面显示成功但库里没变 |

### 界面整页化后的计数（第十二轮，AC28–AC32）

`PYTHONUTF8=1 PYTHONPATH=tests python3 -m unittest discover -s tests -t .` → `Ran 378 tests in 169.330s`、`OK (skipped=1)`（本块新增 5 条：`test_dashboard_stats.TaskEventsTest` 3 + `test_server` events 2）。前端 `cd web && npx vitest run` → 2 文件 15 条通过（本轮未新增前端用例，行为由 headless 截图核对）；`npx tsc -b` 0 错误、`npx vite build --outDir dist` 通过。

计数沿革续：339（隔离强度）→ 373（浏览器看板 +17 / 写操作 +17）→ 378（事件流 +5）。

### 事件流与界面（AC28–AC32）的用例映射

| 要守的行为 | 用例 | 做不到会怎样 |
| --- | --- | --- |
| 不存在的卡回 404 而非空事件 | `TaskEventsTest::test_missing_task_returns_none`、`ServerTest::test_task_events_returns_ordered_history`（尾断言 404） | 「卡不存在」和「卡没事件」在界面上都显示「暂无动态」 |
| 事件按 old→new、payload 解码 | `TaskEventsTest::test_events_are_ordered_and_payload_decoded`、`ServerTest::test_task_events_returns_ordered_history` | 动态倒序、payload 显示成 JSON 字符串 |
| payload 解不出不崩 | `TaskEventsTest::test_undecodable_payload_returned_as_raw` | 一条脏事件让整卡动态空白 |
| 缺 project 不猜、不写 | `ServerTest::test_task_events_requires_known_project`（400） | 事件跨项目串读 |

界面（三区壳 / 主题 / 空列折叠 / 拖拽只取消 / 命令面板 / 整页详情 / 收件箱三 tab）本轮无自动化用例，以 headless Chrome 逐页截图核对：看板（浅 + 暗）、整页详情（动态 tab）、收件箱、统计页四类截图均与设计一致；`?view=` 与 `?task=&project=` 深链实测可直达。后续若要回归稳定，可补最小 jsdom 用例（如「0 张卡的列进折叠面板」「拖到非取消列只弹提示」）。

### 对话页（第十六轮，AC33）

| 用例 | 断言 |
|---|---|
| test_chat::BuildCommandTest::test_first_turn_omits_session_id | 首轮 argv 无 `--session-id`、末位是用户文本 |
| test_chat::BuildCommandTest::test_later_turn_passes_session_id | 后续轮带上一轮 session id |
| test_chat::BuildCommandTest::test_patch_carries_provider_and_model | patch 含 provider/model/agent-default-model |
| test_chat::BuildCommandTest::test_approval_policy_from_config | approval_policy 来自配置 |
| test_chat::RunTurnTest::test_events_are_forwarded_and_session_captured | 事件按序透传、session 回填 |
| test_chat::RunTurnTest::test_missing_final_emits_error | 无 final 时 emit error |
| test_chat::RunTurnTest::test_spawn_failure_emits_error | Popen 失败 emit error 且不崩 |
| test_server::ChatApiTest::test_missing_text_rejected | 空文本 400 |
| test_server::ChatApiTest::test_missing_project_rejected | 无法识别项目 400 |
| test_server::ChatApiTest::test_streams_events_and_stores_session | SSE 事件顺序 + 第二轮带 session |
| test_server::ChatApiTest::test_run_turn_exception_becomes_error_event | run_turn 抛异常 → error 事件 |

后端全量：`Ran 389 tests / OK (skipped=1)`（原 378，+11）。前端 `tsc -b` 0 错误、`vitest` 15 条通过、`vite build` 通过。
真实点击验证（headless Chrome CDP，1440×900）：点 rail「对话」→ `?view=chat`；输入并回车 → 流式出现工具卡「完成 查找文件」「完成 运行命令」+ 助手文本；点开工具卡见完整命令与输出；浅色/暗色两套截图均正确。截图 `D:/tmp/ui5/chat-page.png`、`chat-expand.png`、`chat-dark.png`。

## 视觉重做后的计数（第十七轮，AC34）

- 后端：`Ran 405 tests / OK (skipped=1)`（视觉重做不动后端逻辑；相较 AC33 的 389 条，增量为 composer 四项的 chat/upload/options 单测）。
- 前端：`vitest run` 2 文件 15 条通过；`tsc -b` 0 错误；`vite build --outDir dist` 成功。
- 端到端：headless Chrome（CDP）真实点击图标轨四页（看板/收件箱/对话/统计/设置），`?view=` 正确切换且内容区确实换页；浅色与系统暗色各截一轮；对话页实发一条消息，过程卡「处理完成 · 1 步 / 完成 查找文件 bitlink/**/*.py」渲染正确。

## 工作区连续性与可访问性（第十八轮，AC35）

| 要守的行为 | 自动化/实测 | 结果 |
| --- | --- | --- |
| 详情中点 Rail 真正离开详情 | `web/src/App.test.tsx` + CDP 点击 | passed，URL/内容/composer 一致 |
| 切页保留项目对话草稿 | `web/src/App.test.tsx` 状态化 Chat mock + CDP | passed，草稿原样保留 |
| 空 cancelled 列可首次拖拽取消 | `web/src/components/Board.test.tsx` drop | passed，调用 `runAction("cancel")` |
| 不展示无处理器入口 | Board 测试查询「更多/新建」 | passed |
| Markdown 结构与安全边界 | `web/src/components/Markdown.test.tsx` 4 条 | passed，代码/列表/粗体/链接正确，HTML 与 `javascript:` 不生成节点 |
| 搜索焦点圈定与恢复 | CDP 真实键盘 Tab/Escape | passed，`aria-modal=true`，关闭后回搜索按钮 |
| 375/768/1280 响应式 | CDP 布局与宽度断言 | passed，整页 `scrollWidth <= clientWidth`，手机抽屉可用、详情上下排列 |
| 真实 agent Markdown | 可见 composer 实发，等待流结束并查询 strong/code/li | passed，得到「验证通过」、列表甲/乙、`print("ok")`；截图 `D:/tmp/ui7/chat-markdown-e2e.png` |

- 前端：`npx tsc -b` 0 错误；`npx vitest run` → 5 文件 23 条通过；`npx vite build --outDir dist` → `index-C2yeHX1G.css 36.54kB`、`index-CTz2WrBy.js 315.79kB`。
- 后端：`Ran 405 tests in 172.924s / OK (skipped=1)`，本轮未改后端。
- 视觉核对：`D:/tmp/ui7/chat-1280-light.png`、`chat-375-light.png`、`detail-375-light.png`、`chat-1280-dark.png`、`chat-markdown-e2e.png`；DeepSeek 令牌、自然换行和上下布局均符合设计。
- 测试说明：第一次真实 agent 使用多行「严格只回复」提示时模型答非所问，未计为通过；改成单行明确格式指令后完成上述 DOM 断言。这区分了模型提示遵循与前端渲染，不把失败结果算作渲染成功。

## AC36 停止生成验收（2026-11-29）

| 验收点 | 覆盖 |
|---|---|
| 指定 turn 停止、未知 turn 不误杀 | `test_chat.StopTurnTest`：BlockingProc 线程内运行，stop_turn 设置取消并终止进程；未知 id 返回 False |
| 客户端断开不留孤儿 | emit 抛 `RuntimeError("client disconnected")`，断言 terminate 已调用且异常继续抛 |
| 路由与写权限 | `/api/chat/stop` 成功、404、空 turn 400；`/api/chat` 透传 turn_id |
| 前端取消态与可继续发送 | 新增 Chat.test：两个请求 turn_id 相同，运行工具/消息变 cancelled，停止按钮消失，输入新草稿后发送可用 |
| 真实进程与视觉 | CDP 启动 `Start-Sleep -Seconds 60`，真实点击停止；工具卡「停止」、过程卡「已停止 · 1 步未完成」、消息「已停止生成」；排除检查器自身后无匹配残留进程 |

实测：后端 `Ran 411 tests in 173.493s / OK (skipped=1)`；前端 `npx vitest run` 6 文件 24 条通过，`npx tsc -b` 与 `npx vite build --outDir dist` 成功。E2E 输出 `cancelled=true`、`stoppedTool=true`、`runningTool=false`、`stopButton=false`、`exceptions=[]`；截图 `D:/tmp/ui8/chat-stop-running.png` 与 `chat-stop-cancelled.png` 已目视核对。

## AC37 刷新连续性验收（第二十轮，2026-11-29）

### 用例映射

`web/src/components/Chat.persistence.test.tsx`，8 条：

| 验收点 | 用例 | 防的回归 |
| --- | --- | --- |
| 按项目恢复消息与草稿 | `按项目恢复已完成消息和草稿，并继续保存修改` | 刷新后丢失上下文，或草稿保存不到 localStorage |
| 未完成输出恢复为「中断」 | `刷新前未完成的输出恢复为中断，而不是成功或已停止` | 把半截回答伪装成成功，或误显示为「已停止」 |
| pagehide 停止当前轮次 | `pagehide 用 sendBeacon 停止当前 turn` | 关页/刷新时只断前端读取，agent 继续跑 |
| 刷新只停本标签页轮次 | `刷新恢复时只停止本标签页记录的活动轮次` | 恢复时不去停旧轮次，或停错轮次 |
| 跨标签页不误停 | `其它标签页没有本标签页的活动轮次，不会误停别人的 turn` | 新标签页把别的标签页正在跑的 turn 停掉 |
| 看板快照不误停 | `看板快照换新对象时不会误停本标签页正在生成的轮次` | SSE 快照换新 project 对象，mount effect 把正在生成的轮次停掉 |
| 超长输出截断 | `超长工具输出写入历史记录时截断，避免撑爆存储配额` | 大输出撑爆 localStorage，后续写入全失败 |
| 流异常保留轮次记录 | `流异常中断时保留轮次记录，交给下次加载停止` | `finally` 先清 key，pagehide/恢复都找不到 turn_id |

### 计数与构建

- 前端：`cd web && pnpm test` → `7 passed` 文件、`32 passed` 条；`pnpm build`（`tsc -b` + `vite build`）通过。
- 后端：未改，回归 `Ran 411 tests in 172s / OK (skipped=1)`。

### 真实浏览器验收

| 检查 | 结果 |
| --- | --- |
| 刷新触发停止请求 | netwatch 捕获 `POST /api/chat/stop`，body `{"project":"C:\\Users\\Solitaryoas\\AppData\\Local\\BitLink\\6ecae993f44f","turn_id":"m1795946657212-1"}`，响应 `200` |
| 刷新后界面 | `D:/tmp/ui9/r20b-after-refresh.png`：过程卡「已中断 · 1 步未完成」、工具行「中断 运行命令」、消息「页面刷新，输出未完整接收」、发送按钮可用 |
| 进程清理 | 排除检查器自身后，无 `powershell.exe Start-Sleep -Seconds 60`、无 `cmd.exe *BitLink*_chat*` 残留 |
| 存储清理 | 刷新后该 turn 的 sessionStorage key 已删除 |
| 运行态对照 | `D:/tmp/ui9/r20b-before-refresh.png` 显示「正在处理 · 1 步 / 正在 运行命令 Start-Sleep -Seconds 60 / 停止生成」 |

说明：早前 `r20-before-refresh.png` / `r20-after-refresh.png` 暴露了停止请求根本没发出的时序 bug，已修复并用 r20b 重新跑通；旧截图只作为问题证据，不作为最终验收。

## AC38 daemon 非阻塞派发验收（第二十一轮，2026-11-29）

### 用例映射

`tests/integration/test_daemon.py`：

| 验收点 | 用例 | 防的回归 |
| --- | --- | --- |
| `tick` 不等执行 | `test_tick_returns_without_waiting_for_execution` | `tick()` 内部等 `future.result()`，单卡执行期间主循环停摆 |
| 慢卡期间新卡启动 | `test_new_ready_card_starts_while_another_is_running` | 有空闲槽但新 ready 卡必须等上一批任务跑完 |
| 提交窗口中断 | `test_interrupt_during_submit_still_stops_and_terminates_children`（既有） | 提交阶段被中断导致子进程泄漏或池关闭一直等 |
| 并发上限 | `test_concurrency_limit_serializes_tasks`（既有） | tick 异步化后并发超过 `concurrency` |

关键断言：`test_tick_returns_without_waiting_for_execution` 中 executor 的 `release` 仍阻塞时，`tick_done.wait(1)` 必须为真；`test_new_ready_card_starts_while_another_is_running` 中 A 的 `on_run` 阻塞时，B 的 `b_started.wait(2)` 必须为真，释放后轮询等到 A/B 都为 `done`。

### 计数与构建

- `PYTHONUTF8=1 PYTHONPATH=tests python3 -m unittest tests.integration.test_daemon` → `Ran 47 tests in 56.411s / OK`（47 = 原 45 + 新 2）。
- 全仓后端：`Ran 413 tests in 176.326s / OK (skipped=1)`。
- 前端未改，回归 `cd web && pnpm test` → 7 文件 32 条通过（2026-11-29 18:25）；`tsc -b` / `vite build` 不受影响。

### 真实调度验证

| 检查 | 结果 |
| --- | --- |
| `tick` 返回时机 | FakeExecutor 的 `on_run` 仍阻塞在 `release.wait(5)` 时，`tick_done.wait(1)` 已返回真 |
| 慢卡期间新卡 | A 卡 `a_started` 置位后创建 B，`b_started.wait(2)` 为真；`release_a.set()` 后 A/B 均 `status=done` |
| 收尾 | daemon 集成 47 条全过；stop 路径 `_drain_futures` 有界等待，不遗留 running/review |

## AC39 会话可视化验收（2026-11-29）

### 用例映射

| 验收点 | 用例 | 防的回归 |
| --- | --- | --- |
| 两类会话来源隔离 | `tests/unit/test_sessions.py::test_conversation_source_is_separated` | 对话页 dsh 会话被中枢 router 当成 codex 会话 resume |
| 活跃轮次可见 | `test_active_chat_turn_marks_conversation_active` | 页面只能看到历史会话，看不到正在生成的轮次 |
| 运行中执行会话 | `test_live_execution_session_read_from_events_jsonl` | 必须等子进程结束才能显示 exec session id |
| 最近双会话 | `test_recent_execution_carries_both_sessions` | review session 被丢掉，或耗时算错 |
| 坏项目容错 | `test_broken_project_reports_error_without_failing` | 一个项目库读不了导致整页失败 |
| 临时项目过滤与坏 label | `test_conversations_outside_project_list_are_hidden` | 点开已删除项目；旧库乱码 label 直接展示 |
| HTTP 聚合端点 | `tests/unit/test_server.py::test_sessions_endpoint_returns_snapshot` | `/api/sessions` 字段缺失 |
| 重启后常驻会话恢复 | `tests/unit/test_server.py::test_chat_sessions_are_restored_from_hub` | 服务重启后 dsh 上下文丢失 |
| 前端三段展示 | `web/src/components/Sessions.test.tsx` | 常驻会话/当前执行/最近执行任一段不渲染 |

### 计数与构建

- 后端：`PYTHONUTF8=1 PYTHONPATH=".;tests" python3 -m unittest discover -s tests -t .` → `Ran 421 tests in 186.187s / OK (skipped=1)`。
- 前端：`cd web && pnpm test -- --run` → `8 passed` 文件、`33 passed` 条；`pnpm build`（`tsc -b` + `vite build`）成功，产物 `dist/assets/index-CzolrIdw.js 332.38kB`。
- 实测：`GET http://127.0.0.1:8799/api/sessions` 返回 `generated_at`、`queue={done:6,failed:2}`、`conversations=2`、`executions=0`、`recent=11`、`errors=[]`。

## AC40 对话页派发任务验收（2026-11-29）

### 用例映射

| 验收点 | 用例 | 防的回归 |
| --- | --- | --- |
| 共用建卡入口 | `tests/unit/test_router.py::DispatchTaskTest::test_dispatch_task_creates_cards_without_router_message` | 对话页与 `/say` 各写一套 planner/建卡逻辑，行为漂移 |
| dispatch 不启动 dsh | `tests/unit/test_server.py::test_dispatch_mode_streams_cards_without_starting_chat_turn` | 派发模式误跑 agent，或 `cards` 事件缺失 |
| planner 异常回传 | `test_dispatch_mode_reports_planner_error_as_event` | 拆卡失败时连接悬挂或静默 |
| 非法 mode | `test_chat_rejects_unknown_mode` | 未知模式被静默当成 chat |
| 前端卡片渲染与 daemon 提示 | `web/src/components/Chat.test.tsx::Chat 派发任务::以 dispatch 模式把 cards 事件渲染成任务卡，并提示另开 daemon` | 卡片不渲染、提示缺失、请求没带 `mode=dispatch` |

### 计数与构建

- 后端：`PYTHONUTF8=1 PYTHONPATH=".;tests" python3 -m unittest discover -s tests -t .` → `Ran 425 tests in 193.226s / OK (skipped=1)`。
- 前端：`cd web && pnpm test -- --run` → `8 passed` 文件、`34 passed` 条；`pnpm build`（`tsc -b` + `vite build`）成功。

## AC41 数据库迁移修复与真实库迁移（2026-11-29）

### 用例映射

| 验收点 | 用例 | 防的回归 |
| --- | --- | --- |
| v7 先补 priority、v8 后补 sandbox | `test_migration_from_v6_adds_priority`、`test_migration_from_v7_adds_sandbox_columns` | 迁移顺序写反、旧库缺列 |
| 版本号已到 8 但缺列仍能修复 | `tests/unit/test_repository.py::RepositoryTest::test_migration_repairs_v8_database_missing_priority` | 历史坏库永远报 `no column named priority` |
| 真实库迁移不丢卡 | `PRAGMA integrity_check` + `SELECT COUNT(*) FROM tasks` | 迁移过程损坏数据库 |

### 实测结果

- 真实库 `C:\Users\Solitaryoas\AppData\Local\BitLink\6ecae993f44f\bitlink.db`：迁移前 `schema_version=6`，迁移后 `schema_version=8`，`tasks.priority` 与 `attempts.exec_sandbox/review_sandbox` 均已存在，`integrity_check=ok`，8 张卡全部保留（8 张 done）。
- 备份：`bitlink.db.bak-20261129-224415`（同目录）。
- 全量后端：`Ran 426 tests in 181.524s / OK (skipped=1)`。

## AC42 常驻调度 Manager 验收（2026-11-30）

### 用例映射

| 验收点 | 用例 | 防的回归 |
| --- | --- | --- |
| 扫描项目并为每个项目启动 daemon | `tests/unit/test_manager.py::ManagerTest::test_poll_once_starts_daemon_and_writes_running_state` | manager 只写状态、不真正守护 daemon |
| daemon 异常退出按上限重启并停止 | `test_dead_daemon_restarts_then_gives_up` | 无限重启或失败后静默 |
| 无状态时安全降级 | `test_status_snapshot_without_state_is_stopped` | 没跑 manager 时 `/api/sessions` 报错 |
| 停止时回收所有 daemon | `test_stop_stops_managed_daemon` | 退出后残留子线程/进程 |
| 会话页「调度会话」展示 | `web/src/components/Sessions.test.tsx` | 前端不显示 manager 状态与事件 |
| CLI 入口 | `python3 -m bitlink manager --help` | 命令未注册 |

### 设计边界

- Manager 是确定性代码巡检，不调用模型：只负责扫描、启动/守护 daemon、记录快照与事件；任务分发、并发上限、优先级排序、依赖门控和失败重试仍由 `Daemon` 的既有规则执行。
- 每项目仍有一个 `Daemon` 和独立 `daemon.lock`；manager 不绕过锁，也不会与手动 `bitlink daemon` 双跑（检测到 `AlreadyRunning` 会标为 `external` 并保留 60 秒重试间隔）。

### 计数与构建

- 后端：`PYTHONUTF8=1 PYTHONPATH=".;tests" python3 -m unittest discover -s tests -t .` → `Ran 431 tests in 176.547s / OK (skipped=1)`。
- 前端：`cd web && pnpm test -- --run` → `8 passed` 文件、`34 passed` 条；`pnpm build`（`tsc -b` + `vite build`）成功，产物 `web/dist/assets/index-D4-sjMKC.js`（339.33 kB）、`index-90S6c9gK.css`（38.62 kB）。

## AC43 常驻会话消息队列（2026-11-30）

### 用例映射

| 目标 | 用例 | 回归点 |
| --- | --- | --- |
| 当前回答未结束时继续发送，消息进入队列 | `web/src/components/Chat.test.tsx::Chat 消息队列::当前回答未结束时发送的消息进入队列，等回答完成后再按顺序发送` | 首轮流未关闭时 `/api/chat` 只调用 1 次；第二条用户消息显示「排队中」，队列提示「队列中 1 条」 |
| 当前回答完成后按发送顺序自动发送 | 同上 | 关闭首轮流后自动发出第二条，`payloads[1].text` 为「第二条」，第二条助手内容正常渲染，排队标记消失 |

### 实现边界

- 队列在对话页前端按项目维护：发送时冻结当时的模式、模型、权限与附件；当前轮次结束后按 FIFO 依次调用 `/api/chat`，不会并发向同一 dsh 会话发起两个轮次。
- 队列随消息一起写入 `bitlink.chat.v1:<data_dir>` localStorage；刷新后先按既有逻辑停止旧轮次，再继续处理队列；`busy` 不再阻止输入和发送，输入框保持可用。
- 本次未改变后端 `/api/chat` 协议；后端仍以 SSE 逐事件返回，前端通过 `assistant message id` 更新当前轮次，避免队列中后续用户消息导致流式文本写错气泡。

### 计数与构建

- 前端：`cd web && pnpm test -- --run` → `8 passed` 文件、`35 passed` 条（新增 1 条队列用例）；`pnpm build`（`tsc -b` + `vite build`）成功，产物 `web/dist/assets/index-C2NysuLy.js`（341.35 kB）、`index-90S6c9gK.css`（38.62 kB）。

## AC44 任务流水线与详情实时日志（2026-11-30）

### 用例映射

| 目标 | 用例 | 回归点 |
| --- | --- | --- |
| 日志解析：条目配对、进行中、退出码、截断 | `tests/unit/test_pipeline.py::ReadLogTest`（7 条） | `item.started` / `item.completed` 按 `item.id` 配对；PowerShell `-Command` 包装被剥掉；只保留最近 200 条并标 `truncated`；文件不存在返回 `None` |
| 五个阶段的状态判定 | `tests/unit/test_pipeline.py::BuildTest`（7 条） | ready 卡停在排队；running 卡执行进行中且带 `in_progress`；复审进行中时提交仍是 `pending` 而不是 `skipped`；执行失败后复审、提交 `skipped`；静态闸门直接到提交；blocked 卡停在排队并带 `block_reason`；已取消全 `skipped` |
| 重试卡按最新一次尝试判定 | `tests/unit/test_pipeline.py::LoadTest` | `attempt_no=2`；排队结束时间取 `attempts.started_at`，不被第一次 `claimed` 事件带偏 |
| 详情与实时快照带流水线 | `tests/unit/test_server.py::test_task_detail_includes_pipeline`、`::test_task_live_returns_task_events_and_pipeline_together` | `/live` 一次返回 `task`、`events`、`pipeline`、`generated_at`；完整版带 `activity.log` 与进行中的条目 |
| 实时快照的错误码 | `tests/unit/test_server.py::test_task_live_requires_known_project_and_known_task` | 缺 `project` 回 400 `project.required`；卡不存在回 404 `tasks.not_found` |
| 看板与会话页只给执行中的卡带精简流水线 | `tests/unit/test_server.py::test_running_card_carries_compact_pipeline_in_board_and_sessions` | 卡片上有 `current=exec` 与 `in_progress`，但没有整份日志 |
| 流水线各状态的画法 | `web/src/components/Pipeline.test.tsx::PipelineFlow`（3 条） | 五个阶段各带可读状态；进行中的节点带 `bl-pulse`；失败 `×`、不经过为虚线；精简视图不显示用时；无数据时不画 |
| 执行日志列表 | `web/src/components/Pipeline.test.tsx::ActivityFeed`（3 条） | 命令 / 改动 / 回复按时间排列；进行中的条目带「实时」与高亮；非零退出码显示 `exit N`；复审阶段标题切换；空日志有占位说明 |
| 卡片与会话页的精简流水线 | `web/src/components/Pipeline.test.tsx::TaskCard 流水线`、`web/src/components/Sessions.test.tsx::正在执行的卡带上流水线` | 执行中的卡显示当前阶段与动作，未入队的卡不画 |
| 详情实时更新 | `web/src/components/TaskDetail.test.tsx`（2 条） | 打开即显示流水线、当前动作与日志；卡片跑完后不刷新页面，下一个轮询周期内流水线、状态、事件一起变化；`/live` 不可用时退回一次性详情并显示「实时更新不可用」 |

### 实现边界

- `bitlink/pipeline.py` 只读：全部结论来自 `tasks` / `attempts` / `events` 表与 `attempts/<task>/<n>/` 下已有文件的时间，不写库、不改 daemon。
- 看板快照（`/api/board`、`/api/sessions`）只给 `running` / `review` 的卡附精简流水线，且去掉阶段用时与日志条目，避免快照体积随日志增长。
- 详情页用 `/api/tasks/<id>/live` 轮询：执行 / 复审中 1.5 秒，其余 6 秒；失败时放慢到 5 秒并标记离线。打开时的一次性详情与事件仍保留，作为第一帧与旧后端的兜底。
- 日志只保留最近 200 条、单文件最多读 8 MB、每条文本截到 400 字；超出部分界面标注「只显示最近 200 条」。

### 计数与构建

- 后端：`PYTHONUTF8=1 PYTHONPATH=".;tests" python3 -m unittest discover -s tests -t .` → `Ran 446 tests in 187.992s`、`OK (skipped=1)`（新增 `test_pipeline.py` 11 条、`test_server.py` 4 条）。
- 前端：`cd web && pnpm test -- --run` → `10 passed` 文件、`46 passed` 条（新增 `Pipeline.test.tsx` 8 条、`TaskDetail.test.tsx` 2 条、`Sessions.test.tsx` 1 条）；`pnpm build` 成功，产物 `web/dist/assets/index-Co7BTOQQ.js`（352.23 kB）、`index-DS1CSOIG.css`（40.99 kB）。
- 真实库冒烟（8788）：`/api/board` 12 张卡；`/live` 对已完成的 `0e0fdd8a` 返回 90 条日志、3 条状态事件（`claimed` / `approve` / `done_transition_missed`）。

## AC45 对话页与全站视觉切到 Claude 卡（2026-11-30）

视觉改动，不动后端与对话逻辑。令牌层由 DeepSeek 卡换成 dsh-claude-style 的 Claude 卡（accent #d97757、暖灰、浅画布 #ffffff / 深画布 #191919），其余页面靠令牌联动换色。

### 改动点

- `web/src/index.css` 重写令牌：surface / panel / edge / ink / accent / hover / bubble / code / focus-ring / link 全套浅暗两色；新增 `.bl-enter`、`.bl-dots`、`.bl-shimmer-text`、`.bl-open`、`.bl-composer-seat`、`.bl-composer`，`prefers-reduced-motion` 下动效归零。
- 对话页：空态改为 serif 问候 + 品牌标 + 垂直居中的 composer；消息列宽 760px；等待行带三点 loader 与回合时钟；过程卡跑完默认收起、进行中展开，行高 36px、行间 0.5px 分隔；composer 底部托盘改为 pill 分段组 + 模型 / 权限 / 目录；输入框上方叠 48px 渐变带。
- 壳层：图标轨、项目侧栏、徽章去掉暗色下的 accent hack，选中态改 hover-plate 洗色；主按钮 focus 描边改 focus-ring；markdown 链接改中性蓝。
- 测试：`Chat.persistence.test.tsx` 的「刷新前未完成的输出恢复为中断」改为先展开过程卡再断言行可见（过程卡默认收起后行不在首屏）。

### 计数与视觉核对

- `cd web && npx tsc -b` → 0 错；`npx vitest run` → `10 passed` 文件、`46 passed` 条（含 AC43 的对话队列用例与 AC44 的流水线用例）；`npx vite build --outDir dist` 成功。
- headless Chrome + CDP 对 8788 逐页截图：看板、对话空态、对话有消息、过程卡展开、手机宽 390、任务详情、会话页，浅暗两色各一张，共 14 张。截图脚本与产物放在仓库外的 `%LOCALAPPDATA%\Temp\bl-ui-shots\`，不进仓库。

## AC46 多指挥会话与执行流水线侧边栏（2026-11-30）

按项目开多条指挥会话（各自独立 dsh 上下文），并在看板右侧加「执行流水线」侧边栏，显示当前项目有几张卡在跑、每张卡走到哪一步、由哪个 agent/模型在处理该步。

### 改动点

- `bitlink/hub.py`：`conversations` 表加 `conversation_id` 列（旧库自动补列默认 `""`）；`upsert_conversation` 写入并按 `ON CONFLICT` 更新；`list_conversations` 返回 `conversation_id`。
- `bitlink/server.py`：`/api/chat`、`/api/chat/stop` 接受可选 `conversation_id`；会话缓存键改为 `(conversation_key(cwd), conversation_id)`；重启恢复按 `(项目, 会话)` 分别恢复；非字符串 `conversation_id` 返回 400。
- `bitlink/pipeline.py`：每阶段附 `agent` / `model`（读 `config.json` 的 `exec.model` / `review.model`；静态闸门与确定性步骤 `model=null`），看板/session 的精简 pipeline 也保留。
- 前端：新增 `web/src/components/ChatWorkspace.tsx`（会话下拉切换、新建、重命名、删除，按 (项目, 会话) 分键持久化，默认会话向后兼容）；`web/src/components/PipelineSidebar.tsx`（在跑卡数 + 每卡 compact 流水线 + 当前阶段与 agent/模型 + 正在做什么）；`Chat.tsx` 接受 `conversationId` 并在 `/api/chat`、`/api/chat/stop`、pagehide stop 带上；`App.tsx` 用 `ChatWorkspace` 替换单 `Chat` 并在看板右侧挂 `PipelineSidebar`（`lg` 及以上可见）；`lib/api.ts` 的 `PipelineStage` 加 `agent?` / `model?`。

### 用例映射

- 后端：`test_pipeline.py` 新增 `test_stages_carry_agent_and_model_from_config`、`test_static_gate_review_has_no_model`、`test_missing_config_leaves_llm_model_none`；`test_server.py` 新增 `test_chat_sessions_restore_per_conversation`、`test_conversations_keep_separate_sessions`、`test_chat_rejects_non_string_conversation_id`，并把恢复测试改成 `(项目, "")` 的 tuple 键。
- 前端：新增 `ChatWorkspace.test.tsx` 4 条（新建/切换/重命名/删除会话、默认会话不可删、各自渲染独立 Chat）、`PipelineSidebar.test.tsx` 3 条（只列执行中/复审中的卡并显示数量、当前阶段与 agent/模型、空态）。

### 计数与构建

- 后端：`PYTHONUTF8=1 PYTHONPATH=".;tests" python3 -m unittest discover -s tests -t .` → `Ran 452 tests in 188.861s`、`OK (skipped=1)`。
- 前端：`cd web && pnpm test -- --run` → `12 passed` 文件、`53 passed` 条；`pnpm build` 成功，产物 `web/dist/assets/index-Cb3J8uHT.js`（359.81 kB）、`index-2y9qztd8.css`（41.97 kB）。
- 真实库冒烟（8788 重启后）：`/api/board` 两项目（yindesk-blog 4 卡、BitLink 12 卡，暂无 running/review）；`/api/tasks/0e0fdd8a…` 返回五阶段且每阶段带 `agent`（调度器 / git worktree / Codex / Codex 复审 / git），`model=null`（未显式配置）；`/api/tasks/0e0fdd8a…/live` 返回 `{events, pipeline, project, task, generated_at}`；`POST /api/chat` 带非字符串 `conversation_id` 返回 400。

---

## AC47 会话移入项目侧栏（2026-11-30）

### 需求
用户要求把「指挥会话」清单从对话页顶部下拉移到**每个项目的侧栏列表里**，整体交互参考 codex / 正经 agent（克制、沉浸、少 chrome）。参考 `frontend-skill`：布局优先于卡片、单一 accent、少 chrome。

### 改动点

- `web/src/components/conversations.ts`（新增）：会话清单读写（`ConversationMeta`、`conversationsKey` / `loadConversations` / `saveConversations` / `titleFromText` / `newConversationMeta`），localStorage 键 `bitlink.convs.v1:<data_dir>` 与 active 键 `bitlink.conv.active.v1:<data_dir>`，默认会话 id `""` 向后兼容。
- `web/src/components/Sidebar.tsx`：项目行改为「点项目名选中并展开 / 收起」，展开后在该项目下面列出其指挥会话（缩进 + 左侧细线）；项目行右侧 hover 出现 ＋ 新建会话；会话行 hover 出现重命名/删除，双击重命名；删除时清理该会话的 messages/turn 存储。
- `web/src/components/ChatWorkspace.tsx`：精简为「当前项目 + 当前会话」的对话本体，订阅 `bitlink:conversations` 与 `storage` 事件读取当前 active 会话并渲染 `<Chat key conversationId>`，首条消息自动给占位标题命名。
- `web/src/App.tsx`：`expandedPath` / `convTick` 状态；侧栏传入 `expandedPath`、`onToggleExpand`、`activeConvId`、`onSelectConversation`（点会话即切项目、进对话页、展开该项目）、`onConversationsChange`；`selectProject` 同时展开项目。

### 用例映射

- 前端：`ChatWorkspace.test.tsx` 重写 4 条（默认会话渲染、跟随 active 会话、收到 `bitlink:conversations` 后切换、命名规则不覆盖用户命名）；新增 `Sidebar.test.tsx` 3 条（展开项目列出**全部已创建会话**并显示总数「指挥会话 · N」、当前会话带标记、点 ＋ 新建会话会写入并选中；未展开不显示会话列表）。

### 计数与构建

- 前端：`cd web && pnpm test -- --run` → `13 passed` 文件、`56 passed` 条；`pnpm build` 成功，产物 `web/dist/assets/index-CDn3uWJi.js`（365.81 kB）、`index-CzsBZM7V.css`（42.57 kB）。
- 后端全量未改动（本轮仅前端），此前 `Ran 452 tests ... OK (skipped=1)` 仍成立。

## AC48 侧栏文件夹式项目 + 指挥/执行会话两段（2026-11-30）

### 需求
用户要求侧栏：① 项目做成文件夹式，点开展开、再点收起（默认收起）；② 会话按两个工作区分段——「指挥会话工作区」与「执行会话工作区」；指挥会话按最近使用时间倒序、默认会话始终排最前。

### 改动点

- `web/src/components/Sidebar.tsx`：项目行加旋转箭头（`aria-expanded`）与文件夹图标，文件夹式展开/收起；展开后在项目下用两个分段按钮切换「指挥会话 / 执行会话」（各带数量）；指挥会话由 `chatConvs()` 排序——默认会话 `id=""` 恒在最前，其余按 `lastUsedAt` 倒序；执行会话来自 `execSessions` prop，项点开后经 `onOpenTask(projectPath, taskId)` 打开任务详情；导出 `ExecSession` 接口（含 `kind`/`attemptNo`）。
- `web/src/components/execSessions.ts`（新增，改为服务端 recent 版）：`buildExecSessions(recent, projectPath)` 直接消费 `/api/sessions` 的 `recent`（服务端已按尝试聚合、最近在前），按 `task_id` 去重、可按项目过滤，产出 `ExecSession[]`。
- `web/src/lib/api.ts`：`Attempt` 补 `exec_session_id`/`review_session_id`（后端 `task_detail` 用 `SELECT *` 本就带，仅类型缺失）；新增 `TaskDetailPayload`、`useTaskDetails`，并把 `useTaskDetail` 主体抽成 `useTaskDetailFetch` 复用。
- `web/src/App.tsx`：接入 `useSessions(5000)`，`buildExecSessions(sessions.recent, expandedPath)` 按当前展开项目过滤后传给两处 `<Sidebar>`；新增 `onOpenTask` → `openSessionTask`。

### 用例映射
- 前端 `Sidebar.test.tsx` 扩为 7 条：未展开不显示会话；`aria-expanded` 反映开合；默认会话置顶且其余按最近使用倒序；当前会话标记；＋ 新建写入并选中；切到执行会话分类后列出并可 `onOpenTask`；执行会话空态。

### 计数与构建
- 前端：`cd web && pnpm test -- --run` → `13 passed` 文件、`60 passed` 条；`pnpm build` 成功，产物 `web/dist/assets/index-BDikyejN.js`（368.62 kB）、`index-CyAcWtvz.css`（42.77 kB）。
- 后端本轮未改（`Ran 452 tests ... OK (skipped=1)` 仍成立）。
