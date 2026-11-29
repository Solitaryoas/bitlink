<!-- devflow-template: workflow-summary@1.0 -->
# DevFlow 交付总结

## 交付结果

BitLink 已实现并通过审查、测试与知识沉淀三个门禁。当前状态：可运行的本地任务编排器，零第三方依赖，`python3 -m bitlink` 直接使用。

用户可获得的能力：

- `bitlink init / add / list / show / cancel / retry / approve / reject / daemon / dashboard` 十个命令。
- 多任务按 `blocked_by` 依赖和并发上限（默认 2）派发；每个任务在项目外的独立 git worktree 和 `bitlink/<id>` 分支里执行。
- 执行器调用 `codex exec`，用 JSON Schema 强制结构化报告；`evidence` 为空直接判 failed，不进 review。
- review 是独立进程、只读沙箱、独立会话，对照验收标准和预生成的 `diff.patch` 判定 pass/reject；打回到上限 3 次转 blocked。
- 状态落 SQLite，daemon 崩溃后按「重新入队但受尝试上限约束」恢复；单实例文件锁。
- 只读看板 `127.0.0.1:8787`，5 秒自动刷新，连接层 `mode=ro` + `PRAGMA query_only`。

## 产物

- 需求：`artifacts/bitlink/01-requirement/requirement-report.md`
- 设计：`artifacts/bitlink/02-design/tech-design.md`、`artifacts/bitlink/02-design/execution-plan.md`
- 实现与接口文档：`artifacts/bitlink/03-code/change-report.md`、`artifacts/bitlink/03-code/api-docs.md`
- 审查：`artifacts/bitlink/03-code/review-report.md`（第三轮 P0=0、P1=0、P2=4；第四轮增量 P0=0、P1=6 已修、P2=6 留档）
- 测试：`artifacts/bitlink/04-test/test-report.md`
- 知识沉淀：`artifacts/bitlink/05-knowledge/knowledge-report.md`（K1–K7）
- 代码：`bitlink/`（13 个模块 + `schemas/report.schema.json`、`schemas/review.schema.json`）、`bitlink.cmd`
- 测试：`tests/unit`、`tests/integration`、`tests/helpers`

## 验证

- 单元与集成测试：`python3 -m unittest discover -s tests -v` → `Ran 119 tests in 126.162s` / `OK`（协调者在最终轮独立复跑，非引用阶段自述）。
- CLI：`python3 -m bitlink --help` 退出码 0，10 个子命令齐备；`approve --help` 含 `--note`。
- 审查过程：三轮。第一轮 P1=2（review 阶段无失败收敛、退出/取消不终止子进程），第二轮 P1=2（worktree 占用检测失效、看板只读连接实际可写），第三轮 P0/P1 归零。前两轮的 P1 均由审查方用可执行探针证伪实现者的「已修复」声明。
- 关键探针（第三轮审查方实测）：只读连接 `INSERT` 报 `attempt to write a readonly database`，`PRAGMA query_only=1`；worktree 标记内为子进程 pid（46476）而非 daemon pid（5428），存活时抛 `worktree_in_use`，杀掉后可复用且标记清理。
- 状态机校验：`workflow_state.py validate` 通过。
- 未运行（not-run，均因费用或需真实环境）：真实 `codex exec` 端到端、真实 Ctrl+C 信号送达、`taskkill /F /T /PID` 对 codex 进程树的实际效果、浏览器中观察 10 秒刷新、不同用户权限下 `mode=ro` 打开失败。

## 剩余风险

非阻断，均有明确位置，留待真实使用后再决定是否修：

