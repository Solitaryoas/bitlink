# API 接口文档

## 变更概览

新增本机只读看板 HTTP 接口 4 个：`GET /`、`GET /tasks/<id>`、`GET /api/tasks`、`GET /api/tasks/<id>`。全部为新增，无修改或删除；没有外部调用方，不涉及旧版本兼容。服务由 `bitlink dashboard` 独立进程启动，默认绑定 `127.0.0.1:8787`。每个请求用只读 SQLite（`mode=ro`）连接渲染页面与 JSON，不提供任何写接口；只读连接打开失败直接返回 `500`，不会回退到读写连接。

本次为列表补充 `status` 查询参数：`GET /` 与 `GET /api/tasks` 均支持按状态精确匹配，合法值为 `ready/running/review/done/failed/blocked/cancelled`；未知值返回 `200` 空列表，缺省或 `status=` 等于不过滤。列表页顶部同时新增“全部 + 7 个状态”链接行，点击状态链接跳转到 `/?status=<status>`。本次仅新增参数解析与页面链接，未改变只读实现、5 秒刷新、错误码与响应格式。

## 通用约定

- 协议：HTTP/1.1，仅 `GET`。`POST`、`PUT`、`PATCH`、`DELETE` 一律返回 `405`，响应头带 `Allow: GET`。`/api/*` 的 405 响应体为 JSON `{"error": "method not allowed", "allow": "GET"}`；页面路径的 405 为纯文本 `405 Method Not Allowed`。
- 认证：无。服务默认只监听回环地址，靠网络隔离而不是鉴权保护数据；用 `--host 0.0.0.0` 显式开放时 CLI 会打印警告。
- 响应类型：HTML 页面为 `text/html; charset=utf-8`，JSON 接口为 `application/json; charset=utf-8`，错误文本为 `text/plain; charset=utf-8`。
- 编码：UTF-8，正常响应带 `Content-Length`。
- 自动刷新：两个 HTML 页面都含 `<meta http-equiv="refresh" content="5">`，即 5 秒刷新一次。
- 只读实现：服务进程不持有任何读写连接（包括 keepalive）；每个请求用 `file:<path>?mode=ro` 打开，并执行 `PRAGMA query_only=ON` 作为第二道保险。`mode=ro` 打开失败（例如 WAL 的 `-shm` 缺失、文件权限不足）时直接返回 `500` 文本错误，不回退到读写连接。
- 安全：所有来自数据库的文本经 `html.escape` 输出；页面不引用任何外部资源（无外链 CSS/JS/字体）。
- 错误格式不统一是刻意保留的：HTML 页面、未知路径与数据库错误返回纯文本；`/api/tasks` 与 `/api/tasks/<id>` 的 404/405 返回 JSON，便于脚本消费。
- 任务 id：建卡时限定 `[A-Za-z0-9_-]{1,64}`，不含路径分隔符；路径参数需 URL 编码。

## 接口

### GET /

- 用途：任务列表页，展示 id、标题、状态、attempts、最近一次报告摘要、block_reason、updated_at。
- 权限：无。
- 请求：无路径参数；可选查询参数 `status`，按任务状态精确匹配，合法值为 `ready/running/review/done/failed/blocked/cancelled`；未知值返回 `200` 空列表；缺省或 `status=` 等于不过滤；无请求体。
- 响应：`200`，`text/html; charset=utf-8`。表格前有 `<p class="status-links">` 链接行，即“全部 + 7 个状态”共 8 条链接：`全部` 指向 `/`，每个状态指向 `/?status=<status>`（如 `/?status=failed`），点击后为按该状态过滤的列表页。表格列固定为 `id`、`标题`、`状态`、`attempts`（显示为 `attempt_count/max_attempts`）、`最近报告摘要`、`block_reason`、`updated_at`；`id` 链到 `/tasks/<id>`；页脚显示任务总数与刷新周期。
- 错误：数据库读取异常返回 `500` 纯文本；非法方法返回 `405`。
- 兼容性：新增页面，无既有调用方。

### GET /tasks/&lt;id&gt;

- 用途：单任务详情页，展示任务卡字段、尝试时间线与日志路径。
- 权限：无。
- 请求：路径参数 `id` 为任务 id（`uuid4().hex` 或建卡时指定的 id），需 URL 编码。
- 响应：`200`，`text/html; charset=utf-8`。任务卡键值表字段：`id`、`标题`、`状态`、`attempts`、`blocked_by`、`block_reason`、`分支`、`worktree`、`创建时间`、`更新时间`、`验收标准`、`描述`；「尝试时间线」表格列为 `#`（attempt_no）、`phase`、`exit`（exec_exit_code）、`报告摘要`（report_summary）、`review verdict`、`review 理由`（review_reason）、`events.jsonl`、`review.jsonl`。
- 错误：任务不存在返回 `404` 纯文本 `404 任务不存在`；数据库异常 `500`；非法方法 `405`。
- 兼容性：新增页面，无既有调用方。

### GET /api/tasks

