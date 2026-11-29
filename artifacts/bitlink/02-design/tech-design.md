<!-- devflow-template: tech-design@1.1 -->
# 技术方案

## 背景与目标

结论：交付一个零第三方依赖的 Python 3 包 `bitlink`，提供 CLI、常驻 daemon、codex 执行器、git worktree 隔离、独立 review 进程、SQLite 状态存储和本机只读看板；目标项目的所有运行数据放在项目目录之外，保证任务执行期间主工作区 `git status` 干净。

目标行为按需求报告的 AC1–AC10 定义。三条硬约束决定了整体形状：单机单用户单仓库、手动启动 daemon、只接一种执行器（codex）。因此不做队列中间件、不做 Web 后端框架、不做登录鉴权，进程间只通过同一份 SQLite 单文件协作。

`D:\DevRepository\BitLink` 当前只有 `artifacts/` 目录，不是 git 仓库，没有代码、测试、构建配置或 CI。本设计是新建，不需要兼容任何既有实现。

## 证据与约束

需求条目：`artifacts/bitlink/01-requirement/requirement-report.md`（AC1–AC10、排除项、默认值、未决问题）。

本机实测（2026-11-25，本次设计过程中执行）：

- `git version 2.56.1.windows.1`。在 `%TEMP%` 建临时仓库后执行 `git init`、`git commit`、`git worktree add -b task/T1 ...`，`git worktree list` 输出两行（主工作区与 `task/T1` 工作区），退出码 0，随后删除临时目录。结论：Windows 下 `git worktree` 可用，需求报告中的未验证推断成立。
- `codex-cli 0.163.0-alpha.11.2`，`codex exec --help` 确认支持 `--json`、`--output-schema <FILE>`、`-o/--output-last-message`、`-C/--cd`、`-s read-only|workspace-write|danger-full-access`、`--worktree`、`--skip-git-repo-check`，子命令有 `resume`、`fork`、`review`。这些是执行器与 review 直接依赖的接口面。
- Python 3.14.0，`sqlite3.sqlite_version` = 3.50.4，支持 WAL、`BEGIN IMMEDIATE`、`mode=ro` URI 打开。
- 环境里的 `python` 命中 `C:\Users\...\WindowsApps\python.exe` 占位程序，执行即退出码 9009；可用的是 `python3.cmd`（Python Launcher）与 `py -3`。后续所有命令和计划都用 `python3`，避免踩这个坑。

仍未验证（写进风险）：

- 真实 `codex exec` 任务未运行（需要登录凭据与网络，且会产生费用），因此 `--output-schema` 在 Windows 路径参数下的实际行为、codex 退出码语义只能按 CLI 帮助与文档设计，需要 IMPLEMENT 阶段做一次最小冒烟。
- Windows 下 `taskkill /F /T /PID` 能否终止 codex 派生的整棵进程树未实测；设计上把它作为主路径并保留 `terminate→kill` 兜底。

用户确认的约束（来自需求报告）：Python 3 标准库优先、零第三方依赖；不自动合并、不自动 push、不自动开 PR；合并前停在待人工处理状态；evidence 为空判失败；状态必须落 SQLite。

术语（后文复用）：
- 任务卡（card）：一张待执行任务的结构化描述，含标题、描述、验收标准、依赖列表。
- 尝试（attempt）：一次执行记录，从派发到结束；同一个任务可以有多次尝试，每次一份 JSONL 原始事件和一份报告。
- 就绪（ready）：已入队、等依赖满足；就绪不等于可立刻派发，还要看依赖门控。
- 依赖门控：只有当 `blocked_by` 里的任务全部 `done` 时才允许派发。
- 熔断：review 连续打回到尝试上限后停止自动重试，转 `blocked` 等人处理。

## 方案

### 数据模型与状态机

SQLite 单文件，开启 `journal_mode=WAL`（daemon 写、看板只读并发）、`foreign_keys=ON`、`busy_timeout=5000`。`meta` 表存 `schema_version`、`project_root`、`base_ref`。

```sql
meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)

tasks(
  id TEXT PRIMARY KEY,              -- uuid4().hex
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  acceptance TEXT NOT NULL,         -- 原样保存，注入执行与 review 提示
  status TEXT NOT NULL,             -- ready/running/review/done/failed/blocked/cancelled
  blocked_by TEXT NOT NULL DEFAULT '[]',   -- JSON 数组，存任务 id
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  timeout_seconds INTEGER,          -- NULL 用全局默认 1800
  block_reason TEXT,
  branch TEXT,                      -- bitlink/<id>
  worktree_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)

attempts(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL,
  phase TEXT NOT NULL,              -- running/completed/failed/timeout/interrupted/rejected/passed
  reason TEXT,
  exec_exit_code INTEGER,
  exec_session_id TEXT,             -- codex JSON 事件里的 thread id
  exec_jsonl_path TEXT,
  report_path TEXT,
  report_summary TEXT,
  review_verdict TEXT,              -- pass/reject/NULL
  review_reason TEXT,
  review_session_id TEXT,
  review_jsonl_path TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  UNIQUE(task_id, attempt_no)
)

events(id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, at TEXT NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, payload TEXT)
```

`attempt_count` 在派发时加 1（不是失败时加）。这样「review 打回后 attempts 加 1」在 AC6 里自然成立：第一次派发后计数为 1，打回再派发变 2，第三次尝试失败时计数已是 3，直接熔断。看板显示的就是「已开始的尝试次数」，语义单一。

状态迁移（全部通过 `Repository.transition(task_id, expect=[...], to=..., **fields)` 完成，SQL 带 `WHERE status IN (...)`，返回 rowcount 是否为 1）：

| 起点 | 事件 | 终点 | 附带动作 |
| --- | --- | --- | --- |
| ready | 依赖全部 done，daemon 派发 | running | 建/复用 worktree 与分支，`attempt_count+1`，插入 attempt |
| running | 报告合法且 evidence 非空 | review | 记录报告路径与摘要 |
| running | 进程非 0 退出、报告缺失/不合法、JSONL 缺失 | failed | `phase` 记原因，`reason` 可查 |
| running | 超时被终止 | failed | `phase=timeout`，不进入 review |
| running | 启动时发现遗留（崩溃） | ready 或 blocked | attempt 标 `interrupted`；`attempt_count < max_attempts` 回 ready，否则 blocked，原因 `interrupted_exhausted` |
| review | verdict=pass | done | 保留 worktree 与分支待人工合并 |
| review | verdict=reject 且 `attempt_count < max_attempts` | ready | 记录 `review_reason`，下次派发复用同一 worktree 与分支 |
| review | verdict=reject 且计数达到上限 | blocked | 原因写 `review_rejected: <最后一次理由>` |
| ready/running/review/failed/blocked | 人工 cancel | cancelled | 终止子进程，`git worktree remove --force`，分支保留 |
| failed/blocked | 人工 retry | ready | 清空 `block_reason`，预算不清零（继续累加，避免无限循环） |
| review | 人工 approve | done | 记录 actor=human 与备注 |
| ready/blocked/failed | 人工 reject | ready | 记录人工理由 |
| ready | 依赖中出现 cancelled/failed/blocked | blocked | 调度扫描时写 `dependency:<id>:<status>` |