1. 恢复时遇到存活标记一律把任务判 failed，只读 review 的孤儿也会消耗尝试预算（`daemon.py` 恢复分支）。
2. daemon 占位 pid 写入子进程 pid 之间约毫秒级窗口，强杀恰好命中时仍可能复用正在写的目录（`running.py` + `procs.py`）。
3. `_fail` 的 attempt 终态与任务状态迁移仍是两段写入，同类错位窗口比 pass/reject 大（`daemon.py`）。
4. `api-docs.md` 第 14 行「`-shm` 缺失导致只读打开失败」的举例与实测不符（干净关闭后 `mode=ro` 可读）。
5. `events` 表已写入但 `show` 与看板都不渲染，人工排查时看不到事件流（`knowledge-report.md` 记录）。
6. `change-report.md` 第三轮记录的测试数是 111，实际为 112（当前 119），属文档计数偏差，不影响实现。

真实链路尚未验证的三项（`codex exec` 端到端、`--output-schema` 在 Windows 带空格路径下的行为、`taskkill` 杀树）是发布前唯一的实质性未知，验证命令已写在 `change-report.md` 的手工冒烟步骤里。

## 交付后补充（2026-11-26）

真实 `codex exec` 端到端已在临时仓库跑通：`running → review → done`，`diff.patch` 非空，执行与 review 的 session id 不同，主工作区保持干净。为此修正了三处假执行器覆盖不到的问题（详见 `03-code/change-report.md` 末尾）：提示禁止 agent 执行 git、报告改为「JSON 提取 + 工作区兜底文件」、Windows 上改为显式选择沙箱模式。

**使用前必做（仅 Windows）**：在 `<数据目录>/config.json` 写入 `{"exec": {"windows_sandbox": "bypass"}}`。不写时 daemon 退出码 3 并给出提示；`bypass` 意味着执行 agent 拥有当前用户权限，隔离边界只剩 worktree。改为 `service` 会保留沙箱，但 agent 产出的文件可能因 ACL 无法被读取，diff 与人工合并会失效。

当前测试数：137 条，`OK`（1 条 POSIX 专有用例在 Windows 跳过）。上面「未运行项」里的真实 codex 端到端已转为 passed；真实 Ctrl+C、`taskkill` 杀树、大 diff 内联截断后的 review 质量仍未验证。

## 第二轮增量（2026-11-29）

上一轮交付后，按改进路线又做了一轮契约级升级与一次独立复审修复，流程按 REQUIREMENT（无新增）→ DESIGN（就地决策）→ IMPLEMENT → REVIEW → TEST → KNOWLEDGE → SUMMARY 重新走了一遍增量。

### 这一轮改了什么

- **P0 契约升级三项**：验收标准可测性 lint（只告警不拒绝）、review 归因字段 `category`（parse / execute / criteria，未知落 `unknown`）、证据从字符串改为可复核对象 `{command, exit_code, output_digest}`，并让 review 提示据「是否可复核」判 pass。
- **对话层并入主干**：`bitlink/hub.py`（SQLite 消息与决策库）、`bitlink/router.py`（codex 判定 continue/new/task）、`bitlink/server.py`（HTTP 入口 + 单线程 worker）、`bitlink chat` 之外的 `bitlink serve` / `bitlink say` 两个命令。
- **独立复审的六条 P1**：`say` 只认领自己的消息、中间态回收、`load_report` 不再改写历史报告且写入原子化、HTTP 非预期异常统一 500 JSON、worker 不再静默退出、人工 reject 记录归因（详见 `03-code/change-report.md`）。

### 新增两个命令

| 命令 | 作用 | 边界 |
| --- | --- | --- |
| `bitlink serve` | 本机 HTTP 入口，`POST /say` 落库后由后台 worker 串行处理，`GET /health`、`/projects`、`/messages` | 默认只绑 `127.0.0.1`，无鉴权 |
| `bitlink say` | 把一句话交给 router 判定并执行；`--no-wait` 只落库 | 判定与执行都靠 `codex exec`，失败不自动重试 |

### 验证

```text
PYTHONUTF8=1 PYTHONPATH=tests python3 -m unittest discover -s tests -t .
Ran 249 tests in 143.590s
OK (skipped=1)
```