- 用途：任务列表 JSON，供脚本或后续前端消费。
- 权限：无。
- 请求：无路径参数；可选查询参数 `status`，按任务状态精确匹配，合法值为 `ready/running/review/done/failed/blocked/cancelled`；未知值返回 `200` 空列表 `{"tasks": []}`；缺省或 `status=` 等于不过滤；无请求体。
- 响应：`200`，`application/json; charset=utf-8`，对象含唯一字段 `tasks`，数组按 `updated_at` 倒序。

  ```json
  {
    "tasks": [
      {
        "id": "22739357968e4d24968897cb610fdb3c",
        "title": "冒烟任务",
        "status": "ready",
        "attempt_count": 0,
        "max_attempts": 3,
        "block_reason": null,
        "updated_at": "2026-11-25T15:37:40.215450+00:00",
        "report_summary": null
      }
    ]
  }
  ```

  字段说明：`status` 取 `ready/running/review/done/failed/blocked/cancelled`；`report_summary` 取该任务 attempt_no 最大且非空的报告摘要，没有则为 `null`；`block_reason` 无阻塞时为 `null`。
- 错误：数据库异常 `500` 纯文本；非法方法 `405`，`application/json`，体为 `{"error": "method not allowed", "allow": "GET"}`，响应头带 `Allow: GET`。
- 兼容性：新增接口，无既有调用方。

### GET /api/tasks/&lt;id&gt;

- 用途：单任务详情 JSON，含任务卡全部字段与全部尝试记录。
- 权限：无。
- 请求：路径参数 `id`，需 URL 编码。
- 响应：`200`，`application/json; charset=utf-8`。顶层为 `tasks` 表整行：`id`、`title`、`description`、`acceptance`、`status`、`blocked_by`（字符串数组）、`attempt_count`、`max_attempts`、`timeout_seconds`、`block_reason`、`branch`、`worktree_path`、`created_at`、`updated_at`；附加字段 `attempts` 为数组，按 `attempt_no` 升序。

  ```json
  {
    "id": "22739357968e4d24968897cb610fdb3c",
    "title": "冒烟任务",
    "description": "只读看板冒烟",
    "acceptance": "列表里能看到这张卡",
    "status": "done",
    "blocked_by": [],
    "attempt_count": 1,
    "max_attempts": 3,
    "timeout_seconds": null,
    "block_reason": null,
    "branch": "bitlink/22739357968e4d24968897cb610fdb3c",
    "worktree_path": "C:\\Users\\<user>\\AppData\\Local\\BitLink\\<hash>\\worktrees\\22739357968e4d24968897cb610fdb3c",
    "created_at": "2026-11-25T15:37:40.205000+00:00",
    "updated_at": "2026-11-25T15:39:02.115000+00:00",
    "attempts": [
      {
        "id": 1,
        "task_id": "22739357968e4d24968897cb610fdb3c",
        "attempt_no": 1,
        "phase": "passed",
        "reason": null,
        "exec_exit_code": 0,
        "exec_session_id": "019a...",
        "exec_jsonl_path": "C:\\Users\\<user>\\AppData\\Local\\BitLink\\<hash>\\attempts\\2273...\\1\\events.jsonl",
        "report_path": "C:\\Users\\<user>\\AppData\\Local\\BitLink\\<hash>\\attempts\\2273...\\1\\report.json",
        "report_summary": "补上了 README 说明",
        "review_verdict": "pass",
        "review_reason": "验收标准逐条满足",
        "review_session_id": "019a...",
        "review_jsonl_path": "C:\\Users\\<user>\\AppData\\Local\\BitLink\\<hash>\\attempts\\2273...\\1\\review.jsonl",
        "started_at": "2026-11-25T15:37:41.000000+00:00",
        "ended_at": "2026-11-25T15:39:02.000000+00:00"
      }
    ]
  }
  ```

  字段说明：`phase` 取 `running/completed/failed/timeout/interrupted/rejected/passed`；`review_verdict` 取 `pass/reject` 或 `null`；`exec_session_id` 与 `review_session_id` 来自两次不同 codex 进程的 JSONL 事件，正常情况下不相等。
- 错误：任务不存在返回 `404`，`application/json`，体为 `{"error": "task not found", "id": "<id>"}`；数据库异常 `500` 纯文本；非法方法 `405`，`application/json`，体为 `{"error": "method not allowed", "allow": "GET"}`。
- 兼容性：新增接口，无既有调用方。

## 与测试的对应关系

`tests/integration/test_dashboard.py` 分别请求 `/`、`/tasks/T`、`/api/tasks`、`/api/tasks/T`，并断言 `200`、列表页含 `content="5"`、详情页含 review 理由与日志路径、`POST /` 返回 `405` 纯文本、`POST /api/tasks` 返回 JSON 405、未知路径与未知任务返回 `404`、标题里的 `<script>` 被转义为 `&lt;script&gt;`、页面不含 `http://`/`https://` 外链；`test_readonly_connection_is_query_only` 与 `test_dashboard_open_readonly_rejects_insert` 直接尝试 `INSERT`/`UPDATE`，断言只读连接抛 `sqlite3.OperationalError`；`test_list_api_survives_daemon_closing_database` 断言 daemon 正常关闭数据库后看板仍能返回列表；`test_readonly_open_failure_returns_500_without_write_fallback` 断言只读连接打开失败直接 `500`、不回退读写连接。本次参数解析由 `test_list_tasks_status_filter`、`test_list_api_status_filter_with_value`、`test_list_api_status_filter_unknown_value_returns_empty`、`test_list_api_status_blank_equals_unfiltered`、`test_list_api_status_absent_returns_every_task` 覆盖，另有 `test_html_list_status_filter_with_value`、`test_html_list_status_unknown_and_blank` 覆盖页面过滤；链接测试 `test_list_page_has_all_status_links` 与 `test_failed_filter_keeps_status_links_and_only_failed_tasks` 断言链接行共 8 条链接（`全部` 的 `href="/"` 加 7 个 `href="/?status=<status>"`）。