「执行失败」与「review 打回」是两条不同路径：review 打回按 AC6 自动回 ready 重试；执行失败（超时、报告不合格、evidence 为空）按 AC4/AC9 的措辞直接判任务 `failed`，交给人工 retry，daemon 不自动重试。差别在于后者通常意味着任务卡本身写得不可执行或环境缺东西，自动重试只会烧 token。备选方案是「执行失败也自动重试到上限」，被否决，理由是该行为会掩盖 AC4 想要暴露的「没有证据」问题，且与 AC9 只要求记录 timeout 的表述不一致。

人工操作与 daemon 的竞争用条件更新解决：daemon 派发时 `WHERE status='ready'`，cancel 时 `WHERE status IN (...)`，两边都只有一个能成功，`rowcount=0` 的一方读到新状态后放弃。AC10 的「daemon 尊重人工结果」由此保证，而不是靠内存标志。

### 依赖与调度

`blocked_by` 在建卡时校验：id 必须存在于库中或同批次卡内，禁止自引用，用 DFS 检测环（含同批次内互相引用），非法则整批拒绝、退出码 2，不落部分数据。

调度每轮做三件事：把依赖已不可恢复（`cancelled`/`failed`/`blocked`）的任务标 `blocked`；用 SQL 找出所有依赖均已 `done` 的 ready 任务，按 `created_at` 升序；可派发数 = 并发上限 − 运行中数量，逐个用条件更新抢占后提交线程池。查询形如：

```sql
SELECT t.* FROM tasks t
WHERE t.status = 'ready'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(t.blocked_by) d
    LEFT JOIN tasks dep ON dep.id = d.value
    WHERE dep.id IS NULL OR dep.status <> 'done'
  )
ORDER BY t.created_at
```

`json_each` 是 SQLite 内置 JSON 函数（3.9+ 起可用，本机 3.50.4 已确认）。这里只做读取判断，不写动态 SQL，参数全部用占位符；表名与列名都是常量，没有拼接用户输入。

并发模型：`ThreadPoolExecutor(max_workers=concurrency)`，每个任务一个线程，线程内用 `subprocess` 跑 codex。默认并发 2、轮询 2 秒、超时 30 分钟、最大尝试 3，全部可被配置文件或 CLI 参数覆盖。

### 进程互斥与崩溃恢复

daemon 启动时对 `<data-dir>/daemon.lock` 取排他锁：Windows 用 `msvcrt.locking(fd, LK_NBLCK, 1)`，其他平台用 `fcntl.flock(LOCK_EX|LOCK_NB)`。拿不到锁立即退出并提示已有实例。选文件锁而不是数据库锁行，是因为进程被杀时操作系统会自动释放文件锁，不会留下需要人肉清理的僵尸锁。

崩溃恢复的结论：**重新入队，但受尝试上限约束**。启动后（拿到锁之后）查询 `status='running'` 的任务，把对应 attempt 标成 `interrupted`、`ended_at` 补齐；`attempt_count < max_attempts` 的任务回 `ready`，否则 `blocked` 并写明 `interrupted_exhausted`。理由：直接转 blocked 会让每次意外断电都需要人工介入；不加约束地重排队会在同一个坏任务上反复烧钱。代价是连续崩溃会消耗重试预算，这一点在看板的 attempts 和 reason 里可见。

优雅退出（Ctrl+C）：停止接受新任务，向所有子进程发终止信号（同超时逻辑），attempt 标 `interrupted`，任务按上面的预算规则回 ready，释放锁后退出。

### 执行器与 worktree

工作区隔离：每个任务一条分支 `bitlink/<task_id>`，从 `meta.base_ref` 指向的提交创建（首次 `init` 时记录 `git rev-parse HEAD`）。worktree 放在项目外：`<data-dir>/worktrees/<task_id>`。数据根目录默认 `%LOCALAPPDATA%\BitLink\<sha1(项目绝对路径)[:12]>`，可用 `--data-dir` 覆盖；项目内不产生任何新路径，`git status` 因此保持干净。

任务结束时的保留策略：

| 结果 | worktree | 分支 |
| --- | --- | --- |
| done | 保留（人工合并要用） | 保留 |
| blocked / failed | 保留（排查证据） | 保留 |
| cancelled | `git worktree remove --force` 后删除目录 | 保留（代码可能有用） |
| 下一次尝试 | 复用同一 worktree 与分支 | 复用 |

`git worktree add` 失败（目录已存在、分支被占用、磁盘权限）时任务直接 `failed`，`reason=worktree_setup_failed`，不消耗 report 流程。

执行器是一个 seam：接口只有 `run(task, worktree_path, attempt_dir, timeout_seconds) -> ExecResult`，返回退出码、JSONL 路径、报告路径和会话 id。当前只有一个 adapter `CodexExecutor`，第二个执行器出现之前不扩接口（一个 adapter 只是假想 seam）。`CodexExecutor` 的实际调用：

```text
codex exec -C <worktree> -s workspace-write --json \
  -o <attempt_dir>/report.json \
  --output-schema <package>/schemas/report.schema.json \
  "<首条提示>"
```

首条提示包含：任务卡 JSON（标题、描述、验收标准）、项目 `AGENTS.md` 的绝对路径（并明确要求先读）、worktree 绝对路径、报告必须写入的结构化要求、禁止提交到 main/禁止 push。stdout 直接重定向到 `<attempt_dir>/events.jsonl`，stderr 到 `stderr.log`，两者路径都写进数据库。

报告 schema（`schemas/report.schema.json`）：`status` 枚举 `completed|failed|blocked`、`summary` 字符串、`evidence` 字符串数组、`files_changed` 字符串数组、`blockers` 字符串数组，`additionalProperties: false`。`evidence` 故意允许空数组：如果 schema 强制至少一条，模型会为了通过校验编造证据。空 evidence 由 daemon 判定并转 `failed`，这是 AC4 的落点。报告解析失败同样判 `failed`。

超时与进程终止：`Popen(..., creationflags=CREATE_NEW_PROCESS_GROUP)`（Windows），超时后先 `taskkill /F /T /PID <pid>`，失败再 `proc.kill()`；POSIX 用 `os.killpg`。结束后无论成败都尝试回收句柄。

会话 id：从 codex JSONL 第一条事件里解析线程 id 并入库，用于证明执行与 review 是两个不同会话（AC5 的可验证证据之一）。

### review

review 是独立子进程，不是线程内调用，也不复用执行会话：

```text
codex exec -C <worktree> -s read-only --json \
  -o <attempt_dir>/review.json \
  --output-schema <package>/schemas/review.schema.json \
  "<review 提示>"
```

提示里给出：验收标准原文、`<attempt_dir>/diff.patch`（daemon 用 `git -C <worktree> diff <base_ref>...HEAD` 预先生成）、`report.json` 路径、任务标题与描述，要求按验收标准逐条判断，找不出证据就 reject。`-s read-only` 保证它不能改代码。review schema：`verdict` 枚举 `pass|reject`、`reason` 字符串、`findings` 数组（每项含 `severity`、`message`）。