真实链路（非假执行器）：README 卡 `66f9148…` 从 `ready` 到 `done`，执行会话与 review 会话不同；随后两张依赖卡 `readme-faq`、`readme-changelog` 依次以依赖卡提交为基线叠加成功（`527c64e` → `6f3de73` → `ae48605`），AC0 与 AC2 首次在真实模型上得到验证。

### 与上一轮的差异

- 上面「剩余风险」的第 6 条（测试计数偏差）已不成立，改为本节记录的真实计数 249 条。
- 「API 文档只有看板 4 个 GET 接口」的漂移已修，`03-code/api-docs.md` 补了 `serve`/`say` 与契约变更两节。
- 新增的遗留风险：`bitlink say` 的判定与执行零重试（`router.py`），失败后只能人工重发；`serve --host 0.0.0.0` 无鉴权（本机服务定位下接受）。

## 第三轮增量（2026-11-29）：双轴复审修复

用户对三个提交（`a276c7b..97c577d`）跑了 `/code-review`，标准轴与规格轴并行复审共 19 条。修了 12 条，其余 6 条登记为「不改」并写明理由（见 `03-code/review-report.md` 第六轮）。

最要紧的两条：

1. **退出码漂移**：AC15 与 api-docs 都说 `say` 的超时与执行失败返回 4，代码返回 3，而 `test_cli_say` 还把 3 锁死了——文档、代码、测试三方一致地「错」，全绿也没暴露。现在 `_say_exit_code` 单拎出来，3 = 环境不满足、4 = 没拿到可接受结果，边界写进 `cli.py` 头注释与 api-docs。
2. **`_wait_for_message` 吞异常**：`except Exception: pass` 让消息停在 `classifying`，`claim_message` 永远返回 `None`，循环空转到超时后报一句假的「消息仍在队列」。现在抛 `CliError(EXIT_STATE)` 并把真实异常与消息当前状态带出来。

顺带：`reclaim_stale` 阈值 3600 → 5400（原值与「执行 1800 + 复审 1800」恰好相等，正在复审的消息会被抢回队列重复执行）；AC13 提示词里的「除非补丁已足以证明」例外删掉；`report` 的临时文件名带 pid；`test_hub` 的 `__main__` 保护从类中间挪到文件末尾。

回归：`Ran 256 tests in 136.621s`，`OK (skipped=1)`。

## 第四轮增量（2026-11-29）：真实 `say` 冒烟与 `--project`

第三轮提交后跑了真实链路（真 codex，不是假执行器）：`bitlink say "这个仓库现在有几个任务卡？" --project <临时仓库>`。

结果暴露一个会让执行落到错误仓库的缺陷：回答来自 `D:\DevRepository\BitLink`，而用户指的是临时仓库。`project_hint` 落了库却没人读，判定器扫全量项目让模型自己挑；`mode=task` 时后果更重，codex 会在挑错的项目里改代码。

修完四处：

| 位置 | 改动 |
| --- | --- |
| `bitlink/router.py` `process` | `project_hint` 能匹配就只喂这一个项目，会话清单同步过滤；匹配不上抛 `RouteError`，不退化成瞎挑 |
| `bitlink/router.py` `build_classify_prompt` | 提示词加「## 约束：用户已指定项目，只能输出这个路径」 |
| `bitlink/router.py` `resolve_project` | 改用 `os.path.realpath` 比较，兼容 Windows 8.3 短名 |
| `bitlink/cli.py` `cmd_say` + `hub.project_for_data_dir` | 入队前校验 `--project`（不满足退出码 3、不入队）；`--data-dir` 指定的库也补进候选项目 |

新增 AC17 与 8 条用例，回归 `Ran 264 tests in 137.313s`、`OK (skipped=1)`。真实链路复跑：`项目` 变为指定仓库、`模式 new`、退出码 0。

## 第五轮增量（2026-11-29）：review 打分

路线里 P1 的第一条：只有 pass/reject 两个值，画不出趋势。这一轮加了 0-100 粗分，从 schema 一路打通到看板。