## 中枢服务接口（`bitlink serve`，实验特性，2026-11-29）

本组接口来自对话层实验（`bitlink/hub.py`、`bitlink/router.py`、`bitlink/server.py`）：外部消息先落中枢库，再由后台单线程 worker 串行判定与执行。它和看板是两条独立链路——看板只读任务库 `<data-dir>/bitlink.db`，中枢服务读写中枢库 `<BitLink 根目录>/hub.sqlite`（可用环境变量 `BITLINK_HOME` 覆盖根目录），默认绑定 `127.0.0.1:8788`。

### 通用约定

- 协议：HTTP/1.1，响应体一律 JSON（`application/json; charset=utf-8`）；无认证，默认只监听回环地址。
- 请求体：仅 `POST /say` 读取，上限 64 KiB（`bitlink/server.py:10` 的 `MAX_BODY`）；用 `utf-8-sig` 解码以容忍 BOM；顶层必须是对象。
- 方法与路径：`GET` 查询、`POST /say` 投递；其他路径或其他方法一律 `404`（本服务不区分 405）。
- 队列语义：`/say` 落库即返回 `202`，执行由 `Worker` 每 0.5 秒认领一条（`bitlink/server.py:9` 的 `WORKER_INTERVAL`），消息状态 `pending → classifying → executing → done | failed`；队列串行，前一条执行结束才处理下一条。
- 中间态回收：`serve` 启动时调用 `hub.reclaim_stale(5400)`，把停在 `classifying`/`executing` 超过 1.5 小时的逾龄消息放回 `pending` 并写 `error="reclaimed: 上次执行未收尾，已放回队列"`，同时打印回收条数。
- 错误响应：handler 捕获所有异常，统一回 `500` + `{"error": "internal"}`（不把 traceback 抛给客户端）；`Worker` 单次认领失败只记 `last_error` 并继续循环，不退出线程。

### GET /health

- 用途：存活探针。
- 响应：`200`，`{"ok": true}`。

### GET /projects

- 用途：列出已知项目与会话。
- 响应：`200`，`{"projects": [{"path", "name", "data_dir"}], "conversations": [{...}]}`。
- 项目来源：扫描中枢根目录下每个含 `bitlink.db` 且 `meta.project_root` 指向现存目录的子目录（`hub.scan_projects`），不维护额外注册表；按 `path` 字典序排序。
- 会话来源：`conversations` 表按 `last_used_at` 倒序，最多 50 条；每行带 `source`（`hub` = 中枢 `/say` 会话，`chat` = 对话页 dsh 会话）。

### GET /messages

- 用途：最近消息列表。
- 响应：`200`，`{"messages": [{"id", "text", "project_hint", "status", "error", "created_at", "updated_at"}]}`，按 `created_at` 倒序，最多 20 条（`HubStore.list_messages` 默认 `limit=20`，本接口未暴露分页参数）。

### GET /messages/&lt;id&gt;

- 响应：`200`，`{"message": {...}, "decision": {...} | null}`；`decision.result` 若是 JSON 字符串会被解析成对象后返回。
- 错误：不存在返回 `404`，体为 `{"error": "messages.not_found"}`。

### POST /say

- 请求体：`{"text": "非空字符串", "project": "可选，字符串"}`。
- 响应：`202`，`{"message_id": "<32 位 hex>", "status": "pending"}`。
- 错误：`400`，体为 `{"error": "..."}`，取值包括「text 不能为空」「project 必须是字符串」「请求体过大」「请求体不是合法 JSON：…」「请求体顶层必须是对象」；未知路径返回 `404`，体为 `{"error": "not_found"}`。

### CLI 对应

- `bitlink serve [--host 127.0.0.1] [--port 8788]`：启动后先打印「中枢服务已启动：http://…」；端口占用等 `OSError` 转为退出码 3（环境不满足，得先腾出端口）并提示「中枢服务启动失败：…」。
- `bitlink say "<文本>" [--file F] [--no-wait] [--timeout 1800] [--project P]`：`--project` 是硬约束——判定器只会看到这一个项目（会话清单也过滤到该项目），`mode=task` 时执行目录同样是它；P 解析不到时立刻退出码 3 且不入队（`hub.sqlite` 都不会建）。候选项目 = `scan_projects()` 扫到的 + 显式 `--data-dir` 指向的那个（`init --data-dir X` 的库不在根目录下）。默认同步等待直到 `done`/`failed` 并打印判定与结果，等待期间**只认领自己那条消息**（`hub.claim_message`），不会被队列里的其他消息顶掉；`--no-wait` 只入队（退出码 0）；等待超时与消息执行失败均返回退出码 4（`EXIT_STATE`：环境没问题，但没拿到可接受结果），与「环境不满足」的 3 区分开；`--json` 输出 `{"message", "decision"}` 或 `{"message_id", "status"}`；router 回传的 lint 警告以「警告：…」打印。

### 已知边界（与实现和测试一致）