review 换不换模型：结论是**不强制换，模型名做成配置**。本机只有 codex 一个 CLI，要求的是「不同进程、只读沙箱、不同会话」，不是「不同模型」；配置项 `exec.model`、`review.model` 默认留空走 CLI 默认，将来有第二个模型时不用改代码。

### CLI

入口为 `python3 -m bitlink`，另提供根目录 `bitlink.cmd` 包装（Windows 优先），不依赖 pip 安装。所有命令共用 `--project`（默认当前目录）、`--data-dir`、`--json`。

| 命令 | 行为 | 退出码 |
| --- | --- | --- |
| `bitlink init` | 校验是 git 仓库，建数据目录与库，记录 `base_ref` | 0 成功 / 3 非 git 目录 |
| `bitlink add --file cards.json` | 批量建卡，整批事务，校验依赖与环 | 0 / 2 校验失败 |
| `bitlink list [--status ready]` | 表格或 JSON 列表 | 0 |
| `bitlink show <id>` | 任务、每次尝试、最近报告摘要、日志路径 | 0 / 3 不存在 |
| `bitlink cancel <id>` | 置 cancelled，通知 daemon 终止 | 0 / 4 状态不允许 |
| `bitlink retry <id>` | failed/blocked → ready | 0 / 4 |
| `bitlink approve <id>` | review → done，写人工备注 | 0 / 4 |
| `bitlink reject <id> --reason` | → ready，写人工理由 | 0 / 4 |
| `bitlink daemon` | 常驻调度 | 0 / 3 已有实例 / 3 非 git 仓库 |
| `bitlink dashboard` | 只读看板 | 0 / 3 端口占用 |

人工命令只改数据库，不直接杀进程；daemon 在每条任务进入下一阶段前重读状态，发现 `cancelled` 就终止子进程并跳过后续阶段。这是「命令与 daemon 解耦」的最低成本做法。

### 看板

结论：用标准库 `http.server.ThreadingHTTPServer`，不引入 FastAPI。理由：需求只有两个只读页面和两个 JSON 读接口，`http.server` 足够；FastAPI 会带来第三方依赖、ASGI 运行时和打包成本，与「零依赖、可分发」冲突。代价是要自己处理线程与转义，这两点在单文件几百行内可控。

看板独立进程运行，用 `sqlite3.connect("file:<db>?mode=ro", uri=True)` 打开数据库，从连接层面保证只读。绑定 `127.0.0.1:8787`（默认），`--host 0.0.0.0` 需显式指定并打印警告。

| 方法 路径 | 用途 |
| --- | --- |
| `GET /` | 任务列表：id、标题、状态、attempts、最近报告摘要、updated_at |
| `GET /tasks/<id>` | 详情：任务卡、尝试时间线、报告摘要、review verdict 与理由、日志路径 |
| `GET /api/tasks` | 列表 JSON |
| `GET /api/tasks/<id>` | 详情 JSON |
| 其他 | 404；非 GET 返回 405 |

自动刷新用 `<meta http-equiv="refresh" content="5">`，满足 AC8 的 10 秒要求，不写前端脚本。所有来自数据库的文本经 `html.escape` 输出；页面无外链资源。写接口一律不存在，避免「只读」变成口头承诺。

### 兼容性与配置

配置文件 `<data-dir>/config.json`，键：`concurrency`(2)、`poll_interval_seconds`(2)、`timeout_seconds`(1800)、`max_attempts`(3)、`exec.model`(null)、`review.model`(null)、`dashboard.port`(8787)。CLI 参数优先于配置文件。库表用 `meta.schema_version` 记版本，打开时按版本顺序执行幂等迁移（`CREATE TABLE IF NOT EXISTS` + `ALTER TABLE` 升级），首个版本为 1。

## 影响范围

新增文件（全部新建，不改动任何既有代码）：

- `bitlink/__init__.py`、`bitlink/__main__.py`、`bitlink/cli.py`：入口与参数解析。
- `bitlink/config.py`：路径推导、配置合并、数据目录定位。
- `bitlink/db.py`：连接、WAL、迁移、`Repository`（transition/claim/查询）。
- `bitlink/cards.py`：任务卡解析、依赖校验与环检测。
- `bitlink/worktree.py`：worktree 与分支的创建、复用、清理。
- `bitlink/executors/base.py`、`bitlink/executors/codex.py`：执行器 seam 与 codex 适配。
- `bitlink/review.py`：review 提示构造、调用与结果解析。
- `bitlink/daemon.py`：锁、恢复、调度循环、超时终止、优雅退出。
- `bitlink/dashboard.py`：只读 HTTP 服务与 HTML/JSON 渲染。
- `bitlink/schemas/report.schema.json`、`bitlink/schemas/review.schema.json`。
- `bitlink.cmd`：Windows 启动包装。
- `tests/unit/`、`tests/integration/`、`tests/helpers/`：见验证策略。

数据影响：运行时在项目外生成数据库、日志、worktree；目标仓库内只新增 `bitlink/*` 分支，不修改被跟踪文件。接口影响：新增本机 HTTP 只读接口（见上表），实施阶段必须按模板生成 `artifacts/bitlink/03-code/api-docs.md` 并列入计划（任务 T11）。

兼容性：全新工具，无存量数据迁移；`schema_version` 为将来升级留口。外部依赖：仅 git 与 codex CLI，版本要求写进 `bitlink init` 的启动检查（git ≥ 2.5 才有 worktree，codex 需支持 `--output-schema`）。

## 风险与对策

- 高：真实 codex 行为与设计不符（`--output-schema` 在 Windows 路径失效、退出码语义不同、报告写不出来）。对策：IMPLEMENT 阶段先跑一个最小任务做冒烟并记录实际命令与输出；报告缺失或解析失败按 failed 处理，不会污染 review；路径全部用绝对路径并对空格加引号。
- 高：超时后子进程树残留，继续占用 worktree。对策：`taskkill /T /F` 为主路径，`terminate→kill` 兜底；下一轮派发前检测 worktree 是否仍被占用，占用则判 failed 并保留下日志。
- 中：两个 daemon 同时跑，同一任务双执行。对策：文件排他锁 + 数据库条件更新双保险；锁随进程死亡自动释放，避免僵尸锁。
- 中：Windows 路径长度限制与杀毒软件锁文件导致 `git worktree add/remove` 失败。对策：worktree 放在短路径下（`%LOCALAPPDATA%\BitLink\<12位哈希>`），失败转 failed 并保留原因，不重试。
- 中：任务描述或项目文件里含指令，诱导执行器或 review 越权。对策：review 只读沙箱；执行提示明确禁止 push/合并；残余风险（执行阶段本来就允许写代码）接受并记录。
- 中：日志无限增长（每次尝试一份 JSONL + diff）。对策：报告与事件按尝试目录分片，`bitlink show` 只给路径；首版不做自动清理，在看板显示总占用，留给人工。
- 低：SQLite 并发读写冲突。对策：WAL + `busy_timeout=5000` + 写操作短事务；看板用只读 URI。
- 低：看板 HTML 注入（任务标题或报告含标签）。对策：统一 `html.escape`，页面不引入外部脚本。
- 低：依赖成环或指向不存在任务，导致任务永远不派发。对策：建卡时整批校验（含同批次引用），失败退出码 2，不写半批数据。