| 层 | 改动 |
| --- | --- |
| `bitlink/schemas/review.schema.json` | 加 `score`（0-100 整数），故意不放进 `required` |
| `bitlink/review.py` | `SCORE_UNKNOWN=-1`、`_normalize_score`、`ReviewResult.score`、`_parse_review` 返回五元组、提示词加评分口径 |
| `bitlink/db.py` | schema v4，`attempts.review_score`，旧库自动补列 |
| `bitlink/daemon.py` | pass/reject 两条路径都落分，打回事件带 score |
| `bitlink/cli.py`、`bitlink/dashboard.py` | `show` 与看板的尝试时间线都显示分数，缺分显示 `unknown` |

验证：`Ran 280 tests in 143.366s`、`OK (skipped=1)`，新增 16 条。AC 侧新增 AC18。

## 第六轮增量（2026-11-29）：聚合统计

P2 第一条：看板有明细无统计。

| 层 | 改动 |
| --- | --- |
| `bitlink/dashboard.py` | `summary_stats` + `render_stats_html` + `GET /api/stats`；首页渲染统计块 |
| `bitlink/cli.py` | 新增 `bitlink stats [--json]`，与看板共用同一份实现 |

口径：一次通过率分母是 done 任务（没有 done 时 `null`）、平均分只算 `review_score >= 0`、旧库缺列时返回 `null`/`unknown` 而不是 0。

验证：`Ran 290 tests in 147.629s`、`OK (skipped=1)`，新增 10 条。AC 侧新增 AC19。真实数据第一份统计：8 个 done、一次通过率 87.5%、平均 attempts 1.12、平均单次耗时 194.6 秒、9 次 review 未给分。

## 第七轮增量（2026-11-29）：三个版本号

P1 第二条：产物说不清是哪一版契约/提示词/模板产出的。

| 层 | 改动 |
| --- | --- |
| `bitlink/versions.py` | 新增：`PLAN_SCHEMA_VERSION`、`PLANNER_PROMPT_VERSION`、`TEMPLATE_VERSION`、`UNKNOWN_VERSION`、`as_dict()` |
| `bitlink/db.py` | schema v5：`tasks` 三列 + `attempts.template_version`；`create_cards` 接受 `planner_prompt_version` |
| `bitlink/daemon.py` | 执行开始时写入 `template_version` |
| `bitlink/cli.py`、`bitlink/router.py` | `plan --apply` 与 `say` 的 task 模式带提示词版本；`show` 显示卡的版本与每次尝试的模板版本 |

取舍：三个版本各自独立、只增不改；手写卡用空串而不是 `NULL`；版本由代码声明，不加进 `plan.schema.json`（模型自报版本不可信）。

验证：`Ran 295 tests in 148.301s`、`OK (skipped=1)`，新增 5 条。AC 侧新增 AC20。

## 第八轮增量（2026-11-29）：小 diff 静态闸门

P1 第四条：审查成本与执行成本 1:1。

| 层 | 改动 |
| --- | --- |
| `bitlink/staticgate.py` | 新增：数改动行、判三条（diff 非空 / 文件集一致 / 证据可复核）、管阈值 |
| `bitlink/daemon.py` | `_static_gate()` 命中就用静态结论代替 reviewer；三条路径都记 `review_mode` |
| `bitlink/db.py` | schema v6，`attempts.review_mode` |
| `bitlink/config.py` | `review.small_diff_lines` 默认 0（关闭） |
| `bitlink/cli.py`、`bitlink/dashboard.py` | `show` 与看板显示方式；统计加静态判定次数 |

取舍：默认关闭（省成本的功能默认关）、空 diff 与不合约报告不进闸门、静态判定不给分。

验证：`Ran 314 条测试（`Ran 314 tests in 157.651s`） tests`、`OK (skipped=1)`，新增 19 条；真实 codex 小改动卡 36 秒完成、`review_session=None`、无 review 产物。AC 侧新增 AC21。

## 第九轮增量（2026-11-29）：慢环经验回流

P1 第三条：planner 提示词写死，历史失败经验不回流。

