<!-- devflow-template: knowledge-report@1.0 -->
# 知识沉淀报告

## 事实

本机环境（2026-11-25 实测）：Python 3.14.0 / SQLite 3.50.4 / git 2.56.1.windows.1 / codex-cli 0.163.0-alpha.11.2。`python` 命中 Windows Store 占位程序（退出码 9009），所有命令与文档统一写 `python3`。

测试收敛过程：77 → 98 → 111（change-report 记数）/ 112（审查实跑）→ 119 条，全部标准库 `unittest`，零第三方依赖。111 与 112 的差异是 change-report 少记一条，实跑以 112 为准——报告里的计数不能当证据，以命令输出为准。

三轮审查都在「测试全绿」的提交上开始：前两轮各找出 2 条 P1 + 6 条 P2 被打回，第三轮 0 P1 + 4 条 P2 放行。4 条 P1 全部属于「测试通过但行为错」，不是新功能缺失。这一条是本报告的主要动机（见 K6）。

真实未验证项，后文遇到会单独标注：真实 `codex exec` 端到端、真实 Ctrl+C 信号送达、`taskkill /F /T /PID` 杀净 codex 进程树、不同用户/权限下 `mode=ro` 打开失败、占位 pid 到子进程 pid 之间的毫秒级窗口。

## 决策

- **只读消费者用 `file:...?mode=ro` + `PRAGMA query_only=ON` 打开，打开失败直接 500，不回退读写连接。** 边界：要求数据目录对看板进程可写（WAL 连接会建 `-shm`）；跨用户共享目录、只读介质未验证。
- **worktree 复用前的占用判定看数据目录里的真实写进程 pid 标记，`git status` 只留作「目录不是本仓库 worktree」的二次探测。** 边界：pid 被系统回收后重用的情况未处理。
- **attempt 终态与任务状态迁移进同一 `BEGIN IMMEDIATE` 事务。** 边界：`_fail` 仍是两段写入（审查 P2-3 未修），修法相同。
- **条件更新落空一律写事件**，因为落空是正常竞争结果，不写就没有痕迹。
- **人工命令与 daemon 不直接通信**：CLI 只改数据库，daemon 用 0.5 秒监督线程读库并终止对应子进程。
- **review 只要求「不同进程 + 只读沙箱 + 不同会话」，不强制换模型**，模型名留配置项。

## 经验

### K1 SQLite 的「只读」不是 `connect()` 的形参

**现象**：第一版 `db.connect(data_dir, readonly=True)` 命名只读，审查探针直接 `INSERT` 成功；第二版改成 URI 形式 `file:<path>` 但漏了 mode 参数，仍然可写。看板「只读」全靠调用方自觉。

**根因**：`sqlite3.connect(path)` 没有只读参数，按文件权限以读写方式打开；`file:<path>` 不附带 `?mode=ro` 时同样是读写。函数名、形参名、注释都不产生约束。

**正确做法**：

```python
uri = "file:" + quote(os.path.abspath(path).replace("\\", "/"), safe="/:") + "?mode=ro"
conn = sqlite3.connect(uri, uri=True, timeout=5)
conn.execute("PRAGMA query_only=ON")
```

`mode=ro` 是文件层闸，SQLite 打开时即拒绝写；`query_only` 是连接层闸，防这条连接被后续代码复用去写。两层都要。Windows 路径必须把 `\` 换成 `/` 再 quote，否则 `D:\...` 不会被当成合法 URI。

**错误做法为什么错**：把只读做成形参，任何一处绕开这个函数就直接写库，且没有任何报错信号；把「只读」写进文档和注释同样不产生约束。

**如何验证**：在只读连接上直接执行 `INSERT`/`UPDATE`，断言 `sqlite3.OperationalError`，再用读写连接回查该行不存在。断言「调用了只读函数」不算验证。

WAL 的两个实测结论：daemon 正常关闭数据库后（`-wal`/`-shm` 消失），`mode=ro` 仍能打开并读（`test_list_api_survives_daemon_closing_database`）；保留 `-wal`、删掉 `-shm`、目录可写时，SQLite 会重建 `-shm`，只读照样成功。所以「`-shm` 缺失导致只读打不开」是错的排障指引。真正会失败的是目录不可写——未验证，只有 mock 覆盖 500 路径。

### K2 「目录能不能复用」不能用 `git status` 的返回码回答

**现象**：第二轮在复用 worktree 前跑 `git -C <path> status --porcelain`，返回码非 0 判 `worktree_in_use`。审查判 P1：另一个进程正在写这个目录时，`git status` 照样返回 0，检测等于没有。

**根因**：`git status` 检查的是工作区与索引的一致性，不是「有没有人在写」。并发写文件不产生索引冲突；真正会失败的是 `index.lock` 争用，而这与「codex 正在改文件」不是一回事。返回码 0 的语义是「没发现不一致」，不是「没人占用」。

**正确做法**：用真实写进程的 pid 标记，四条规定。

1. 标记写在数据目录（`<data>/running/<task_id>.json`），不写进 worktree——写进去会进 `git add -A` 的 diff，review 看到噪声。
2. pid 必须是**写进程**：daemon 派发时先写自己的 pid 占位，`Popen` 返回后由子进程 pid 覆盖（`procs.py:129-133`），子进程退出只清自己那条。
3. 复用前判活：Windows `tasklist /FI "PID eq <pid>" /NH`，取不到则 ctypes `OpenProcess`；POSIX `os.kill(pid, 0)`，`PermissionError` 视为存活。
4. 死 pid 或标记损坏 → 清理后复用，不阻断；清理一律带 pid 条件（`clear_marker(..., pid=proc.pid)`），否则会误删后写入者的标记。

**错误做法为什么错**：用 daemon 的 pid 标记，daemon 被强杀后 pid 已死、codex 仍活，判活放行，两个进程同改一个目录；写进 worktree 污染 diff；无条件 `os.remove` 让后写入者的标记消失，等于没标记。

**如何验证**：起真实存活子进程（`Popen([sys.executable, "-c", "import time; time.sleep(60)"])`）写标记，断言复用抛 `worktree_in_use`；杀掉后断言可复用且标记消失；写 `{"pid": 999999}` 断言陈旧标记被清。再断言标记里的 pid ≠ 当前测试进程 pid——只断言「抛异常」分不出用的是子进程 pid 还是父进程 pid。

遗留：占位 pid 到子进程 pid 覆盖之间是毫秒窗口（审查 P2-2，未实测）。

### K3 状态机终态与 attempt 终态必须在同一事务

**现象**：review pass 时先提交 `update_attempt(phase="passed")`，再 `transition(review→done)`。进程在两次写之间被杀，留下「attempt 已 passed、任务回 ready」，重启后再跑一遍。

**根因**：两次写入是两个独立提交，中间不存在任何不变量；`recover_running` 只把 `ended_at IS NULL` 的 attempt 标 interrupted，已经写了终态的那条不会被动，恢复逻辑兜不住。

**正确做法**：

```python
with self.repo.transaction():          # BEGIN IMMEDIATE
    self.repo.update_attempt(..., phase="passed", ended_at=db.now_iso())
    changed = self.repo.transition(task_id, ["review"], "done")