## 回滚方案

工具本身不修改目标仓库的被跟踪文件，回滚成本低：

1. 停 daemon，确认无运行中子进程。
2. 删除数据目录（`%LOCALAPPDATA%\BitLink\<哈希>`），数据库、日志、worktree 一并消失；如 worktree 目录残留，执行 `git worktree prune`。
3. 删除 `bitlink/*` 分支：`git branch -D bitlink/<id>`（逐个或 `git branch --list "bitlink/*" | ...`）；已合并的可保留。
4. 移除新增的 `bitlink/` 包、`bitlink.cmd`、`tests/`，仓库回到原状。

数据层面没有生产数据，删库即回滚；`schema_version` 机制保证未来升级时可用「降级脚本 + 备份文件」处理，本次不需要。首版发布前若发现设计缺陷，直接改表结构并把版本重置为 1 是允许的，因为不存在需要兼容的存量库。

## 验证策略

项目当前没有任何测试、构建脚本或 CI（根目录只有 `artifacts/`），所以测试层级从零建立，用标准库 `unittest`，不引入 pytest、不引入浏览器 E2E 框架。分三层：

- 单元测试（`tests/unit/`）：报告与 review 的 JSON 校验、`cards.py` 的依赖校验与环检测、状态迁移的条件更新（并发两次 transition 只有一次成功）、看板 HTML 转义与 meta refresh 周期、配置合并优先级、路径哈希推导。全部纯内存或临时目录，不启动进程。
- 集成测试（`tests/integration/`）：临时目录里 `git init` 建真仓库，注入 `FakeExecutor`（按脚本写合法的 `report.json` 与 `events.jsonl`，不调用 codex）和 `FakeReviewer`（返回预设 pass/reject），跑真实 daemon 调度循环与真实 SQLite，覆盖 AC1、AC2、AC3、AC4、AC6、AC7、AC9、AC10。看板用真 `ThreadingHTTPServer` 起在随机端口，用 `http.client` 请求，覆盖 AC8。
- CLI 契约测试（`tests/integration/test_cli.py`）：`subprocess` 调用 `python3 -m bitlink ...`，断言退出码、stdout JSON 与数据库状态，覆盖 AC1、AC10 的命令面。

真实 codex 的端到端不在自动化范围内：需要登录、网络与费用，且模型输出不稳定，不适合当回归测试。改为在 IMPLEMENT 阶段执行一次手工冒烟（建一张只做 `git status` 的卡，观察 worktree、events.jsonl、report.json、review.json 落盘），命令与观察结果记进 `03-code/change-report.md`。AC5 的「不同进程、只读沙箱」用可验证证据代替模型行为：断言 review 命令行含 `-s read-only`、`review_session_id` 与 `exec_session_id` 不同、两份 JSONL 都存在于不同路径。

高风险项对应的层级：状态机并发（单元 + 集成）、崩溃恢复（集成，构造 running 行后重启 daemon）、超时终止（集成，`FakeExecutor` 睡 2 秒配 1 秒超时）、依赖门控（集成）、看板只读与转义（单元 + 集成）。

## 增量设计：对话层与契约升级（2026-11-29）

上一轮交付后新增两块内容：把「一句话交给 agent 去做」的对话层并入主干，以及三条契约级升级（验收可测性 lint、review 归因、结构化证据）。本节记录设计取舍，实现细节见 `03-code/change-report.md`。

### 对话层的定位与边界

结论：做成「本机中枢 + 串行 worker」，不做多用户服务、不做权限体系。理由：第一个真实用户就是作者本人，一条消息进来先判定再执行，串行已经够用；引入鉴权、并发与多租户会把一个自用工具变成半个平台，成本远高于收益。

| 边界 | 取值 | 理由 |
| --- | --- | --- |
| 监听地址 | 默认 `127.0.0.1:8788` | 本机服务；`--host 0.0.0.0` 保留但无鉴权，属已知风险 |
| 并发 | 单线程 worker，每 0.5 秒认领一条 | 一条消息可能改整个仓库，串行才不会互相打断 |
| 存储 | `<BitLink 根>/hub.sqlite`（`BITLINK_HOME` 可覆盖） | 与任务库（`<data-dir>/bitlink.db`）分开：中枢记录「谁说了什么」，任务库记录「做得怎么样」 |
| 失败处理 | 落库为 failed + 原因，不自动重试 | 重试会把一次错误变成三次；人工看原因再决定重发 |

### 消息生命周期

`pending → classifying → executing → done | failed`，每一步都是条件更新（CAS），`Router` 负责判定与执行，失败也写回 `messages.error` 与 `decisions`。

关键设计：**认领必须按 id**。`claim_next_message()` 摘的是队列最早一条，`bitlink say` 若复用它，就会替队列里更早的消息跑掉执行，甚至改到别的项目。因此新增 `claim_message(id)`；两个入口并存——`serve` 的 worker 用「最早一条」，`say` 用「指定 id」。

关键设计：**中间态必须有回收者**。进程崩在 `classifying/executing`（含 Ctrl+C）后消息不会再被认领，所以 `serve` 启动时调 `reclaim_stale(5400)`，把逾龄消息放回 `pending` 并写 `error="reclaimed: ..."`。用时间阈值而非 pid 判活，因为中枢库可能被另一个进程的 `serve` 共用，pid 归属不可靠。阈值内仍可人工改回 `pending`。

阈值口径：单轮最坏耗时 = 执行超时 1800 秒 + 复审超时 1800 秒 = 3600 秒，阈值必须**严格大于**它（取 5400 秒，多 1800 秒收尾余量）。若取等号，正在跑复审的消息会在第 3600 秒被判定逾龄并抢回队列，同一消息被执行两次。

### 契约升级的三处取舍

1. **验收可测性 lint 只告警不拒绝**。正则判不全（「README 里写明端口」是可测的，但没法用关键词穷举），硬拒的代价（合法卡被挡）高于漏警的代价（review 时判 reject 并归因 `criteria`）。三条入口都接：`add`、`plan`、`say` 的任务模式。
2. **`category` 只在 reject 上强制**，缺失或非法落 `unknown`。语义是「谁该为这次打回负责」：`parse` 卡本身有问题、`execute` 实现偏离、`criteria` 验收标准本身无法验证。pass 也带 category 时清空，避免统计口径混入噪声。
3. **证据对象化，但兼容旧字符串**。`{command, exit_code, output_digest}` 让 review 能二次校验而不是复述；磁盘上的历史报告只能读不能改，所以字符串证据被包装成「有摘要、无命令」的形态，显示为「不可复核」，而不是报错。判据是「至少一条同时具备命令与退出码」（`has_verifiable_evidence`），只写在 prompt 里不够——review 提示必须显式告知可复核性，并要求「无」时 reject。

### 风险与对策（本节新增）