| 层 | 改动 |
| --- | --- |
| `bitlink/lessons.py` | 新增：按归因聚合次数与近期样例，渲染成提示词段落 |
| `bitlink/planner.py` | `build_plan_prompt` / `Planner.plan` 接受 `lessons` |
| `bitlink/cli.py`、`bitlink/router.py` | `plan` 与 `say` 的 task 模式都注入；新增 `bitlink lessons [--json]` |
| `bitlink/versions.py` | `PLANNER_PROMPT_VERSION` → `planner-2026-11-29.2` |
| `bitlink/config.py` | `plan.lessons` 默认 5，0 关闭 |

取舍：只回流「次数 + 样例」不给硬规则；经验只影响拆卡，不影响执行与复审；注入内容必须可查。

验证：`Ran 327 tests in 155.136s`、`OK (skipped=1)`，新增 13 条。AC 侧新增 AC22。

## 第十轮增量（2026-11-29）：派发优先级

P2 第二条：卡多了以后没有插队手段。

| 层 | 改动 |
| --- | --- |
| 卡契约 | `priority` 整数，缺省 0，允许负数；非整数含 bool 一律拒绝 |
| 派发 | `CLAIM_QUERY` 改 `ORDER BY t.priority DESC, t.created_at, t.id`，依赖门控不变 |
| 存储 | schema v7，`tasks.priority`，旧库迁移后为 0 |
| 可见性 | `list` 的 `prio` 列、`show` 的 `priority:`、看板「优先」列 |

验证：`Ran 335 tests in 161.447s`、`OK (skipped=1)`；真实冒烟（concurrency 1，三张卡 9/0/-5）执行顺序 9 → 0 → -5，全部 done，新增 8 条（另在既有 show/看板用例里补断言）。AC 侧新增 AC23。

## 第十一轮增量（2026-11-29）：隔离强度可核对

P2 第三条：启动时会警告 bypass 失去沙箱，但事后无法核对某次执行有没有沙箱。

| 层 | 改动 |
| --- | --- |
| 存储 | schema v8，`attempts.exec_sandbox` / `attempts.review_sandbox` |
| 写入 | daemon 执行开始记 exec 沙箱；pass/reject 记 review 沙箱（静态闸门为空串） |
| 可见性 | `show` 逐条打印、`stats` 与看板「无沙箱执行」计数 |

取舍：不阻断 bypass（Windows 上常是唯一可跑选项），只让代价可见。

验证：全量 339 条 in 169.612s、`OK (skipped=1)`；真实冒烟记录到 `exec_sandbox=bypass`、`review_sandbox=service`、无沙箱执行 1 次，新增 4 条。AC 侧新增 AC24。

## 第十二轮增量（2026-11-29）：浏览器看板

原先的看板是「每 5 秒整页刷新的只读 HTML」，看一张卡要另开页面。这一轮把它换成真正的客户端：`bitlink serve` 同时托管前端与 API，打开 8788 就是看板。

| 层 | 改动 |
| --- | --- |
| 后端 | `bitlink/live.py`：全量快照 + 内容指纹 + 每 1 秒重算的广播线程 |
| 服务 | `/api/board`、`/api/events`（SSE）、`/api/tasks/<id>`、`web/dist` 静态托管 |
| 前端 | `web/`（Vite + React 19 + TS + Tailwind 4）：状态分列、单卡抽屉、项目切换、统计条、连接态 |
| 交互 | `?project=` / `?task=` 深链、选择记忆、`?sse=0` 轮询退路 |

设计要求与取舍见 `02-design/tech-design.md`「增量设计：浏览器看板」；接口契约见 `03-code/api-docs.md`「看板接口与静态托管」；验收标准新增 AC25。

验证：
- 全量 `Ran 356 tests in 162.805s`、`OK (skipped=1)`，新增 17 条（快照 8、服务 4、静态托管 5）。
- 真实链路：`bitlink add` 加一张卡，已打开的页面在 1 秒内出现新卡（脚本直连 SSE 断言，不靠肉眼）；用 headless Chrome 截图确认看板与抽屉渲染。
- 仍未做：看板只读，不支持拖拽改状态或审批；项目很多时每秒轮询各库会有可观 IO。