- 认领只取 `pending`（`bitlink/hub.py` 的 `claim_next_message`）：进程若崩在 `classifying`/`executing`，消息会停在中间态；恢复靠 `serve` 启动时的 `reclaim_stale`（阈值为 `STALE_MESSAGE_SECONDS = 5400`（严格大于执行 1800 + 复审 1800 的单轮最坏耗时）），阈值以内仍可人工把状态改回 `pending`。用时间阈值而非 pid 判活，因为中枢库可能被另一个进程的 `serve` 共用。
- `Worker.run_once` 捕获异常只记 `last_error`（`bitlink/server.py`），不重试，因为 `Router` 已把失败写进 `messages`/`decisions`；循环体本身也包了 try，认领阶段的异常（如 DB 锁超时）不会让线程退出。
- 中枢库是单连接 + 线程锁（`check_same_thread=False` + `HubStore._lock`，`bitlink/hub.py:82`、`bitlink/hub.py:143`），HTTP 线程与 worker 共享一个连接，靠锁串行；这会限制吞吐，但保证事务边界简单。
- 覆盖测试：`tests/unit/test_hub.py`（落库、认领、并发认领单赢家、会话 upsert）、`tests/unit/test_server.py`（`/health`、`/projects`、`/say` 校验与 202、未知路径 404、worker 串行）、`tests/unit/test_router.py`（命令拼装、超时、模式解析）；CLI 侧由 `tests/integration/test_cli.py` 中 `say` 的入队、同步等待与失败退出码用例覆盖。

## 契约变更（2026-11-29，P0 三项）

### report.json 的 `evidence` 由字符串数组改为对象数组

- 元素结构：`{"command": string, "exit_code": integer | null, "output_digest": string}`；`bitlink/schemas/report.schema.json` 中只有 `output_digest` 必填，其余键按 `additionalProperties: false` 限定。
- 兼容输入：`_normalize_evidence_item`（`bitlink/report.py`）接受别名 `cmd/exit/output/digest`，把字符串形式的数字 `exit_code` 转成整数；字符串证据被包装为 `{"command": "", "exit_code": null, "output_digest": "<原文>"}`；命令与摘要都为空的条目直接丢弃。
- 写回：`load_report(path, persist=True)` 校验通过后把规范化后的 payload 覆盖写回同一路径（同目录 `.tmp` + `os.replace`，原子替换），保证磁盘上的报告就是被判定过的形态；`persist=False` 供只读者使用——`bitlink show` 与 review 提示构造都走这条路，不会改写历史证据。
- 判据：`has_verifiable_evidence` 要求至少一条证据的 `command` 非空且 `exit_code` 非 `None`；evidence 为空的报告仍按 AC4 直接判 `failed` 且不进入 review；review 提示词明确「命令为空或退出码缺失的证据不可复核，不能仅凭它判 pass」。

### review.json 增加 `category`

- 取值：`parse`（卡片本身有问题）、`execute`（实现偏离）、`criteria`（验收标准本身有问题）。
- 归一化：`verdict` 非 `reject` 时恒为 `""`；`reject` 时缺失或非法值落为 `"unknown"`（`bitlink/review.py` 的 `_normalize_category`）。
- 落库：`attempts.review_category`，`SCHEMA_VERSION = 3`，v2 库在 `migrate()` 中 `ALTER TABLE` 补列。
- 可见性：`bitlink show` 打印 `review_category=`，并对最近一次报告给出 `evidence=N 条，可复核` / `不可复核（缺命令或退出码）` / `0 条（按契约应判失败）` 摘要。

### acceptance 可测性 lint

- `bitlink/cards.py` 的 `lint_acceptance` 对每条 acceptance 做关键词匹配（命令、退出码、HTTP 状态码、断言、文件扩展名等），命中不到则产生警告。
- 只告警不拒绝：`bitlink add` 与 `bitlink plan` 把警告放进 JSON 的 `warnings` 键，文本模式把「警告：第 N 张卡…」打到 stderr，退出码仍为 0；理由是正则可测性判不全，误拒的代价高于漏警。

### review 契约新增 `score`

`review.json` 的判别对象多了一个可选字段：

```json
{"verdict": "pass", "score": 88, "reason": "...", "findings": []}
```

- `score`：0-100 整数，表示「这次改动达成验收标准的程度」，100 = 每条验收标准都有可复核证据。**只用于趋势观察，判定仍看 `verdict`**。
- 解析规则：能转成 0-100 整数才采纳；`true`/非数字/越界/缺失一律记 `unknown`（库里 `review_score = -1`）。用 -1 而不是 0，是为了让「没给分」和「给 0 分」在统计里能分开。
- 落库：`attempts.review_score`（数据库 schema v4，旧库打开时自动补列）。
- 可见处：`bitlink show <id>` 的 `review_score=` 一行、看板任务页尝试时间线的「分数」列；两处都把缺分显示成 `unknown`。

### 聚合统计接口与命令

| 入口 | 形态 | 说明 |
| --- | --- | --- |
| `GET /api/stats` | JSON | 看板的统计接口，只读连接，与首页「统计」块同一份实现 |
| `GET /` | HTML | 首页在任务表上方渲染「统计」块 |
| `bitlink stats` | 终端文本 | 每次一行指标，便于 `grep` |
| `bitlink stats --json` | JSON | 键名与 `/api/stats` 完全一致 |