```

`transaction()` 必须捕 `BaseException`，回滚后原样抛出——只捕 `Exception` 会漏掉 `KeyboardInterrupt`，留下半个事务。reject 路径同理（`_apply_rejection` 已改）。

**错误做法为什么错**：「靠恢复逻辑兜底」不成立，恢复方无法判断哪一半先写、该信哪一半；在两次写之间加 try/except 补偿也不成立，中断可能正好落在补偿里。

**如何验证**：mock `Repository.transition`，在 `to == "done"` 时抛 `KeyboardInterrupt`，断言 attempt 为 `interrupted`、`review_verdict` 为 None、任务回 `ready`；reject 路径在 `to == "ready"` 处抛中断，断言一致。

可复用的不变量：一个 attempt 的终态和它对应的任务状态必须同真同假。把这句话当 review 检查项，能直接扫出同类「先写 A 再写 B」的代码。当前 `_fail`（`daemon.py:425-433`）仍违反这条，后遗症是超时任务可能多跑一次。

### K4 条件更新的返回值丢了，失败就静默

**现象**：`transition()` 内部是 `UPDATE ... WHERE status IN (...)`，竞争失败时 `rowcount=0`，早期实现丢弃返回值。人工 cancel 与 daemon 派发撞上时，输的一方无声消失，看板只有结果，看不到竞争。

**根因**：条件更新是「谁先写谁赢」的裁决手段，落空是正常结果而非异常，所以不抛错；没有事件记录就没有痕迹。

**正确做法**：每个 `transition` 的 False 都要有处置。`_fail` 落空写 `failed_transition_missed`（带当前状态）；pass 落空写 `done_transition_missed`；reject 落空写 `reject_transition_missed`；取消窗口落空且当前状态是 `cancelled` 时，带刚建的路径调 `_handle_cancelled`，删目录保留分支。

**错误做法为什么错**：`if changed: ...` 后不写 else，等于把「并发输了」当成「什么都没发生」；落空后重试一次 transition 更糟，会覆盖人工结果——这正是 AC10 要防的。

**如何验证**：先把任务迁到 `done`，再调 `_fail`，断言事件表存在 `failed_transition_missed` 且任务仍是 `done`。静态检查：grep 全部 `transition(`，确认每处返回值要么进 `if not changed`，要么有注释说明为何可忽略。

缺口（观测，未修）：事件表目前没有消费入口——`cli show` 与看板详情都只渲染 attempts，`events` 写了没人看。写了不展示，等于把「不静默」降级成「写进一个没人打开的日志」。

### K5 `shutdown(wait=True)` + Ctrl+C + `CREATE_NEW_PROCESS_GROUP` 叠加会卡满超时

**现象**：Ctrl+C 后 daemon 不退，要等一个完整超时周期（默认 1800 秒）；退出前子进程还在跑。第二轮审查判 P1。

**根因**：三件事叠加。`ThreadPoolExecutor.__exit__` 调 `shutdown(wait=True)`，它只等不杀；工作线程阻塞在 `proc.wait(timeout=1800)`；`CREATE_NEW_PROCESS_GROUP` 让子进程收不到主进程的 Ctrl+C 广播，于是没人终止它。另外，用 `_thread.interrupt_main()` 模拟 Ctrl+C 时，主线程阻塞在 `future.result()` 里中断不会立即生效——模拟用例跑满 30 秒，已删除，按未验证处理。

**正确做法**：

- `ProcessRegistry` 按任务 id 登记 `Popen`，`stop()` 里 `terminate_all()`；
- `submit` 与等待包在**同一个** `except KeyboardInterrupt` 里（中断可能落在第二次 submit），收尾抽成 `_drain_futures`；
- 收尾用有界等待循环，每轮先 `stop()` 再 `future.result(timeout=1)`，不用裸 `shutdown(wait=True)`；
- 终止走 `taskkill /F /T /PID`（整棵树），失败再 `terminate` → `kill`。

**错误做法为什么错**：只在 `finally` 里置停止标志不杀进程，工作线程永远等不到 `proc.wait` 返回；`proc.terminate()` 只杀直接子进程，codex 派生的子进程仍持有 worktree。

**如何验证**：真实子进程睡眠 + 注入中断，断言 `elapsed < 5s`、子进程已退出、registry 为空（实测 0.84 秒，子进程退出码 1）。只断言 `terminate_all` 被调用会被骗过——第二轮正有一个测试栽在这里。

### K6 验证「声称已修」：独立上下文 + 可执行探针

**现象**：第二轮修完 8 条问题、98 条测试全绿，第三轮审查仍找出 2 条 P1。

**根因**：测试由实现方写，断言的是「这条代码路径被走到」，不是「外部可观察行为正确」。典型：`test_interrupt_during_submit...` 只断言 `_stop` 与 `terminate_all` 被调用，即使 `terminate_all` 是空实现也绿。

**正确做法**：

1. 审查方用独立上下文，先读代码再写脚本，不采信实现自述与 change-report 的结论句；
2. 探针直接打外部行为：只读连接真执行 `INSERT`；占用检测用真实存活子进程；中断路径用真实子进程测耗时；
3. 反向验证新用例：确认它在旧实现上会红（第三轮审查逐条列了「旧实现会怎样」，从 `TypeError` 到断言红）；
4. 探针输出固定键值（`QUERY_ONLY 1`、`PERSISTED_PROBE 0`、`ELAPSED_SEC 0.84`）连同代码行号写进报告，脚本本身不进仓库。

**错误做法为什么错**：拿「测试数量增加」当修复证据；拿「代码里出现了 `mode=ro` 字样」当只读证据——要看的是写操作会不会失败。

**如何验证**：每条 P1 的验收结论都附一个可复现探针输出，只引用单测名不算。

### K7 长链路里两道流程闸门的实际效果

权限隔离（TEST 阶段只能写测试）：作用是防止「改实现让测试变绿」。事实是发现 4 条遗留 P2 时，测试阶段只补用例、原样交回。代价是新增用例把现状固化了——`test_live_running_marker_marks_task_worktree_in_use` 断言「存活标记一律判 failed」，日后按审查建议改成 blocked 时这条会先红。可复用结论：固化现状的用例必须在测试报告里显式标记，写明它锁的是什么、改动时要同步改哪里，否则后续修复会被一条「看似正确的红」挡住。

恢复熔断（同阶段失败 2 次停止自动流转）：作用是阻止同一方向反复打转。事实是 REVIEW 连续两轮打回后流程停下，要人写下 `failure_limit_overridden`（理由原文：「REVIEW 连续两次打回后熔断，人工放行第三轮修复」）并把 `retry_count` 清零才继续。第三轮找到的 2 条 P1 都是前两轮修法本身的缺陷，不是新方向——说明「再给一次」只有在带来新信息时才值得。可复用结论：熔断放行必须留书面理由，理由是唯一能证明「这次会不同」的证据；理由空白等于默认重跑同一轮。

## 下次做同类编排系统的检查清单

1. 只读消费者是否真的不可写？在只读连接上执行一次 `INSERT` 断言 `OperationalError`，再回查未落库。
2. 「独占某个目录或资源」的判定是否基于真实持有者身份（pid、句柄），而不是返回码、文件存在性或进程内标志？
3. 每个 attempt 的终态与任务状态是否同事务提交？grep 出所有两段式写入，逐个问中断后会不会自相矛盾。
4. 每个条件更新的 `rowcount=0` 是否都有事件记录，且该事件有消费入口（看板或 `show`）？
5. Ctrl+C / 超时 / 人工 cancel 三条终止路径是否共用「登记子进程 → 整树终止 → 有界等待」同一实现，并用真实子进程验证耗时上限？
6. 任务状态是否只有一条写入路径（人工命令与 daemon 共用条件更新），人工结果不会被后续阶段覆盖？
7. 失败路径是否默认收敛到可人工恢复的确定状态（failed/blocked + 原因），而不是中间态或无限自动重试？
8. 验证「已修复」时，是否至少有一条探针直接观测外部行为，并确认该探针在旧实现上会失败？

## 来源

- 需求：`artifacts/bitlink/01-requirement/requirement-report.md`（AC1–AC10）
- 设计与计划：`artifacts/bitlink/02-design/tech-design.md`、`artifacts/bitlink/02-design/execution-plan.md`
- 变更（三轮）：`artifacts/bitlink/03-code/change-report.md`
- 审查（最终轮，含 5 段探针与 4 条 P2）：`artifacts/bitlink/03-code/review-report.md`
- 测试：`artifacts/bitlink/04-test/test-report.md`
- 代码：`bitlink/db.py:131-151`（只读连接）、`bitlink/db.py:183-194`（transaction）、`bitlink/running.py:24-112`（pid 标记与判活）、`bitlink/worktree.py:32-76`（复用判定）、`bitlink/procs.py:15-149`（registry、终止、标记）、`bitlink/daemon.py:204-243`（tick 与 `_drain_futures`）、`bitlink/daemon.py:379-402`（pass 事务）、`bitlink/daemon.py:419-460`（`_fail` 与 `_apply_rejection`）、`bitlink/dashboard.py:36-41`（只读入口）
- 测试证据：`tests/unit/test_repository.py:86`（并发抢占）、`:206`（事务回滚）、`tests/integration/test_dashboard.py:157-175`（只读写失败）、`tests/integration/test_worktree.py:94-146`（存活/陈旧标记）、`tests/integration/test_daemon.py:372-422`（落空事件与中断错位）、`:465`（子进程 pid 写入标记）
- 流程证据：`artifacts/bitlink/workflow-state.json`（`stage_failed` 两次、`failure_limit_overridden` 一次）

## P0 三项（2026-11-29）

针对「验收标准可测性 / 打回归因 / 证据可复核」三条 P0：全是契约级改动，不碰调度主流程。

### 做了什么

1. 验收标准 lint（`bitlink/cards.py:lint_acceptance`）：按可机检特征给警告——测试命令、常用 CLI、HTTP 状态码、「返回 4xx」、断言符、具体文件路径。`bitlink add` 打到 stderr，`--json` 时放进 `warnings`；`bitlink plan` 的草稿 warnings 一起带上。
2. review 归因（`bitlink/review.py`、`bitlink/schemas/review.schema.json`）：新增 `category` 枚举 `parse / execute / criteria`，只在 reject 时要求；缺失或拼错归一为 `unknown`。落库到 `attempts.review_category`（`SCHEMA_VERSION=3`，`db.migrate` 幂等 `ALTER TABLE`），`show` 与看板都显示。
3. 结构化证据（`bitlink/report.py`、`bitlink/schemas/report.schema.json`）：`evidence` 从 `string[]` 改成 `{command, exit_code, output_digest}` 对象数组。`normalize_report` 负责别名（cmd/exit/output/digest）、字符串退出码转 int、空条目丢弃；校验通过后把规范化结果写回 `report.json`。review prompt 明确「命令为空或退出码缺失的证据不可复核，不能仅凭它判 pass」。
4. `load_report` 从 `bitlink/daemon.py` 移到 `bitlink/report.py`（契约模块），daemon 只 re-export；`bitlink show` 新增 `review_category` 行与证据摘要（`evidence=N 条，可复核 / 不可复核（缺命令或退出码）`）。

### 决策

- lint 只警告不拒绝：正则可测性判不全，硬拒会把「README 里写明端口」这类合法卡挡在门外。
- `category` 只在 reject 上强制；pass 即使模型给了 category 也清空，避免统计口径混入噪声。
- 字符串证据保留兼容层：磁盘上已有的历史报告不至于打不开，代价是它们只能显示为「不可复核」。

### 验证

- 全量回归 `PYTHONUTF8=1 PYTHONPATH=tests python3 -m unittest discover -s tests -t .` → 235 条通过（1 条 POSIX 专有用例跳过）；改动前基线 208 条。
- 新增 27 条：`tests/unit/test_cards.py` 6（lint 判定）、`tests/unit/test_report_parsing.py` 9（对象证据 + 可复核判定）、`tests/unit/test_review.py` 5（category 归因）、`tests/unit/test_repository.py` 2（落库 + v2→v3 迁移）、`tests/integration/test_daemon.py` 2（归因落库、对象证据端到端）、`tests/integration/test_cli.py` 3（add 警告、`--json` warnings、show 显示）。
- 真实样例：AC0 那次真跑出的 `report.json` 是 4 条字符串证据，`bitlink show` 现在显示 `evidence=4 条，不可复核（缺命令或退出码）`——这正是 P0-3 要消除的形态。

### 经验

- 契约字段收紧前先问「旧产物还能不能读」：报告是磁盘上的历史文件，只能读取时兼容，不能指望重跑。
- 归因字段必须带兜底值（`unknown`），否则一次拼写错误就在统计里留空槽，还会被误读成代码 bug。

## 复审 P1 修复：对话层的三个结构性问题（2026-11-29）

独立复审对「hub / router / server / say」这一层提出六条 P1，剩下的 P2 记录未修。结论不是「代码写错了」，而是三个结构性认知缺口。

### 1. 队列消费必须认领指定 id，不能用 `claim_next()`

`bitlink say` 原来是「入队 + 反复 `worker.run_once()` 直到自己那条变状态」。`claim_next_message()` 取的是队列里最早一条 pending，所以先 `say --no-wait B` 再 `say A`，A 会先执行 B，甚至改到别的项目。

修法：`hub.claim_message(message_id)`（`SELECT ... WHERE id=? AND status='pending'` + 条件 UPDATE 校验 `rowcount`），`cli._wait_for_message` 只认领自己那条。

教训：**只要队列有多个消费者，任何「入队后再去摘队列」的写法都会摘错。** 入队那一刻已经知道 id，就该带着 id 走完全程。

### 2. 中间态必须有回收路径，否则崩溃等于永久卡死

`claim` 是「先写 status=classifying 再干活」，崩在中间（含 Ctrl+C，`router.process` 只捕 `Exception`）消息就停在中间态：既不是 pending 也不是 done，没有任何代码会再碰它。

修法：`hub.reclaim_stale(max_age_seconds=5400)` 把超龄的 `classifying/executing` 放回 pending 并写 `error="reclaimed: ..."`，`bitlink serve` 启动时调用。用「时间阈值」而不是「pid 判活」，因为 hub 库可能被另一个进程的 serve 使用，pid 归属不可靠。阈值定 5400 秒而不是 3600 秒：单轮最坏耗时正好是 3600 秒（执行 1800 + 复审 1800），取等号会在复审进行中误回收，必须严格大于。

教训：**每个中间态都要回答「谁会把它推走」**。设计状态机时先把「崩溃点」列出来，再给每个点配一个回收者；没有回收者的中间态等于数据黑洞。

### 3. 读契约的函数不能有写副作用

`load_report` 会在校验通过后把规范化结果写回 `report.json`——这对 daemon（它就是生产者）合理，但 `bitlink show` 和 review 也调它，于是「看一眼历史报告」会改写证据，而且写回是 `open(path,"w")` 截断式，进程中途被杀就留下空文件被判 `report_invalid`。

修法：`load_report(path, persist=True)`，展示与 review 传 `persist=False`；写回改 `.tmp` + `os.replace`。

教训：**函数默认行为就是它的语义承诺。** 一个「读」函数默认写盘，等于给所有调用方埋了看不见的副作用；默认值应该是最不意外的那个，写盘要显式请求。

### 附带两条较小但同类的修正

- HTTP handler 只捕 `ValueError`：非预期异常会让客户端拿到断连、traceback 落服务端 stderr。修法是把 `do_GET`/`do_POST` 包一层，统一 500 `{"error": "internal"}`。**边界层要么给出结构化错误，要么至少别把栈抛给调用方。**
- `Worker._loop` 无 try：一次 `claim` 抛异常（DB 锁超时）线程就静默退出，`/health` 仍返回 200。修法是把循环体包起来记 `last_error` 继续跑。**健康检查说 ok、实际不干活，是比崩溃更坏的失败模式**——所以 `/health` 之外还留有 `last_error` 可供观测。

### 验证

全量回归 249 条通过（1 条 POSIX 专有用例在 Windows 跳过），本轮新增 14 条用例，其中 6 条是直接把上述 bug 反向固化的（认领指定 id、陈旧回收、persist=False 不改文件、原子写、500 JSON、worker 存活）。

## 冒烟发现的第四个结构性问题：同一个根目录被解析两次

`BITLINK_HOME` 只对中枢库生效、项目数据目录仍写 `LOCALAPPDATA`，结果是「用同一个 home 初始化出来的项目，中枢看不见」，而且失败发生得很晚——`say` 先成功入队（202），几十秒后 worker 才把它判 failed。测试全绿也没抓到，因为单测里项目数据目录都是显式传进去的。

- 教训一：能被覆盖的「根目录」只能有一处实现。凡是「默认路径」这类决策，都要走同一个函数，否则两个覆盖点必然漂移；`hub.HOME_ENV = config.HOME_ENV` 这种指向本身就是防线。
- 教训二：显式传参的测试掩盖了默认路径的 bug。要补一条「不传 `--data-dir`，只看 `BITLINK_HOME`」的用例，才守得住默认路径。
- 教训三：异步管线的失败要尽早暴露。`say` 返回 202 后失败落在消息行上，命令行看不出来；这次的入口是冒烟时顺手 `GET /messages`。

## 真实冒烟抓到的两类 bug：被丢掉的显式参数，与「看起来等价」的路径

同一天里先跑 `daemon` 的真实链路（AC0），再跑 `say` 的真实链路，两次都抓到单测全绿时看不到的缺陷。第二个尤其值得记：

**一、显式参数被丢弃，而且失败方式最坏**

`bitlink say --project P` 把 P 写进 `messages.project_hint`，然后判定器根本没读它——它扫全量项目让模型自己挑。冒烟时我指着一个临时仓库，回答却来自 `D:\DevRepository\BitLink`，退出码还是 0。

这类 bug 的形状是：**参数被接收、被存下来、甚至被展示出来，但没有被使用**。它在类型检查、lint、单测里都不留痕，因为每一层拿到的东西都「合法」。要抓住它，只能断言「这条参数改变了行为」，而不是「这条参数被记录」。

同类形态在别处也出现过：`--data-dir` 显式指定了库，`scan_projects()` 却只扫根目录的子目录，于是 `say --data-dir X` 看不见 X 里的项目。

**二、「同一个目录」的两种写法**

修好之后第一次复跑仍然失败：`%TEMP%` 在这台机器上展开成 `C:\Users\SOLITA~1\AppData\Local\Temp`（8.3 短名），而项目登记时用的是长名。`os.path.abspath` + `normcase` 认为两者不同——它只做字符串处理，不做文件系统解析。改用 `os.path.realpath` 才匹配上。

教训：比较路径时，`abspath` 解决的是「相对/绝对」，`realpath` 才解决「是不是同一个目录」。在 Windows 上，短名、符号链接、大小写都会让字符串比较出错。

**三、错误码也要跟着语义分层**

`--project` 指向未初始化目录，最初的结果是「`say` 先 202 入队，几十秒后 worker 判失败」——用户拿到退出码 4（没拿到可接受结果），但真实原因是没有 init（环境不满足，应该是 3）。修法是在 CLI 入口当场校验：环境类错误必须在「入队之前」暴露，别把同步命令里的环境错误推迟成异步消息失败。

## 哨兵值的选择：为什么「没给分」是 -1 而不是 0

打分这件事最容易埋的坑不是范围，是缺省值。模型漏写 `score` 时，代码里随便给个 0，统计上就变成了「这次改动零分」——而零分会被当成最差的一档去分析，趋势曲线、失败分布、回归对比全跟着歪。

选 `-1` 当哨兵，是因为它落在合法区间之外，任何聚合都能一眼分开：

- `AVG(score) WHERE score >= 0` 是「给了分的那些」的平均分；
- `COUNT(*) WHERE score < 0` 是「模型没给分」的次数，本身就是一条信号（提示词可能不清楚，或模型在偷懒）。

同一条原则在别处也用过：`review_category` 用 `unknown` 而不是空串或 `other`，就是为了让「没法归因」单独占一格，不被悄悄合并进任何一类。

另一个取舍：`score` 没有放进 schema 的 `required`。`--output-schema` 是强校验，把它设成 required 会把「模型漏写一个字段」升级成整轮 review 失败——丢一个观察指标，比丢一次执行尝试便宜得多。**契约字段分两类：决定会不会失败的（verdict/evidence），和只影响可观测性的（score）**，前者 required，后者宽松。

## 统计口径比统计代码更容易错

写统计时真正危险的不是 SQL 写错，是**分母和缺失值**：

- **分母选错，指标就变成另一种东西**。一次通过率的自然语言是「一跑就过的比例」，分母必须是「跑完的任务」。用全部任务做分母，把 failed / blocked 也摊进去，看起来更严格，实际每天都在变——因为正在进行中的任务数量在动。写进 AC 时把分母一起写死，比事后解释省事。
- **缺失值不能借用 0**。旧库没有 `review_score` 列时，`AVG` 会返回 NULL，但只要有人图省事写成 `COALESCE(..., 0)`，看板就会显示「平均 0 分」——比显示「没有数据」糟糕得多，因为它看起来像一个结论。只读连接不跑迁移，这种事一定会遇到。
- **`AVG` 会偷偷把哨兵值算进去**。给 90、30、80 和一条 -1（没给分）求平均，得到 49.8；真正的答案应该是 66.7。条件聚合 `AVG(CASE WHEN score >= 0 THEN score END)` 才是对的——这条是写测试时才发现的，说明「先写期望值再写 SQL」确实能省一次线上困惑。
- **一份实现，多处展示**。终端、JSON 接口、HTML 页面共用 `summary_stats`，才能保证三个地方说的是同一件事；有第二份 SQL 的那天，就是口径开始漂移的那天。

## 版本号要按「谁产出什么」切，不按「改了几次」切

一开始想把三个版本合进一个 `schema_version`，理由是「反正一起改」。试了一遍才发现合不起来：改一句提示词会让卡的结构版本跟着跳号，于是回顾时看到「结构版本从 3 到 4」——这既不能说明卡格式变了，也不能说明提示词变好了，只是把两件不相干的事捆在一起。

切成 `plan_schema_version` / `planner_prompt_version` / `template_version` 之后，每个字段都能回答一个具体问题：

- 卡的结构变了没有？（决定旧卡还能不能被新 daemon 正确执行）
- 提示词换过没有？（决定「这周通过率涨了」是不是只换了 prompt）
- 执行模板换过没有？（决定两次失败是不是不同模板造成的）

三条配套规则：**只增不改**（版本号回退一定意味着有人在改历史）、**手写产物用空串而不是 `NULL`**（`NULL` 和 `''` 在 `GROUP BY` 里是两格）、**版本由代码声明而不是由模型声明**（模型自报的版本号不可信，所以 `plan.schema.json` 里故意没有这个字段）。

顺带发现：版本只在有用得上的地方写才叫版本。`plan_schema_version` 在 `add` 时就该落（否则没法知道旧卡是哪年的格式），而 `template_version` 只能在执行开始时落（卡的创建时间点根本不知道当时会用哪个模板）。

## 省成本的功能默认必须关

小 diff 静态闸门把单卡耗时从约 100 秒降到 36 秒，但它的默认值是「关闭」。这不是保守，是算过账的：

- **跳过 reviewer 是放弃语义审查**。流水线里唯一能回答「改动是否真的达成验收标准」的环节就是 reviewer；闸门只能证明「改动与声明自洽」。自洽的错误改动（改了该改的文件、有可复核证据、但改错了）闸门一定放过。
- **默认开等于偷偷降低保证**。别人升级后拿到的是一个更便宜但更弱的系统，且没有任何提示——这类「默认变好、实际变弱」的改动是最难追溯的。
- **风险由选择的人承担**。想省的人把 `small_diff_lines` 设成 40，他知道自己在换来什么；默认关闭时，不想省的人什么都不用改。

配套的两个细节同样是「别假装」：静态判定**不给分**（没跑 reviewer 就没有评分依据，`review_score` 留 `unknown`），以及**记录 `review_mode`**。后者让「这批卡里多少没经过 reviewer」变成可查的数，而不是事后猜想。`stats` 里把它单列一项，也是同一个目的：省下来的审查次数要看得见，否则省着省着就忘了自己在省什么。

## 慢环的前提是有归因，不是有日志

「把历史失败喂回提示词」听起来是提示词工程，实际是数据工程：喂什么取决于能取到什么。

- **没有归因就没有回流**。P0 之前只有 `verdict + 自由文本 reason`，回流只能把几百条理由原文塞进提示词，模型读完也不知道共性是什么，还白烧 token。加了 `review_category` 之后，回流变成「同类卡错过 3 次，上次是『改了没声明的文件』」——一句话能指导拆卡。
- **回流必须可关、可看**。经验会过时（项目变了、模型变了），所以 `plan.lessons` 能设 0 做对照；`bitlink lessons` 让人能读到「到底注入了什么」。一个只能靠读代码才知道自己在吃什么经验的系统，等于不可调试。
- **要升版本号，否则归因不了**。这正是 P1-2 存在的意义：`planner-2026-11-29.2` 与 `.1` 的唯一差异是经验段，于是「这一版之后一次通过率变了」能被解释。
- **`unknown` 占比本身是信号**。旧库或归因链断掉时，所有拒绝都归 `unknown`，此时「经验」退化为一堆无结构样例——这种时候该修的是归因，不是提示词。

顺带一条经验：注入文本里给的是**次数 + 样例**，不是命令。写成「必须避免 X」这类硬规则反而会让 planner 过度收缩（少拆卡、把验收标准写得过窄），代价在执行端更贵。

## 「优先级」的最小实现是不引入第二个概念

插队看起来需要一套等级体系（P0/P1/P2、紧急/普通/低），实际只需要一个整数：

- **一个可正可负的整数覆盖了全部语义**：0 是普通、正数是插队、负数是排队尾。等级枚举最后还是要翻译成数字来排序，中间那层只是多一处要同步的映射。
- **排序只改顺序，不改能否派发**。优先级塞进 `WHERE` 是最常见的错——高优先级卡会绕过依赖门控，于是「必须先建表再加字段」这种不变量被插队破坏。正确做法是 `ORDER BY`，门控仍由 `NOT EXISTS` 决定。
- **`bool` 是整数的陷阱**。`isinstance(True, int)` 为真，`"priority": true` 会变成 1；校验必须显式排除 `bool`，否则这种输入永远不会报错，只会让排序莫名其妙。
- **插队功能必须能被看见**。`list`/`show`/看板都显示优先级，否则「为什么这张卡先跑了」只能靠读数据库猜。可观测性是功能的一部分，不是附加项。

没做的取舍也值得记：不做运行中抢占。抢占会让「一次尝试」的语义变复杂（半途取消要不要算 attempt、diff 怎么算），收益在单人本地场景下很小。

## 安全口径要能事后核对，不能只在启动时喊一句

daemon 早就会在启动时警告「bypass 模式下 agent 拥有当前用户完整权限，隔离只剩 worktree」。问题在于：**几周后问「那次改动到底有没有沙箱」，警告早就滚掉了，库里的 attempt 行没留下任何痕迹**。

- **把安全属性写进每次尝试，而不是写进日志**。日志是过程，attempt 行是结论。`exec_sandbox` / `review_sandbox` 落在 attempt 上，句号后面那句「某卡第 2 次是在无沙箱下跑的」才有据可查。
- **「没跑」和「跑了但很弱」必须区分**。静态闸门没启动 reviewer，`review_sandbox` 记空串；记成 `service` 会让人以为复审沙箱生效过——这类「善意的默认值」是最容易骗过审计的 bug。
- **不做阻断，做可见化**。Windows 上 bypass 常是唯一能跑的选项（沙箱服务写出的产物 ACL 读不到，daemon 连 diff 都做不了），硬性拒绝会把工具变成不可用。能改的是代价透明：`stats` 一句「无沙箱执行：N 次」。
- **聚合要能被细看**。任务级「最高沙箱级别」会掩盖同卡内的模式变化，所以记在 attempt 上，统计再聚合。

这条也顺带解释了为什么隔离强度排在 P2 末尾：它不改变功能，但决定了这个工具在别人眼里是不是「可以拿来跑别人代码」的东西。

## 实时界面：整份快照比增量事件更省心（2026-11-29）

做看板实时更新时，第一反应通常是「服务端推增量事件，前端合并」。这次刻意反着做：**每次变化推一整份快照，前端只替换**。

- 看板数据是几十条卡，整份 JSON 几十 KB；每秒最多推一次，带宽与序列化成本都可以忽略。
- 增量合并的失败模式很贵：漏一条事件（断线重连、队列满、客户端逻辑分支漏了），界面就永久停在旧状态，而且**看起来正常**——用户不会发现自己在看一份过期的看板。
- 代价从「保证不丢」转成「保证不慢」：重算快照、比对指纹，这两件事都可以用测试锁住（`test_change_is_broadcast_once_and_quiet_afterwards`）。
- 判「变了没」要用内容指纹，不能用 `generated_at`：时间戳每次都不同，等于每秒都推。

配套的两条小决定同样来自「宁可多发一份，也不要漏一条」：
1. **订阅时先推当前快照**，而不是让客户端「先 GET 再连」——那两步之间的变更会丢。
2. **队列满时丢最旧的一条**，保证队列里永远是最新状态；订阅者跟不上时，它至少会跳到最新，而不是慢慢补历史。

另一个与本题无关、但同样反复出现的教训：**只读界面的边界要由连接层保证，不能靠代码自觉**。看板与看板接口都开 `mode=ro`，旧库缺列时也不会意外触发迁移（迁移要写库）。

## 写操作的信任边界画在连接层，不画在表单上（2026-11-29，AC26）

看板从只读变成可写，第一个问题不是「按钮放哪」，而是「谁能点」。

三个可选做法：

1. 加用户系统（登录、会话、权限）。
2. 只允许 `127.0.0.1` 连接时写。
3. 回环放行 + 跨机要一个共享 token。

选 3 的理由：这是本地单人工具，用户的身份在操作系统层面已经确定（谁能连到这个回环端口，就是能读 `%LOCALAPPDATA%` 的那个人）。加一套登录不会提高安全性，只会把复杂度转移到用户身上——而复杂度会变成「干脆关掉鉴权」的动机。真正的边界是网络可达性，所以按来源地址判断，再给一个显式的跨机出口（`serve.token`）。

配套的两个细节：

- **没配 token ≠ 不需要 token**。服务绑在非回环地址又没配 token 时，所有跨机写操作一律拒绝，启动时打警告。反过来（默认放行）会让「忘了配」变成「静默裸奔」，而这类错误没人会主动发现。
- **错误要说清楚是哪个开关**。`403` 的 `detail` 里直接写 `serve.token`，用户下一步该做什么是自明的。

同样的道理落在动作可用性上：前端按状态隐藏按钮，后端在 `repo.transition(expect=[...])` 上再判一次。两处都写不是冗余——前端那份是给人看的（别点错），后端那份是给机器守的（绕不过）。只留前端那份等于没有约束，只留后端那份等于让人对着 409 猜。

还有一处容易走反：**动作成功后不要本地改状态**。乐观更新在 SSE 正常时更跟手，但只要有一次服务端拒绝、或者 daemon 在这半秒里把状态推进了，界面就会长期显示一个不存在的状态——而且没人会怀疑界面。慢半秒等推送，换来的是「看到的都是真的」。

教训小结：
- 写权限先问「信任边界在哪一层」，答案通常不是表单层。
- 「没配」必须当作「最严」处理，默认放行只会在事故里被发现。
- 前端约束是给用户的，后端约束是给数据的，两者都要有，且不能只有一份是真的。

## 列表视图解决「全」，收件箱解决「现在该做什么」（2026-11-29，AC27）

看板按状态分列，回答的是「系统里都有什么」。但人一天里真正要做的判断只有几条，而这几条散在四列里，找它们要靠眼睛扫一遍——这件事每次都要做，成本就不可忽略了。

收件箱的取舍：

- **只放进有动作可做的状态**。`review`/`failed`/`blocked` 三条各自对应抽屉里的一个按钮；`done` 不需要人，`running` 还在自己跑。把「信息上值得看」和「行动上需要我」分开，收件箱才是可清空的——一个清不空的收件箱等于没有。
- **为空时整条消失**，而不是显示「暂无待办」。占着版面提醒你「现在没事」，反而让人每天都要处理一次这条提示。
- **排序按「挡住谁」**：复审中的卡挡着整条依赖链，排在失败前面；同状态按更新时间倒序，刚出的事先看。
- **每条给一句「等的是什么」**，而不是只显示状态标签。状态名（`blocked`）说明不了下一步该做什么，「尝试次数已用尽，得改卡或取消」才行。

另一件这一轮补的事：前端终于有了单测。此前的验证方式是「构建通过 + 截图看一眼」，这两样都只能证明它没崩，证明不了「`ready` 状态不显示通过按钮」——而那正是最容易写错、也最容易被后端 409 兜住的一条。前端测试的定位要窄：守组件行为（何时出现、点击发什么、失败怎么显示），跨进程的链路继续交给 Python 集成测试。两套测试各守一段，谁也别替谁背书。

教训小结：
- 「全量视图」和「待办视图」是两个问题，用同一个列表硬兼会两边都差。
- 收件箱的容量上限比功能更重要：进得去的每一条都得能被处理掉。
- 只有构建与截图的前端等于没有回归网；补测试的成本远低于后来怀疑「是不是界面骗了我」的成本。

## 界面整页化（2026-11-29，AC28–AC32）

这一轮把看板从「一页 + 抽屉」改成 HiFox 式的三区壳，并给单卡加了「动态」（事件流）。三条值得记下的经验。

### 一、事件流要单独一个接口，不能塞进详情

详情是「打开时读一次」，事件是「越跑越多」。把 `events` 并进 `GET /api/tasks/<id>` 会让打开一张老卡越来越慢——它的失败史和重试史全在里面。拆成 `GET /api/tasks/<id>/events` 之后，详情永远是一次轻查询，事件只在「动态」tab 激活时拉。代价是多一个端点，换来的是复杂度不随任务寿命增长。

另一处刻意：`task_events` 对不存在的卡返回 `None`（接口转 404），而不是 `[]`。空列表在图上是「这张卡还没发生过什么」，404 是「根本没有这张卡」——两种状态在界面上要长得不一样，否则拿旧链接打开已删的卡会看到一张空白的「正常」卡。

### 二、主题用令牌，别在组件里写两套色

浅色/深色不是「两套颜色」，是两套**值**绑在同一组**语义名**上（surface/panel/edge/ink/muted/faint/accent/accent-ink）。组件只说「我是 surface」「我是 ink」，由 `@media (prefers-color-scheme: dark)` 决定 surface 到底多深。这样加第三套主题（比如「护眼」「高对比」）只改一处。反例是上一版：badge 里写死 `bg-white/5 text-emerald-300`——深色下能看，浅色下一页白，全崩。把颜色钉在组件里，等于把「哪种主题」这个决定复制到每个组件的每一处。

### 三、拖拽到「任意列」是个谎

最容易顺手实现的功能：卡片拖到「执行中」列 = 改成 running。但 BitLink 的状态由 daemon 驱动，人工只有四个合法动作（取消/重试/审批/打回），「改成执行中」根本不是一个人能做的事——真做出来，用户拖过去，界面变了，daemon 根本不理，下一次快照又弹回去。所以落点规则收到最窄：只有「取消」列能执行落点，其余列弹一句「状态由 daemon 驱动」。**能力边界要照实画出来，哪怕画出来的界面比「看起来能拖」的那个丑。** 代码里把这句理由写进注释，是防后来者「顺手把它补全」。

教训小结：
- 读频繁度不同的数据不要共用一个接口；详情一次读、事件持续长，分开。
- 空结果与不存在要用不同状态码；界面才区分得开「还没」和「没有」。
- 颜色必须是语义令牌的引用，不是组件里的字面量；否则主题一换就崩一片。
- 界面能做的事不得超过后端的合法动作集合；能拖但拖了没用，比不能拖更伤信任。

## 对话页接 agent 的三条经验（2026-11-29，AC33）

- **一次性 CLI 没有审批握手，就别硬造审批卡**：`dsh headless` 的 `--approval-policy` 只有 `ask|never`，没有从 stdin/HTTP 读 yes/no 的通道。「点 Allow 才放行」在它上面做不成真的，硬做只会是视觉假象。工具卡片（真实命令 + 真实输出 + 真实状态）才是这类事件流能诚实提供的价值。
- **续会话的 id 语义要先探明再写**：`--session-id <新 id>` 会报 "does not exist"，必须首轮省略、从 session 事件回填。这类「参数到底能不能带」用一条命令就能探清楚，比读文档可靠。
- **SSE 用 POST 发消息时，收尾要 close_connection**：`fetch` + `ReadableStream` 读流时，若服务端不关连接、又不给 Content-Length，客户端 `read()` 会一直等 EOF 挂住。`Connection: close` + `self.close_connection = True` 是让 final 之后流自然结束的关键。

## 视觉重做：抄对"设计令牌"比抄布局更省事（2026-11-29，AC34）

- **做法**：不重画每个组件，只把 9 个语义令牌（surface/panel/panel-2/edge/ink/muted/faint/accent/accent-ink）的值从通用灰蓝换成 DSH `dsh-claude-style` 的 DeepSeek 品牌卡数值，其余组件因为本来就只用语义令牌，自动跟着变；再补圆角阶梯（4/8/16）与几处结构性改动（三区壳、过程行卡、composer 卡片）。
- **教训一**：令牌化的收益在这里兑现——400+ 行前端只改了 index.css 一处色值 + 若干 rounded 类，观感直接从"通用后台"变成"品牌产品"。
- **教训二（过程行卡 vs 每行一张卡）**：一组工具调用如果每行一张独立描边卡，视觉噪声大、像日志；收成一张卡（1px 外框 + 0.5px 行分隔线 + 36px 行高 + 行尾 chevron）后，读起来像"一次动作的几个步骤"，接近 Claude Code / Orca 的观感。行首不放图标（状态点已足够），减少装饰。
- **教训三（读者气泡用洗色而非品牌实心）**：品牌蓝实心气泡把 accent 用量推到 >10%，违反 STYLE.md 的 palette 规则、也压过正文；换成卡片自带的 bubble 洗色（浅 `#ecf0ff`/深 `#262b36`），正文（ink 色）成为唯一高对比元素，阅读重心回到回答本身。
- **验证**：改视觉不动逻辑，后端 405 条 / 前端 15 条全绿；四页 + 暗色用 headless Chrome 真实点击逐页截图核对（导航 URL 与内容区都确实切换），不是只看深链静态图。

## 工作区连续性：状态属于组件实例，不属当前路由（2026-11-29，AC35）

- **保活不是缓存快照**：对话的草稿、消息数组、流式 busy 与附件都留在各自项目的 `Chat` 实例里。切页只隐藏 wrapper，不卸载组件；若先卸载再从 store 恢复，正在读的 stream、AbortController 与临时 UI 状态很容易漏。代价是 DOM 中存在隐藏 composer，所以浏览器自动化必须按 `getClientRects().length` 选可见实例，不能 `querySelector` 取第一个。
- **导航状态不能分叉**：打开详情时仍允许 Rail 改 `view`，就必须同时清 `selectedTaskId`；否则 URL 和图标说「对话」，内容却还在详情。任何「当前视图优先级」的条件渲染都要警惕这种两个状态各说各话。
- **自动滚底是用户意图，不是数据副作用**：消息增加不等于用户想跳到底。距底 96px 内才跟随；用户向上滚动后，即使 SSE 持续追加，也不能抢回滚动位置。这个阈值是交互提示，不是业务契约，集中在一个判断里即可。
- **按钮存在不等于能力存在**：无处理器的「更多/新建」与只能断开前端读取的「停止」都属于假能力。前者删除，后者在后端没有真实取消 agent 的协议前不展示；和「拖拽只能取消」一样，UI 必须服从真实边界。
- **可访问性要测状态往返**：搜索面板不只测能打开，还测打开后焦点进入、Tab 不逃出、Escape 关闭、焦点回到触发按钮。响应式同理，要同时断言布局方向、实际元素宽度与 `scrollWidth <= clientWidth`，单看截图容易漏掉 1px 溢出。