- 中：`bitlink say` 的判定与执行零重试，codex 抽风一次就得人工重发。对策：接受；`messages.error` 与 `decisions` 记录了原因，重发成本是一行命令。
- 中：`reclaim_stale` 的 1.5 小时阈值对超长任务可能误判。对策：执行与复审结束后都会刷新 `updated_at`，正常一轮最长 1 小时，落在阈值内；只有进程真的消失（崩了或被 kill）才会逾龄。真正跑满 1.5 小时仍未收尾的消息会被回收，属可接受的极端情况，人工可再发一次。
- 低：`serve --host 0.0.0.0` 无鉴权。对策：文档标注为已知边界，默认回环；需要远程访问时由使用者自己在前面加代理。
- 低：`say` 与 `serve` 同时跑会争抢队列（`say` 只认自己那条，不会偷；但两条消息可能各自被执行）。对策：`say` 只认领自己那条后，其余消息仍归 `serve`；这本来就是设计意图（两台「消费者」各取所需）。

### 验证策略（本节新增）

- 自动化：新增 14 条用例，覆盖「按 id 认领」「陈旧回收」「只读不改盘」「原子写」「500 JSON」「worker 存活」「可复核性进 prompt」，全部走真实 SQLite 与真实 HTTP，不用 mock 数据库。
- 手工（真实 codex，不进回归）：AC0 单卡从 `ready` 到 `done`；AC2 两张依赖卡依次以依赖卡提交为基线叠加。这一步此前只有假执行器证据，本轮补上真实链路。

### 增量修正：根目录只有一处解析

`BITLINK_HOME` 是唯一的根目录覆盖点，同时决定中枢库 `hub.sqlite` 与各项目数据目录的位置。

| 位置 | 解析者 | 说明 |
| --- | --- | --- |
| 中枢库 | `bitlink/hub.py:home_dir` → `config.home_dir` | 只转发，不自己读环境变量 |
| 项目数据目录 | `bitlink/config.py:default_data_dir` | `<home>/<sha1(项目路径)[:12]>` |
| 中枢扫项目 | `bitlink/hub.py:scan_projects` | 扫 `<home>` 下每个含 `bitlink.db` 且 `meta.project_root` 非空的目录 |

取舍：显式 `--data-dir` 仍然优先于默认路径（测试与多实例场景需要），但默认路径只在 `config.home_dir` 里算一次。

### 增量设计：评分（2026-11-29）

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| 分数范围 | 0-100 整数 | 粗到能画趋势、粗到模型不用斟酌小数点；跟 LoopForge 的粗分口径一致，便于外部对照 |
| 缺分哨兵 | `-1` | 用 0 会把「模型没写分」记成「判 0 分」，趋势图和失败分布都会被污染 |
| schema 是否 required | 否 | `--output-schema` 是强校验，把它设成 required 会让「模型漏写一个字段」升级成整轮 review 失败；缺一个分比丢一次尝试便宜 |
| 评分与判定关系 | 评分不参与判定 | 判定必须基于可复核证据（AC13），分数是事后观察指标；让分数影响判定会把「证据」退化成「感觉」 |
| 落点 | `attempts.review_score` | 与 `review_category` 同表同粒度，趋势统计和归因统计可以一条 SQL 出来 |

边界：分数只写不读，不参与重试预算、不影响 category 归一化。

## 增量设计：小 diff 静态闸门（2026-11-29）

路线里 P1 第四条：审查成本与执行成本 1:1（实测各约 3.5 分钟），改一行文档的卡也要付一次审查钱。

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| 默认开关 | `review.small_diff_lines = 0`（关闭） | 跳过 reviewer 等于放弃语义审查，必须是显式选择；升级后行为不变 |
| 计口径 | 新增+删除行，不含 `+++`/`---`/`@@` | 数文件头会把「改一个字符」算成 4 行，阈值失去意义 |
| 判什么 | diff 非空、`files_changed` 与 diff 文件集一致、至少一条可复核证据 | 三条都能机器判，且都属于「错了不该放过」 |
| 不判什么 | 改得对不对、是否符合验收标准的精神 | 静态闸门替代不了 reviewer，所以只在小改动上省 |
| 结论落库 | `attempts.review_mode = static/model`（schema v6） | 事后能回捞「哪些卡没经过 reviewer」，也能算省了多少次审查 |
| 打分 | 静态判定不给分（`review_score = -1`） | 没跑 reviewer 就没有评分依据，给 0 或高分都是假数据 |

边界：报告本身不合约（`load_report` 报错）时**不**交给闸门，仍走 reviewer —— 闸门只回答「改动是不是自洽的」，报告结构问题仍归 reviewer 判。空 diff 也不进闸门（交给 reviewer 或按契约失败），避免用「0 行改动」冒充「检查过了」。

验证：单元 `tests/unit/test_staticgate.py`；集成 `tests/integration/test_daemon.py` 四条（小 diff 跳过 reviewer、未声明文件打回、超阈值仍走 reviewer、默认关闭）；真实 codex 一张卡（README 追加一行，阈值 40）—— `review_mode=static`、`review_session=None`、attempt 目录下没有 `review.json`/`review.jsonl`，单卡耗时 36 秒（同规模卡走 reviewer 约 100 秒）。

## 增量设计：慢环（经验回流，2026-11-29）

路线里 P1 第三条：planner 提示词写死，历史失败经验不回流。前提是 P0 的归因已落地——没有 `review_category` 时回流全是噪音。

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| 回流什么 | 按归因分组的次数 + 最多两条近期样例（卡标题 + 打回理由，单条截到 160 字） | 给模型「这类卡错过几次、上次怎么错的」就够；原文全塞会吃掉提示词预算 |
| 谁来决定注入 | `plan.lessons`（默认 5，0 关闭） | 经验本身可能过时，能一键关掉才有对照 |
| 可见性 | `bitlink lessons [--json]` 打印注入内容 | 慢环最容易变成「悄悄改了提示词」，必须能被人查 |
| 版本 | `PLANNER_PROMPT_VERSION` 从 `planner-2026-11-29.1` 升到 `.2` | 这一版与上一版唯一差异就是经验段，通过率变化可以归因到它 |
| 不做 | 不改写提示词、不训练、不自动删除「错的经验」 | 自改提示词是另一个量级的事，先把可观测做对 |

边界：只读旧库（缺 `review_category`）时全部归 `unknown` 并照常输出；`unknown` 过大的时候说明归因链本身没跑起来，这本身就是信号。经验只影响**拆卡**，不影响执行与复审。

## 增量设计：派发优先级（2026-11-29）

路线 P2 第二条：卡多了以后没有插队手段，只能删卡重加。

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| 字段 | `priority` 整数，缺省 0，允许负数 | 负数天然表达「排在普通卡之后」，不需要引入「高/中/低」第二套等级概念 |
| 生效位置 | `CLAIM_QUERY` 的 `ORDER BY t.priority DESC, t.created_at, t.id` | 只在认领时排序；依赖门控仍是 SQL 里的 `NOT EXISTS`，优先级不能越过依赖 |
| 校验 | 必须是整数，`bool` 也拒绝 | Python 里 `True == 1`，不显式拒绝的话 `"priority": true` 会被静默当成 1 |
| 落库 | `tasks.priority INTEGER NOT NULL DEFAULT 0`（schema v7） | 默认值让旧库迁移不需要回填逻辑 |
| 可见性 | `list` 列 `prio`、`show` 打 `priority:`、看板首页加「优先」列 | 能插队就必须能看出谁插了队，否则顺序变化无从解释 |