字段：

```json
{
  "tasks_total": 8,
  "by_status": {"done": 8},
  "done": 8,
  "first_pass": 7,
  "first_pass_rate": 0.875,
  "avg_attempts": 1.12,
  "avg_review_score": null,
  "reviewed_without_score": 9,
  "reject_categories": {"unknown": 1},
  "avg_attempt_seconds": 194.6
}
```

- `first_pass_rate` = `attempt_count <= 1` 的 done 任务 / done 任务；没有 done 任务时为 `null`。
- `avg_review_score` 只统计 `review_score >= 0` 的 attempt，`null` 表示这一列还没有数据（旧库或功能上线前）。
- `reviewed_without_score` 统计已 review 但没给分的 attempt，用来发现提示词失效。
- `reject_categories` 按 `review_category` 分组，缺列时全部归 `unknown`。
- 旧库缺 `review_score` / `review_category` 列时不会报错，也不会把缺失渲染成 0。

## 版本号（`bitlink show` 可见）

产物分三个版本号，各自独立、只增不改：

| 字段 | 含义 | 写入时机 |
| --- | --- | --- |
| `plan_schema_version` | 卡的结构版本（整数） | 建卡时（`add` / `plan --apply` / `say` 的 task 模式） |
| `planner_prompt_version` | planner 提示词版本 | 只有 planner 产出的卡才有；手写卡为空串 |
| `template_version` | 执行模板版本 | 每次执行开始时写到 attempt 上 |

它们与库的 `schema_version` 不是一回事：那一个描述库结构（迁移用），这三个描述产物出处。`bitlink show` 会打印 `plan_schema_version:`、`planner_prompt_version:`，以及每条尝试的 `attempt_template=`。

Python 侧唯一来源是 `bitlink/versions.py`；`versions.as_dict()` 给需要一次性输出三者的地方（事件、报表）。

## 派发优先级（2026-11-29）

卡可选带 `priority`：整数，缺省 `0`，允许负数（负数等于排在普通卡之后）。它**只影响派发顺序**，不影响能否派发——依赖没完成的卡，优先级再高也不会被认领。

| 入口 | 表现 |
| --- | --- |
| `add --file` / `plan --apply` / `say` 的 task 模式 | 卡 JSON 里可带 `priority`；非整数（含 `true`/`false`）整批拒绝，退出码 2 |
| daemon 认领 | `ORDER BY priority DESC, created_at ASC, id`：先按优先级降序，同优先级回到「先来先跑」 |
| `bitlink list` | 多一列 `prio` |
| `bitlink show` | 多一行 `priority:`（旧库缺列时显示 0） |
| 看板 `GET /` | 任务表多一列「优先」 |

未实现：运行中抢占。已经在跑的卡不会因为来了更高优先级的卡而被打断。

## 隔离强度（2026-11-29）

每次尝试记录执行与复审各自使用的沙箱模式，事后可核对：

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `exec_sandbox` | `bypass` / `service` / 空串 | 执行 agent 的沙箱模式（`exec.windows_sandbox`） |
| `review_sandbox` | `service` / 空串 | 复审进程的沙箱模式；静态闸门判定（未启动 reviewer）为空串 |

`bitlink show` 逐条打印 `exec_sandbox=` / `review_sandbox=`；`bitlink stats` 与看板统计给「无沙箱执行」次数（`exec_sandbox = 'bypass'` 的尝试数）。非 Windows 下两者为空串、计数为 0。

## 看板接口与静态托管（2026-11-29，AC25）

`bitlink serve` 同时是看板服务：静态站点在 `web/dist`，接口在 `/api/` 下，全部只读。

| 入口 | 说明 |
| --- | --- |
| `GET /`、`GET /<任意前端路由>` | 回 `web/dist/index.html`（`no-store`）；`web/dist` 不存在时退回 JSON 404 |
| `GET /assets/*` | 构建产物，`Cache-Control: public, max-age=31536000, immutable`；文件不存在回 404 JSON |
| `GET /api/board` | 全量快照：`{generated_at, projects:[{path,name,data_dir,tasks[],stats,error}]}` |
| `GET /api/events` | SSE，首帧即当前快照；内容有变化再推一份完整快照（`event: snapshot`），空闲时每 15 秒发 `: keep-alive` |
| `GET /api/tasks/<id>?project=<path\|data_dir\|name>` | 单卡详情：`{project, task:{...,attempts[]}}`；缺 `project` 或识别不到回 400 `project.required`，卡不存在回 404 `tasks.not_found` |
| `GET /api/tasks/<id>/events?project=<path\|data_dir\|name>` | 单卡事件流：`{events:[{id, at, actor, type, payload}]}`，按事件 id 升序；`payload` 已由 JSON 字符串解码为对象（解不出原样给字符串）；缺 `project` 回 400 `project.required`，卡不存在回 404 `tasks.not_found`，卡存在但无事件回 `{events: []}` |
| `GET /api/tasks/<id>/live?project=…` | 单卡实时快照（2026-11-30，AC44）：`{project, task:{...,attempts[]}, events[], pipeline, generated_at}`，一次请求同时拿到任务、状态变化与流水线，供详情页轮询；`project` 取值与错误码同上一行 |