## 第十三轮增量（2026-11-29）：看板从只读变成可写

改了什么：

- 新增 `bitlink/actions.py`：四个动作（`cancel` / `retry` / `approve` / `reject`）的前置状态、目标状态、事件记录集中在一处；CLI 四个命令变薄封装，服务器与前端共用同一份实现。
- 新增 `POST /api/tasks/<id>/actions`：回环地址直接放行，其它来源要求 `X-BitLink-Token` 且服务端配了 `serve.token`。错误码 `400 project.required` / `action.unknown`、`403 write.forbidden`、`404 tasks.not_found`、`409 state.not_allowed`、`500 internal`。
- 新增 `serve.token` 配置；绑非回环地址又没配 token 时启动即警告。
- 前端新增 `ActionBar`：抽屉里按状态显示按钮，打回必填原因、取消二次确认；动作成功后不做乐观更新，由 SSE 快照刷新。
- 契约 AC26；api-docs 增加写入口与错误码表；知识沉淀「信任边界画在连接层」。

验证：

- `Ran 373 tests in 157.997s` / `OK (skipped=1)`（新增 17 条）。
- 真实服务验证：`cancel` 回 200 且库里 `events` 记 `actor=human`；`approve` 对 `cancelled` 回 409；未知动作 400；缺 `project` 400 且状态不变；headless Chrome 截图确认抽屉里的四个按钮。

与上一轮的差异：

- 看板不再是纯只读客户端——`bitlink serve` 现在有两个写入口（`POST /say` 与 `POST /api/tasks/<id>/actions`），api-docs 的「全部只读」表述已改。
- 人工动作从「只能命令行」变成「命令行与看板等价」，两条路走同一个 `actions.apply_action`，不会出现两边行为不一致。

## 第十四轮增量（2026-11-29）：收件箱与前端单测

改了什么：

- 新增 `web/src/lib/inbox.ts` 与 `web/src/components/Inbox.tsx`：看板顶部的「需我处理」条，只列 `review/failed/blocked`，复审优先、同状态按更新时间倒序，每条给一句「等的是什么」；为空时整条不渲染。
- 接入 vitest（jsdom）：`web/src/lib/inbox.test.ts` 9 条、`web/src/components/ActionBar.test.tsx` 6 条，`pnpm test` 跑。
- 契约 AC27；README 补收件箱说明与两套测试的命令。

验证：

- `cd web && pnpm test` → 15 条通过；`pnpm build`（含 `tsc -b` 严格类型）通过。
- 后端 `Ran 373 tests in 157.997s` / `OK (skipped=1)`（本轮未改后端）。
- headless Chrome：三张卡（1 复审 / 1 失败 / 1 待派发）时顶部显示「需我处理 2」，顺序与文案符合预期。

与上一轮的差异：

- 前端从「只有构建验证」变成「有 15 条行为单测」，动作栏的按钮可见性与错误显示都被固定住。
- 看板多了一条聚合视图；`StatsBar` 仍是纯统计，两者不重叠（一个回答「怎么样」，一个回答「现在做什么」）。

## 第十五轮增量（2026-11-29）：界面整页化

改了什么：