边界：优先级相同的卡仍按创建顺序，保证可预期；`plan` 产出的卡默认不带 priority（模型没有理由猜紧急程度）；未实现「运行中抢占」——已开始的卡不会被更高优先级的卡打断。

## 增量设计：隔离强度可核对（2026-11-29）

路线 P2 第三条。原状：daemon 启动时打一行警告说明 bypass 会失去沙箱，但**事后无法核对某次执行到底有没有沙箱**——日志会被滚掉，库里没有痕迹。

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| 记在哪 | `attempts.exec_sandbox` / `attempts.review_sandbox`（schema v8） | 与一次尝试绑定；任务级聚合会丢掉「同卡第 1 次 bypass、第 2 次 service」这种变化 |
| 记什么值 | 配置里的原值（`bypass` / `service` / 空串=未配置） | 不自造枚举，避免与 codex 的沙箱名不一致 |
| 静态闸门 | `review_sandbox` 记空串 | 没启动 reviewer 就没有复审沙箱，写 `service` 会伪造「复审过」 |
| 可见性 | `show` 逐条打印；`stats` 与看板给「无沙箱执行」计数 | 安全口径要能一句话答出来：跑了多少次没有沙箱 |
| 不做 | 不阻止 bypass，不改默认值 | bypass 在 Windows 上常是唯一能跑的选项（沙箱服务写出的产物 ACL 读不到）；能做的是让代价可见 |

边界：非 Windows 下该配置为空串，统计数为 0；`multi-agent` 并发时每条 attempt 各记各的。

## 增量设计：浏览器看板（2026-11-29，AC25）

`bitlink serve` 从「消息入口」扩成「消息入口 + 看板服务」，但保持单一进程、单一端口：浏览器打开 `127.0.0.1:8788/` 就能看到所有项目的卡。

| 决定 | 选择 | 理由 |
| --- | --- | --- |
| 前端形态 | Vite + React + TS + Tailwind，构建产物由 Python 托管 | 看板是纯只读视图，不需要 Node 服务；产物是静态文件，交给已有的 ThreadingHTTPServer 即可 |
| 实时通道 | SSE + **整份快照**，不是逐条增量事件 | 看板只几十条卡，整份重发成本可忽略；增量合并一旦漏事件，界面会永久停在旧状态，而这正是这类界面最贵的 bug |
| 快照生成 | 后台线程每 1 秒重算 + 指纹比对，变了才广播 | 用内容指纹而不是 `generated_at` 判断变化，避免每秒推一次空更新 |
| 详情加载 | 抽屉打开时按卡片 id 单独取 | 快照要保持小；attempts 可能有终端输出摘要，不适合全量推送 |
| 数据库连接 | 每个项目一条 `mode=ro` 只读连接 | 与看板一致：客户端永远不能写；旧库缺列时靠 `PRAGMA table_info` 兜，不跑迁移 |
| 前端退路 | `?sse=0` 走 2 秒轮询 | 代理/公司网关掐长连接时，SSE 会静默失败，需要一条明确可用的降级路径 |

关键边界：
- 一个项目库读不出来时，快照里该项带 `error` 字段，其余项目照常；整个 `/api/board` 不因此 500。
- 订阅时先推当前快照，客户端不必「先 GET 再连」，否则两步之间的变更会丢。
- 订阅者队列满时丢最旧的一条，保证留在队列里的是最新状态。
- 静态资源：`index.html` 不缓存，带 hash 的资源长缓存；`/api/` 前缀优先于静态匹配；路径穿越一律 404。

风险与未做：
- 每 1 秒对各项目库做一次只读查询，项目很多时会有可观 IO；当前规模（个位数项目）不构成问题，超过几十个项目需要改成按项目订阅或拉长间隔。
- 看板仍只读：卡片不能在界面上拖动改状态、不能审批。写操作要等「谁有权改」这件事定下来再说。

## 增量设计：看板写操作（2026-11-29，AC26）

看板从只读变成可写，需要回答三个问题：谁能写、写什么算合法、写完界面怎么信。

### 信任边界

| 层 | 判定 | 理由 |
| --- | --- | --- |
| 连接层 | 来源地址是回环（`127.0.0.0/8`、`::1`、`::ffff:127.0.0.1`）→ 放行 | 本地单人工具，身份已由操作系统确定；能连上回环端口的人本来就能读数据目录 |
| 连接层 | 非回环 → 要求 `X-BitLink-Token` 且服务端配了 `serve.token` | 给显式的跨机出口（容器转发、局域网调试），而不是默认裸奔 |
| 连接层 | 非回环且服务端没配 token → 一律 403 | 「没配」必须按最严处理，否则「忘了配」等于静默开放 |
| 业务层 | `repo.transition(expect=[...])` | 状态机是唯一真相，前端隐藏按钮只是提示 |

不做用户系统：加登录不会提高这里的安全性（能连端口的人已经能读库），只会制造「关掉鉴权」的动机。

### 动作契约

| 动作 | 允许的当前状态 | 目标状态 | 必须携带 |
| --- | --- | --- | --- |
| `approve` | `review` | `done` | 可选 `note` |
| `reject` | `ready` / `blocked` / `failed` / `review` | `ready`（未超预算）或 `blocked` | 必填 `reason` |
| `retry` | `failed` / `blocked` / `review` | `ready` | — |
| `cancel` | `ready` / `running` / `review` / `failed` / `blocked` | `cancelled` | — |

四个动作都写一条 `events`（`actor=human`，`type=<action>`，payload 带 reason/note），与状态迁移同一事务完成——人工判断的上下文必须留下来，慢环回流和事后追责都靠它。

### 已知边界

- `running` 的卡被 cancel 后，daemon 正在跑的那次执行不会被立刻杀掉，它会在收尾时发现任务已不是 `running` 而丢弃结果（既有 `_aborted` 闸门）。看板上的状态会先变，进程稍后才停——这个不一致是刻意的，杀了执行会留下半成品 worktree。
- 前端不做乐观更新：动作成功后等 SSE 快照。代价是最多 1 秒的延迟，换来的是「界面显示的每个状态都来自服务端」。

## 增量设计：界面整页化（2026-11-29，AC28–AC32）

前端从「单看板页 + 抽屉」扩成「三区壳 + 多页」，是为对齐 HiFox 的信息密度（实测整页 8px 边距、圆角 8px 描边、图标轨 56px、侧栏 280px、卡片列表列 320–340px）。原则没变：**数据继续走只读连接，写操作只走 AC26 的动作端点**。

### 页面与路由