JSON 细节：
- `tasks[]` 是 `tasks` 表的整行加上 `last_summary`（最近一次有摘要的 attempt）与 `last_verdict`（最近一次复审结论）；旧库缺列时字段为空，不补默认值。
- `stats` 与 `GET /api/stats`、`bitlink stats` 同一份实现（`dashboard.summary_stats`）。
- 单个项目库不可读时该项目的 `error` 有值、`tasks` 为空，其余项目不受影响；接口仍是 200。
- `GET /api/tasks/<id>` 自 2026-11-30 起额外带 `pipeline`（见下节）。

### 任务流水线（2026-11-30，AC44）

`bitlink/pipeline.py` 只读地把一张卡「从排队到提交」整理成五个阶段，不写库、不改 daemon：

- 阶段固定为 `queued` 排队 → `worktree` 准备工作区 → `exec` 执行 → `review` 复审 → `commit` 提交；每个阶段 `state` ∈ `done` / `active` / `failed` / `skipped`（不经过，例如静态闸门没有复审会话、执行失败后不再复审）/ `pending`。
- 时间与状态全部来自已有产物：排队 = `created_at` → 最近一次 attempt 的 `started_at`；准备工作区 = `attempts/<task>/<n>/events.jsonl` 的创建时间；执行 = `report.json` 的修改时间；复审 = `review.jsonl` 创建 → `attempts.ended_at`；提交 = `done` 事件。重试的卡按最新一次 attempt 判定，不会被第一次 `claimed` 事件带偏。
- `activity` 是 agent 这一刻在做什么：解析执行日志（复审进行中则读 `review.jsonl`），`item.started` / `item.completed` 按 `item.id` 配对，给出 `in_progress`（进行中的条目，最多 3 条）、`last_command`、`last_message`、`counts`（命令 / 改动 / 思考 / 搜索各自完成数）。日志单次最多读 8 MB、保留最近 200 条，每条文本截到 400 字。
- 出现位置：`GET /api/board` 与 `GET /api/sessions` 里**只有 `running` / `review` 的卡**带 `task.pipeline`，且是精简版（去掉阶段用时与日志条目，只留阶段状态、`current` 与「正在做什么」），避免看板快照随日志增长；`GET /api/tasks/<id>` 与 `/live` 给完整版（含 `activity.log`）。
- 每个阶段自 2026-11-30 起带 `agent` / `model`（2026-11-30，AC45）：`queued`=调度器、`worktree`=git worktree、`exec`=Codex（模型取 `config.exec.model`，缺省为 `null` 表示用默认模型）、`review`=Codex 复审或静态闸门（静态闸门无模型）、`commit`=git；确定性步骤的 `model` 为 `null`。看板右侧「执行流水线」侧边栏据此显示每张在跑的卡当前阶段与处理它的 agent/模型。
- `current` 只指向进行中的阶段，没有进行中的阶段时为 `null`；前端据此在详情页显示「正在 <阶段> <动作>」「停在 <阶段> <原因>」或「已走完全部阶段」。
- 详情页轮询间隔：卡在 `running` / `review` 时 1.5 秒，其余 6 秒；`/live` 不可用（后端重启中或旧版本）时放慢到 5 秒并显示「实时更新不可用」，同时退回打开时取到的一次性详情，不白屏。

只读之外唯一可写入口（2026-11-29，AC26）：

| 入口 | 说明 |
| --- | --- |
| `POST /api/tasks/<id>/actions` | 人工干预：body `{action, project, reason?, note?}`，`action` ∈ `cancel / retry / approve / reject`；成功回 200 `{result:{task_id,action,from,to}}` |

错误一律是 `{error, detail}`：

| 状态码 | `error` | 触发 |
| --- | --- | --- |
| 400 | `project.required` | 缺 `project` 或识别不到；**不写库** |
| 400 | `action.unknown` | 动作名不在四个之内（`detail` 列出可选值） |
| 403 | `write.forbidden` | 来源不是回环地址，且未带 `X-BitLink-Token` 或服务端没配 `serve.token` |
| 404 | `tasks.not_found` | 卡不存在 |
| 409 | `state.not_allowed` | 当前状态不允许该动作（`detail` 带当前状态与动作名） |
| 500 | `internal` | 未预期异常（不把 traceback 漏给客户端） |

授权口径：写操作的边界画在连接层，不看 body 里的自述身份。回环地址（`127.0.0.0/8`、`::1`、`::ffff:127.0.0.1`）直接放行；其它来源必须在 `config.json` 里配 `serve.token`，请求带同名头才算数。服务绑非回环地址又没配 token 时，`bitlink serve` 启动会打印警告，此时所有跨机写操作都会被拒——宁可不能用，也不要不设防地能用。

前端行为约定：
- 连接态三档：`connecting` / `live` / `offline`（EventSource 自身重连，`offline` 时界面显示并给「重连」按钮）。
- `?sse=0` 改为 2 秒轮询 `GET /api/board`，用于代理掐断长连接的场景。
- `?project=<path>` 与 `?task=<id>` 支持深链：换项目、看某张卡都能直接给链接（选择同时记进 `localStorage`）。
- 抽屉里的动作栏按状态给按钮，打回必须填原因、取消要点两次；动作成功后不本地改状态，等 SSE 推来的新快照，失败把服务端 `detail` 原样显示。

### 对话接口（2026-11-29，AC33）