- 前端从「单看板页 + 抽屉」扩成 HiFox 式三区壳：56px 图标轨（看板/收件箱/统计/设置）+ 280px 侧栏（项目切换）+ 内容区（40px 全局条含 `Ctrl K` 搜索）。四页用 `?view=` 持久化，非法值回落看板。
- 主题改浅色为主 + 系统暗色，颜色全部走 9 个语义令牌（surface/panel/panel-2/edge/ink/muted/faint/accent/accent-ink），组件不再硬编码深色。
- 看板列去掉底板；0 张卡的列收进右侧「折叠的列」窄条。卡片可拖拽，但落点只允许「取消」——拖到其它列只提示「状态由 daemon 驱动」，不假装改状态。
- 详情从抽屉升级为整页（面包屑 + 24px 标题 + meta + 描述 + 验收 + 动态/尝试双 tab + 右属性栏动作），支持 `?task=&project=` 深链。
- 新增单卡事件流：后端 `dashboard.task_events` + `GET /api/tasks/<id>/events`；前端「动态」tab 显示「谁·何时·做了哪类事」，事件 type 翻译成中文，payload 摘要识别「第 N 次」「提交 xxxxxxxx」。
- 收件箱升级为整页三 tab（收件箱/稍后/已清理），「稍后」存本机 `localStorage`，不写回后端。
- 契约 AC28–AC32；api-docs 补事件流端点；change-report / test-report / knowledge 各补一节。

验证：

- 后端 `Ran 378 tests in 169.330s` / `OK (skipped=1)`（本轮 +5：事件流单元 + 端点）。
- 前端 `npx tsc -b` 0 错误、`npx vitest run` 15 条通过、`npx vite build` 通过。
- headless Chrome 逐页截图核对：看板（浅 + 暗两套）、整页详情（动态 tab 显示「派发认领·第 1 次」「完成·第 1 次·提交 ae486055」）、收件箱（全 done 时收件箱空、已清理 8）、统计页（8 张指标卡）。

与上一轮的差异：

- 事件流单独成接口，详情接口保持轻量——数据读频繁度不同就不该共用一个端点。
- 前端图层的主题从「写死深色」变成「语义令牌 + 系统偏好」，为将来加主题留了口子。
- 拖拽能力被刻意收到只做取消：界面能做的事不得超过后端合法动作集合。

## 第十六轮（2026-11-29）：对话页复刻 Orca（AC33）

- 图标轨加「对话」页，对着当前项目仓库用 `dsh headless` 真跑 agent。
- 后端 `bitlink/chat.py`：NDJSON 事件→回调；`POST /api/chat` SSE 逐事件回推；按项目缓存 dsh session 实现多轮。
- 前端 `Chat.tsx`：fetch+ReadableStream 读 SSE，text 流式气泡、工具卡片可展开、错误条。
- 关键决策：dsh headless 无真审批握手，不做假审批卡，只做真实工具卡并如实告知。

## 第十七轮（2026-11-29）：整体视觉重做（DeepSeek 品牌卡，AC34）

- 参照 DSH `dsh-claude-style` 插件的 DeepSeek 品牌卡（accent `#4d6bfe`、浅 `#fbfcff`/深 `#13161d` 画布、气泡 `#ecf0ff`/`#262b36`），把整套前端令牌换掉；组件本来就只用语义令牌，故主要改 `index.css` 一处色值 + 圆角阶梯。
- 三区壳：56px 图标轨（品牌蓝 B 标 + 线性图标）+ 268px 项目侧栏 + 40px 顶栏，直接坐满窗口、去掉圆角浮层。
- 对话页按 STYLE.md「Process rows · Column」把一组工具调用收成一张过程卡（8px 圆角、36px 行高、0.5px 行分隔、行尾 chevron），读者气泡改卡片洗色而非品牌实心。
- 同轮一并提交上一轮已完成未提交的 composer 四项后端（model / permission / attachments + `/api/chat/upload` + `/api/chat/options`）。
- 验证：后端 405 条 OK(skipped=1)、前端 vitest 15、`tsc -b`+`vite build` 通过；headless Chrome 真实点击四页 + 暗色逐页截图核对。

## 第十八轮（2026-11-29）：工作区连续性与可访问性（AC35）