| `?view=` | 内容 | 数据 |
| --- | --- | --- |
| `board`（默认） | StatsBar 指标带 + 分列看板 + 右侧折叠列 | `/api/board` 快照 |
| `inbox` | 三 tab：收件箱 / 稍后 / 已清理 | 快照里的 tasks + 本机 snooze |
| `stats` | 指标大卡片栅格 | `project.stats` |
| `settings` | 只读展示 path / data_dir / 版本 + 改配置指引 | 快照 |

`?view=` 用 `replaceState` 写回（不新增历史记录，避免后退键在页面间循环）。`?task=<id>&project=<path>` 是详情深链：先按 project 定住活动项目，再打开那张卡——不靠「最近活跃项目」猜，否则分享的链接会打开别人的库。

### 事件流（AC28）

新增 `dashboard.task_events(conn, task_id)` 与 `GET /api/tasks/<id>/events`。为什么单列接口而不塞进 `/api/tasks/<id>`：事件随任务跑得越久越多，混进详情会让「打开一张老卡」越来越慢；详情只在打开时读一次，事件是持续增长的。

payload 在库里是 JSON 字符串，接口解码成对象返回；解不出来原样给字符串（`test_undecodable_payload_returned_as_raw`）。任务不存在回 404 而非空列表——「不存在的卡」和「还没事件的卡」在 UI 上是两种状态，不能都渲染成「暂无动态」。

### 主题令牌（AC30）

`index.css` 的 `@theme` 给浅色默认值（surface #f4f4f5 / panel #fff / edge #e4e4e4 / ink #1a1a1a / muted #6b7280 / faint #9ca3af / accent #5b8cff / accent-ink #fff），`@theme` 之外用 `@media (prefers-color-scheme: dark){:root{…}}` 覆盖为深色系。组件一律引用 `var(--color-*)`，`dark:` 变体交给 Tailwind v4 默认的 media 策略——不在组件里写死两套色值，否则加第三个主题时要改遍全库。

### 拖拽只做「取消」（AC31）

状态由 daemon 驱动，人工只有四个合法动作（AC26）。把「拖到任意列=改状态」实现出来会制造界面能改一切的假象。所以落点规则收到最窄：只有「取消」列是可执行落点，其余列给 callout 说明为什么不行。代码注释写明这是刻意限制，防止后来者「顺手补全」。

### 详情整页化（AC32）

详情从叠加抽屉改为内容区整页（`App` 在选中任务时用 `<TaskDetail>` 替掉 `<Sidebar>+内容区`）。抽屉的问题是小屏上盖住看板、事件流只能看一条。整页后左主区可滚动、右属性栏钉住动作按钮，长事件流不再挤。`TaskDrawer` 保留为 `export { TaskDetail as TaskDrawer }` 的兼容壳，避免旧 import 断。

### 增量设计：对话页（2026-11-29，AC33）

**目标**：复刻 Orca 接入 agent 后的对话页——消息气泡 + 工具卡片 + 输入框，对着当前项目仓库真跑 agent。

**后端 `bitlink/chat.py`**：`build_command(config, cwd, session_id, user_text)` 拼 `dsh --patch <yml> --profile headless --json --approval-policy never [--session-id id] <text>`；`run_turn(...)` 用 `subprocess.Popen` 跑子进程，逐行读 stdout 的 NDJSON，回调 `emit(dict)`，返回 `(final, resolved_session)`。关键点：
- `--session-id` **首轮不能给**（dsh 要求续一个已存在的会话，给新 id 报 "does not exist"）；首轮省略，从 `session` 事件取回真实 id，服务端按项目路径缓存，后续轮带上。
- 默认模型用 `--patch` 覆盖 `agent-default-model` 为 `magpie / workbuddy/deepseek-v4.1-flash`（本机网关免 key），因为 headless 刻意禁用凭据服务、默认的 deepseek-official 会缺 key。
- `dsh` 在 Windows 是 `dsh.cmd`，`Popen` 必须拿完整路径（`shutil.which` 返回它）。

**服务端**：`POST /api/chat`（body `{project, text}`）校验项目后，直接以 `text/event-stream` 逐事件回推，`Connection: close` 让流式响应在 final 后正常结束（否则客户端 `read()` 一直等 EOF）。session id 存在 `Handler._chat_sessions`（按 realpath 归一）。

**前端 `Chat.tsx`**：`fetch` POST + `ReadableStream` 读 SSE（EventSource 只能 GET）。按事件类型更新最后一条助手消息：text 追加、tool_call 追加卡片、tool_result 按 callId 更新卡片状态与输出、error 显示错误条。工具卡片可点开看命令与输出。

## 增量设计：视觉系统（DeepSeek 品牌卡，2026-11-29，AC34）

- **令牌来源**：取 DSH `dsh-claude-style` 插件 `docs/STYLE.md` 的 DeepSeek 品牌卡。前端所有组件只消费语义令牌（surface/panel/panel-2/edge/ink/muted/faint/accent/accent-ink + bubble/code-bg/hover），换主题只改 `web/src/index.css` 一处。
- **色值**（浅 / 深）：surface `#fbfcff`/`#13161d`、panel `#ffffff`/`#1b1e26`、panel-2 `#f7f9ff`/`#13161d`、edge `#e6ebf5`/`#23262e`、ink `#131416`/`#f4f9ff`、muted `#646871`/`#acb5c0`、faint `#a7abb3`/`#656e79`、accent `#4d6bfe`/`#6a84ff`、accent-ink `#fbfcff`/`#0b0d10`、bubble `#ecf0ff`/`#262b36`、hover `#f0f1f4`/`#2b2f37`。
- **形状**：圆角阶梯 4/8/16px；行内元素 6px、任务卡 12px、composer/统计卡 16px、badge pill。深色分隔线 0.5px（`border-t-[0.5px]`），浅色 1px 描边。
- **过程行（对话）**：一组 tool_call 收成一张卡——1px 外框、8px 圆角、每行 36px、12px 内缩、行间 0.5px 分隔、行首状态点（无图标）、行尾 chevron；输出展开可点到全展开。设计理由：每行一张独立卡会把"一次动作的步骤"读成"多条日志"，收成一张卡更接近 Claude Code / Orca。
- **气泡**：读者用卡片 `bubble` 洗色而非 accent 实心（accent 用量需 <10% 可见元素，实心蓝会压过正文）。
- **布局**：左（56px 轨 + 268px 栏）| 右（40px 顶栏 + 内容区）；选中任务整页详情，侧栏收起。

## 增量设计：工作区连续性与可访问性（2026-11-29，AC35）