`POST /api/chat`，body：`{"project": "<path|data_dir|name>", "text": "<用户消息>", "mode": "chat|dispatch", "conversation_id": "<可选，指挥会话 id>"}`（`mode` 可省略，默认 `chat`；`dispatch` 见下节「对话页派发任务」；`conversation_id` 见下节「多指挥会话」）。
- 响应 `Content-Type: text/event-stream`，逐行 `event: <type>` + `data: <json>`；连接在 `final` 后关闭。
- 事件类型：`session`（sessionId/cwd）、`status`（phase/turn/step/usage）、`tool_call`（callId/tool/input）、`tool_result`（callId/status/result）、`text`（流式文本片段）、`final`（reason/text）、`error`（message）、`stderr`（诊断行）。
- 错误：缺 `text` → 400；缺/无法识别 `project` → `400 project.required`；跨机无 token → `403 write.forbidden`。
- 同一项目的后续请求自动沿用上一轮的 dsh session（服务端内存缓存），实现多轮上下文。

### 多指挥会话（2026-11-30，AC45）

同一项目可以开多条「指挥会话」，每条各自一个独立的 dsh 上下文，避免长会话把上下文越拖越长。

- `POST /api/chat` 的 body 增加可选 `conversation_id`（字符串，缺省 `""` 表示默认会话）。
- 服务端会话缓存键从「项目」变为 `(conversation_key(项目路径), conversation_id)`：不同 `conversation_id` 互不 resume，同一 `conversation_id` 的多轮仍连续。
- 会话登记到中枢库的 `conversations` 表新增 `conversation_id` 列（旧库自动补列，默认 `""`）；服务重启时按 `(项目, conversation_id)` 分别恢复，不再每项目只留最后一个。
- `conversation_id` 非字符串 → 400 `{"error":"conversation_id 必须是字符串"}`。
- `POST /api/chat/stop` 的 `turn_id` 全局唯一，按项目即可停到对应轮次；`conversation_id` 仅用于与请求侧字段对齐，不参与定位。
- 前端每个项目的会话清单（id/标题/创建与最近使用时间）存在 `localStorage` 的 `bitlink.convs.v1:<data_dir>`；消息仍按 `bitlink.chat.v1:<data_dir>:<conversation_id>` 分键，默认会话沿用改造前的 `bitlink.chat.v1:<data_dir>`，向后兼容旧记录。

### 停止对话生成（2026-11-29，AC36）

`POST /api/chat` 的 body 增加可选 `turn_id`（非空字符串）；Web 每轮生成独立 id。取消时事件流增加 `cancelled`（`{type, message}`）终态，连接在 `final` 或 `cancelled` 后关闭。

`POST /api/chat/stop`，body：`{"project": "<path|data_dir|name>", "turn_id": "<当前轮 id>"}`。
- 已定位活动轮次：200 `{ "status": "stopping", "turn_id": "..." }`，后端设置取消标记并清理 dsh 进程树。
- 未知或已结束轮次：404 `chat.not_active`；空 `turn_id`：400；项目与写权限错误沿用 `/api/chat`。
- 停止只针对 `(项目会话, turn_id)`，不取消同项目其它轮次。

### 对话页派发任务（2026-11-29，AC40）

`POST /api/chat` 的 body 增加可选 `mode`：`chat`（默认，跑一轮 dsh 对话）或 `dispatch`（只拆任务卡）。
- `dispatch` 不启动 dsh，调用 `bitlink.router.dispatch_task(project, text, message_id=turn_id)`；与 `/say` 的 task 模式共用同一个建卡入口（`Router._execute_task` 只是薄封装），不存在两套 planner 代码。
- 事件流：`status`（`{"type":"status","message":"正在拆解任务卡…"}`）→ `cards`（`{"type":"cards","cards":[{id,title,status,priority,blocked_by}],"message":"任务卡已入队，需要该项目执行 bitlink daemon 才会开始跑","warnings":[]}`）→ `final`（`{"type":"final","text":"任务卡已入队…"}`）；规划异常返回 `error`（`{"type":"error","message":"..."}`）。
- `mode` 不是 `chat`/`dispatch`：400 `mode.invalid`；缺 `text`、缺/无法识别 `project`、写权限错误与 `/api/chat` 一致。
- `dispatch` 只建卡、不执行；`note` 固定提示需要另开 `bitlink daemon`。

### 会话可视化接口（2026-11-29）

`GET /api/sessions` 只读聚合两类会话，供看板「会话」页展示；不写任何库、不启动进程。