- Rail 导航与任务详情统一状态：从详情点任一视图会真正离开详情，URL、图标和内容区一致。
- 对话按项目保活，切页不再卸载；草稿、消息与进行中的状态留在原组件。输出仅在距底 96px 内跟随，向上阅读不抢滚动条，可点「回到最新」。
- 助手正文新增零依赖安全 Markdown（段落/列表/粗体/代码/http(s) 链接），不执行 HTML 或危险协议。
- 手机项目栏改抽屉，详情在窄屏上下排列；375px 与 768px 实测无整页横向溢出。空 cancelled 列可直接拖拽取消，移除看板假「更多/新建」。
- 搜索面板补 dialog 语义、焦点圈定/恢复；辅助文字对比度提升至浅色 4.52:1、深色 6.12:1。
- 验证：后端 `Ran 405 tests in 172.924s / OK (skipped=1)`；前端 5 文件 23 条通过，`tsc -b` 与 `vite build` 成功；CDP 在 1280/768/375px 真实点击并核对浅/暗截图，真实 agent 回复的粗体、列表、代码块均正确渲染。

## 第十九轮（2026-11-29）：真实停止与进程生命周期（AC36）

- 每轮对话生成独立 turn_id；新增 `/api/chat/stop`，按会话+轮次精确取消，不影响其它项目。
- 后端启用 active-turn 注册表；Windows 清理进程树、POSIX 清理进程组，停止/超时/客户端断开共用进程清理。取消以 cancelled 事件收尾，不伪造 final。
- 发送按钮原位变停止；取消后工具、过程卡、消息和 composer 同步进入取消态，可继续发送。
- 验证：后端 `Ran 411 tests in 173.493s / OK (skipped=1)`；前端 6 文件 24 条通过，`tsc -b` 与 `vite build` 成功；CDP 真实停止 60 秒工具命令，取消 UI 正确且系统无残留 agent/工具进程。

## 第二十轮（2026-11-29）：对话刷新连续性（AC37）

- 每个项目的消息、草稿、附件写入 `localStorage`，刷新后恢复；只保留最近 100 条消息，单个工具输出最多 4000 字符，超出截断并标注「历史记录已截断」。
- 刷新前未完成的助手消息恢复为「中断」：过程卡「已中断 · N 步未完成」、运行工具「中断」、消息「页面刷新，输出未完整接收」，发送可用；不伪装成成功或已停止。
- 活动 `turn_id` 改存本标签页 `sessionStorage`：同标签页刷新能补发幂等 `/api/chat/stop`，其它标签页看不到、不会误停。`pagehide` 用 `sendBeacon` 兜底。
- 修复真实浏览器验证抓到的时序 bug：SSE `reader.read()` 被刷新中断时，`send` 的 `finally` 先清掉记录，导致 pagehide/mount 都找不到 turn_id。改为 `finished` 标志只在正常读完流时清除，异常中断保留记录交给下一次停止。
- 验证：前端 7 文件 32 条通过、`tsc -b` / `vite build` 成功；后端回归 411 条 `OK (skipped=1)`；真实 headless Chrome 刷新时 netwatch 捕获 `POST /api/chat/stop` 返回 200，刷新后 UI 正确且无残留 `Start-Sleep` 进程，截图 `D:/tmp/ui9/r20b-before-refresh.png`、`D:/tmp/ui9/r20b-after-refresh.png`。

## 第二十一轮（2026-11-29）：daemon tick 非阻塞派发（AC38）

- `tick()` 只做依赖检查、空闲槽计算、`claim_ready()` 与提交，立即返回；执行交给常驻 `ThreadPoolExecutor`（`max_workers=max(1, concurrency)`，线程名前缀 `bitlink-task`）。
- `run()` 用 `FIRST_COMPLETED` 等待任一任务完成，空闲时才 sleep；`max_iterations` 只数派发批次，避免慢卡把预算耗在轮询上。
- 停止/中断路径先 `_shutdown_pool()` 再 `repo.close()`，有界 `_drain_futures` 并 `recover_running()`；正常退出等任务自然结束。
- 新增两条集成测试证明：`tick()` 在 executor 仍阻塞时已返回；A 卡阻塞时 B 卡能启动并在释放后都完成。daemon 集成 `Ran 47 tests in 56.411s / OK`；全仓后端 `Ran 413 tests in 176.326s / OK (skipped=1)`；前端回归 7 文件 32 条通过。