- **导航只有一个事实源**：`navigate(view)` 同时更新视图、清空 `selectedTaskId` 并关闭移动抽屉。任务详情不再是覆盖导航的另一种应用状态，Rail 的激活项、URL 与内容区始终一致。
- **按项目保活对话**：`App` 为每个项目常驻一个 `Chat`，外层仅切换 `hidden` / `flex`。不采用卸载后重挂或把草稿复制到全局 store：前者会丢失消息与请求状态，后者会把同一组件状态复制成两个事实源。代价是隐藏项目也保持少量组件与选项数据；自动化查询必须选可见元素。
- **滚动服从阅读意图**：用 ref 保存「距底 <96px」这一用户意图，消息更新只在跟随时滚底；向上滚动立即暂停跟随并显示「回到最新」，点击或发送新消息恢复。不要在 effect 里无条件写 `scrollTop=scrollHeight`。
- **Markdown 用 React 节点渲染**：`Markdown.tsx` 只识别段落、列表、粗体、代码与 http(s) 链接，输入一律作为文本节点，不引入 `dangerouslySetInnerHTML`。首版刻意不支持完整 CommonMark，避免为本地工作台引入大而重的渲染/消毒依赖。
- **响应式边界**：768px 以下隐藏桌面项目栏，顶栏入口打开带真实遮罩的抽屉；详情在 `lg` 以下改为上下排列，属性栏限制高度并独立滚动。375px 下 composer 工具栏允许自然换行，不用横向滚动掩盖空间不足。
- **可访问性**：搜索面板是对话框而非普通绝对定位 div；打开保存并移动焦点，Tab 在面板内循环，关闭恢复触发点。faint 改为浅 `#6f7580` / 深 `#8e97a3`，对主画布分别达到 4.52:1 / 6.12:1。

## 增量设计：turn 注册表与真实进程取消（2026-11-29，AC36）

- **定位**：每轮生成有独立 `turn_id`；后端以 `(conversation_key(cwd), turn_id)` 注册 `{process, cancelled}`。`stop_turn` 只设置目标 entry 的取消事件并终止对应进程，不持全局锁执行杀进程。
- **进程树**：Windows 使用 `taskkill /PID <pid> /T /F`；POSIX 使用 `start_new_session=True` 与 `os.killpg`。超时或 `OSError` 回退 `proc.kill()`。stdout 读取或 `proc.wait()` 区域发生 `BaseException` 时先清理进程再继续抛错，覆盖 SSE 客户端断开。
- **事件契约**：`/api/chat` 接收并透传 `turn_id`；取消后事件流以 `cancelled` 收尾，不伪造 `final`。`POST /api/chat/stop` 返回 stopping，未知 turn 404、空 turn 400。`_ACTIVE` 在 finally 中只删除同一 entry，避免误删新轮注册。
- **界面 settling**：composer 发送/停止共用位置；停止请求与 SSE cancelled 都把运行工具转为 cancelled、清除 busy 和流式光标。用户主动停止不显示连接错误，也不把工具标成失败。

## 增量设计：对话刷新连续性（2026-11-29，AC37）

- **两套存储按生命周期分开**：消息、草稿、附件属于「项目的历史」，放 `localStorage`（key `bitlink.chat.v1:<data_dir>`），所有标签页共享；活动 `turn_id` 属于「这一页正在跑的事」，放 `sessionStorage`（key `bitlink.turn.v1:<data_dir>`）。如果把 turn_id 也塞进 localStorage，新开一个标签页会读到别的标签页正在跑的轮次，一挂载就把它停掉——这是本轮刻意避免的跨标签页误杀。sessionStorage 同标签页刷新保留、跨标签页隔离，正好对应「刷新恢复」的语义。
- **恢复要如实，不美化**：`loadStoredChat` 把 `done=false` 的助手消息标 `interrupted=true`，其中 `status="running"` 的工具改 `interrupted`。UI 分别显示「页面刷新，输出未完整接收」「已中断 · N 步未完成」「中断 运行命令」。不能把它恢复成成功（会伪造已完成），也不能恢复成「已停止」（用户没点停止，停止是主动行为）。
- **卸载时序是核心难点**：页面刷新会中断 SSE 的 `reader.read()`，`send` 的 `finally` 在卸载过程中先执行。首版在这里无条件 `forgetActiveTurn`，结果 pagehide 与下一次 mount 都读不到 turn_id，后端进程继续跑——真实浏览器验证抓到的正是这个 bug。修正为 `finished` 标志：只有 `while` 正常读到 EOF 才 `finished=true` 并清除；异常/中断路径改为 `rememberActiveTurn`，把停止责任交给 pagehide 或下一次挂载。
- **三重停止兜底**：① 用户点「停止生成」直接 POST；② `pagehide` 用 `navigator.sendBeacon`（`fetch` 在卸载中不可靠）；③ 恢复页面时 mount effect 再幂等 POST 一次，成功后清记录。未知/已结束的 turn 返回 404 也视为「已结束」，请求 `.then` 即清 key，避免每次刷新重复请求。
- **存储配额要有上限**：localStorage 约 5MB，工具输出是最容易失控的部分。历史只保留最近 `MAX_STORED_MESSAGES=100` 条，单条 `tool.result` 最多 `MAX_STORED_RESULT_CHARS=4000` 字符，超出截断并追加「…（历史记录已截断）」。截断只发生在写入存储的副本上，当前会话内存里的完整输出不受影响。
- **读取顺序防御**：pagehide 先 `readActiveTurn(project)` 再回退 `activeTurnRef.current`，因为卸载时 `finally` 可能已把 ref 置空；mount 只读 sessionStorage，不读 ref。

## 增量设计：daemon 非阻塞派发（2026-11-29，AC38）

- **认领与执行分离**：`tick()` 只负责 `_block_unrecoverable_dependencies()`、按 `count_by_status([running, review])` 算空闲槽、`claim_ready()` 和提交到常驻线程池，然后立即 `return claimed`。旧实现把 `future.result()` 放在 `tick()` 的 `with ThreadPoolExecutor` 里，语义是「一次 tick 必须等这一批任务全部跑完」；单卡默认超时 1800 秒，期间主循环完全停摆。调度器的职责是分配资源，不是替执行器等结果。
- **常驻池与并发上限**：线程池在首次 `_submit()` 时创建，`max_workers=max(1, self.concurrency)`、`thread_name_prefix="bitlink-task"`；future 放进带锁的 `_futures` 集合，`add_done_callback(self._forget_future)` 自动移除。`claim_ready()` 已把卡从 ready 置 running，而 `free_slots` 按 running+review 计数，因此数据库层的并发上限仍然成立。
- **主循环等待策略**：有任务在跑时 `wait(futures, timeout=poll_interval, return_when=FIRST_COMPLETED)`，任一任务完成就醒来；空闲时 `sleep_fn(poll_interval)`；`poll_interval<=0` 用 0.01 秒防忙等。`max_iterations` 只数「派发批次」（本次 tick 有认领，或当前没有在跑任务），不数空转轮询；否则慢卡会把预算耗在等待上，重试和下游卡永远轮不到。
- **收尾顺序**：`_shutdown_pool()` 必须在 `repo.close()` 之前执行，否则收尾中的 worker 还会访问已关闭的数据库连接。正常退出等所有 future 自然结束；stop 路径走有界 `_drain_futures` 并终止；只有 `self._stop` 为真时才 `recover_running()`，避免把正常完成的任务误收敛。
- **中断路径**：`tick()` 的提交窗口与 `_process()` 都捕 `KeyboardInterrupt`，先 `self.stop()` 再抛；`_drain_futures` 的兜底从 `Exception` 改为 `BaseException`，确保 worker 抛出的中断不会逃出收尾路径。