```json
{
  "generated_at": "2026-11-29T08:00:00+00:00",
  "queue": {"pending": 1, "classifying": 0},
  "conversations": [{
    "session_id": "01a2...",
    "project_path": "D:\\repo",
    "project_name": "repo",
    "label": "repo · 对话",
    "source": "chat",
    "created_at": "...",
    "last_used_at": "...",
    "status": "active",
    "turn": {"turn_id": "...", "started_at": "...", "last_event_at": "...", "pid": 1234, "running": true}
  }],
  "executions": [{
    "project_path": "D:\\repo", "project_name": "repo", "task_id": "...", "title": "...",
    "status": "running", "attempt_no": 1, "phase": "running",
    "exec_session_id": "...", "review_session_id": null,
    "worktree_path": "...", "pid": 4321, "pid_alive": true,
    "started_at": "...", "elapsed_seconds": 125, "timeout_seconds": 1800,
    "exec_log_path": "...", "exec_log_size": 1024,
    "review_log_path": "...", "review_log_size": null,
    "last_event_at": "...", "last_event_age_seconds": 3
  }],
  "recent": [{
    "project_path": "D:\\repo", "project_name": "repo", "task_id": "...", "title": "...",
    "status": "done", "attempt_no": 1, "phase": "passed",
    "exec_session_id": "...", "review_session_id": "...",
    "exec_exit_code": 0, "review_verdict": "pass",
    "started_at": "...", "ended_at": "...", "duration_seconds": 60
  }],
  "manager": {
    "running": true, "stale": false, "pid": 1234,
    "started_at": "...", "generated_at": "...", "last_heartbeat": "...",
    "interval_seconds": 2.0, "max_restarts": 3,
    "projects": [{
      "path": "D:\\\\repo", "name": "repo", "data_dir": "...",
      "state": "running", "thread_alive": true, "restart_count": 0,
      "concurrency": 2, "started_at": "...", "error": null,
      "stats": {"tasks_total": 3, "by_status": {"running": 1, "ready": 2},
                "ready": 2, "oldest_ready_at": "..."},
      "slots": {"used": 1, "total": 2, "free": 1}
    }],
    "totals": {"projects": 1, "running_projects": 1, "running_tasks": 1,
               "review_tasks": 0, "ready_tasks": 2, "blocked_tasks": 0,
               "failed_tasks": 0, "active_slots": 1, "concurrency": 2},
    "events": [{"at": "...", "kind": "daemon.started", "message": "项目 daemon 已启动（并发 2）",
                "project_name": "repo", "project_path": "D:\\\\repo"}]
  },
  "errors": [{"project": "missing", "error": "OperationalError: ..."}]
}
```

- `conversations`：历史会话来自中枢库 `conversations`，只保留仍在 `scan_projects()` 清单里的项目；`status=active` 表示 `chat._ACTIVE` 里还有这一轮（`turn` 同时给出模型、权限模式、PID、最后事件时间）。对话页每轮结束后会把 dsh session 以 `source=chat` 登记进中枢库，`/say` 链路只读取 `source=hub`，两类会话不会互相 resume。
- `executions`：只查状态为 `running` / `review` 的任务；exec 与 review 的 session id 先读 attempts，运行中则从 `attempts/<task>/<n>/events.jsonl`、`review.jsonl` 的首段事件解析，所以子进程还没结束时也能看到。
- `recent`：跨项目取最近 20 条带 session id 的 attempt，按结束时间倒序，`exec_session_id` 与 `review_session_id` 两条都保留。
- `manager`：来自 `<BITLINK_HOME>/manager.json` 与 `manager-events.jsonl` 的只读巡检快照，由独立的 `bitlink manager` 进程写入；`running=false`/`stale=true` 表示没有 manager 或心跳过期，不影响 `/api/sessions` 的其它字段。`projects[].state` 取 `running/starting/error/external/failed/stopped`，`slots` 是该项目的 daemon 槽位，`events` 最多返回最近 40 条。
- 单个项目库打不开只写进 `errors`，接口仍返回 200；队列计数来自 `hub.message_counts()`。
- 覆盖测试：`tests/unit/test_sessions.py`（来源隔离、活跃轮次、运行中会话、最近双会话、坏项目容错）与 `tests/unit/test_server.py` 的 `test_sessions_endpoint_returns_snapshot`、`test_chat_sessions_are_restored_from_hub`。

## 会话清单的前端归属（2026-11-30，AC47）

指挥会话清单不再放在对话页顶部下拉，而是由**侧栏**（`web/src/components/Sidebar.tsx`）在各自项目行下渲染：

- 点项目名：选中该项目并展开/收起其会话列表。
- 项目行右侧 ＋：在该项目下新建会话（写入 localStorage `bitlink.convs.v1:<data_dir>` 并把它设为 active）。
- 会话行：单击切换（写 active 键 `bitlink.conv.active.v1:<data_dir>`），双击重命名，hover 显示重命名/删除；删除默认会话被禁止，删除其它会话会清掉 `bitlink.chat.v1:<data_dir>:<convId>` 与 `bitlink.turn.v1:<data_dir>:<convId>`。

`ChatWorkspace` 只负责渲染「当前项目 + 当前 active 会话」的对话本体（`<Chat conversationId>`），通过 `bitlink:conversations` / `storage` 事件与侧栏同步。所有会话元信息读写集中在 `web/src/components/conversations.ts`；接口层 `/api/chat`、`/api/chat/stop` 的 `conversation_id` 语义不变（见上一节）。

## 侧栏会话可见性（AC48，2026-11-30）

侧栏「执行会话工作区」不新增后端接口：直接复用 `GET /api/sessions` 的 `recent` 段（每次尝试的 `exec_session_id` / `review_session_id` / `started_at` / `ended_at` / `status` / `title`，服务端按 `COALESCE(ended_at, started_at) DESC` 排序并限条）。前端按 `task_id` 去重、按当前展开项目过滤后渲染，点击打开 `TaskDetail`。

指挥会话仍全部在浏览器侧（localStorage `bitlink.convs.v1:<data_dir>` + active 键），不依赖后端；`GET /api/sessions` 的 `conversations` 段是后端记录的常驻会话历史（含 hub 会话），与本地会话清单相互独立。
