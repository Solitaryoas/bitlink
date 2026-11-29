<!-- devflow-template: requirement-report@1.0 -->
# 需求报告

## 目标与背景

长链路开发任务（接需求、拆任务、执行、验收）放在单一对话里做会卡在三处：上下文窗口装不下全程、对话关闭后执行就停、模型自己说「已完成」但没有证据。模型本身没有自我唤醒能力，所以流程的时钟必须来自对话之外。

BitLink 是本地单人使用的任务编排器，把这条链路拆成「聊天框做控制面、daemon 做执行面」：

- 聊天框（现有 Codex CLI 或 Trae 会话）负责接需求、把需求拆成带验收标准的任务卡并写入队列。
- 常驻 daemon 按依赖关系和并发上限派发任务，每个任务在独立 git worktree 里由新的 codex 进程执行。
- 执行完由另一个只读、独立的 review 会话对照验收标准和实际 diff 判定通过或打回。
- 状态落 SQLite，本机只读看板展示进度和证据。

完成后的可观察结果：提交一张任务卡后可以关掉聊天框，daemon 继续推进；打开看板能看到每个任务的状态、尝试次数、最后一次报告和失败原因；连续失败三次的任务停在 blocked 等人处理，而不是无限重试。

## 范围

必须交付：

1. 数据契约：任务卡字段、执行报告字段、任务状态机（ready/running/review/done/failed/blocked/cancelled）。
2. `bitlink` CLI：批量建卡（支持 blocked_by 依赖）、列任务、看详情、取消、重试、人工通过、人工打回。
3. daemon：轮询就绪任务、拓扑依赖判定、并发上限、单任务超时、重试与熔断、优雅退出、重启后不重复执行已完成任务。
4. 执行器：调用 `codex exec`，把任务卡和项目 `AGENTS.md` 路径注入首条提示，用 JSON Schema 强制结构化报告，原始事件存 JSONL。
5. 工作区隔离：每个任务一个 `git worktree` 和独立分支，任务结束按结果保留或清理。
6. review：独立 codex 进程、只读沙箱，输入 acceptance、git diff 和执行报告，输出 pass/reject 及理由。
7. 存储：SQLite 单文件，记录任务、每次尝试、报告、日志路径、时间戳。
8. 只读看板：本机 HTTP 页面，列表加详情，自动刷新。
9. 失败处理：review 打回后回到 ready 并累加尝试次数；达到上限转 blocked 并写明阻塞原因。
10. 日志：每次尝试一份 codex JSONL 原始事件和一份 report.json，路径写进数据库。

边界：

- 单机、单用户、单仓库；一个 daemon 实例管理一个项目根目录。
- 由用户手动启动 daemon，不做 Windows 服务安装。
- 只接受 git 仓库；非 git 目录拒绝建卡。
- Windows 优先，不依赖 Unix 专属命令。

## 排除项

- 自建 Web 聊天界面、模型接入、流式对话协议。
- 多用户、账号体系、权限隔离、公网访问。
- 自动合并到 main、自动 push、自动开 PR。
- 多仓库编排与跨仓库依赖。
- 分布式队列、远程 worker、消息中间件。
- 除 codex 外的执行器实现（只留适配接口，不实现 claude/kimi 适配）。
- 需求自动拆解：拆分由聊天框里的 agent 完成，BitLink 只接受已拆好的任务卡。
- 桌面通知、手机端提醒（首版用看板和日志）。

## 决策与理由

- **本地单人（用户确认）**：账号、权限、部署的成本与「自动跑完长链路」这个核心收益无关，先砍掉。
- **复用现有会话当聊天框（用户确认）**：不做聊天 UI 和模型接入，BitLink 只暴露 CLI，让任意会执行 shell 的 agent 都能建卡。
- **Python 3 标准库优先（用户确认）**：`sqlite3`、`subprocess`、`threading`、`http.server` 覆盖全部需求，零第三方依赖即可分发；具体 Web 方案留给 DESIGN。
- **首个执行器只接 codex**：环境里只有 codex CLI 可用，且它原生支持 `--json`、`--output-schema`、`-o`、`-C`、`--sandbox`，结构化报告不用靠提示词求。
- **每任务独立 worktree**：并发写同一工作区会互相破坏，这是并行执行的前提。
- **review 不自动合并**：合并不可逆，review 通过后停在待人工合并状态。
- **evidence 为空判失败**：报告由执行者自己写，只有磁盘事实（测试输出、diff）能当证据，不允许用 summary 代替。
- **状态落 SQLite 而非对话**：daemon 重启、会话关闭、跨天后仍能重建事实。

## 验收标准

- AC1 建卡：`bitlink add --file cards.json` 写入一张含 acceptance 的卡，退出码 0，数据库 status=ready，看板可见。
- AC2 依赖：A 的 blocked_by 指向 B，B 未完成时 daemon 不派发 A；B 完成后下一轮派发 A。
- AC3 隔离：任务执行期间存在独立 worktree 目录与分支，主工作区 `git status` 无任务产生的改动。
- AC4 结构化报告：完成后 report.json 含 status、summary、evidence、files_changed、blockers 五个字段；evidence 为空时判 failed，不进入 review。
- AC5 review 独立：review 是与执行不同的进程，沙箱只读，输出包含 verdict 与理由，并写入数据库。
- AC6 打回回环：review 打回后任务回到 ready，attempts 加 1，打回理由可查；第 3 次失败后 status=blocked。
- AC7 崩溃恢复：daemon 在任务 running 时被强制结束，重启后同一任务不会出现两个并行执行。
- AC8 看板：浏览器能看到任务列表、状态、attempts、最后一次报告摘要，10 秒内反映状态变化。
- AC9 超时：任务超过配置超时时间被终止，记录 timeout，不进入 review。
- AC10 人工干预：cancel、retry、approve、reject 四个命令能改变状态，且 daemon 尊重人工结果不再覆盖。

## 假设与证据

- `codex-cli 0.163.0-alpha.11.2` 已安装，`codex exec` 支持 `--json`、`--output-schema`、`-o/--output-last-message`、`-C`、`--sandbox`、`resume`、`fork`、`review`（本机命令输出，2026-11-25）。
- 本机 Python 3、git 2.56.1、Node 24.15.0 可用；claude/kimi/grok CLI 不存在。
- 采用默认值，用户可随时否决：并发上限 2、单任务超时 30 分钟、最大尝试 3 次、看板只读、不自动合并、不引入桌面通知。
- 推断：git 2.56 支持 Windows 下的 `git worktree`；未在本项目实际验证，DESIGN 前会跑一次确认。
- 假设聊天框 agent 能执行 `bitlink` 命令（Codex CLI 具备 shell 能力）。

## 未决问题

阻断项：无。

非阻断：

- 看板用标准库 `http.server` 还是 FastAPI，DESIGN 阶段定。
- 崩溃恢复策略：标记 interrupted 后重新入队一次，还是直接转 blocked 交人，DESIGN 阶段定（倾向重新入队一次）。
- review 是否换模型：当前只有一个 CLI，倾向同模型不同会话，模型名做成配置项。

## 增量验收标准（2026-11-29）

原 AC1–AC10 不变。上一轮交付后补做两件事：三条契约升级（可测、可归因、可复核）与对话层并入主干。为免「实现了但没有验收口径」，把它们的验收标准补在这里，编号顺延。

- AC11 验收可测性：`bitlink add` 遇到无法机检的 acceptance 时在 stderr 打「警告：」，`--json` 时放进 `warnings`，退出码仍为 0（只告警不拒绝）。
- AC12 review 归因：reject 必须带 `category`（`parse` / `execute` / `criteria`）；缺失或非法值落 `unknown`，非 reject 恒为空；归因落库到 `attempts.review_category`（schema v3，旧库可迁移），`show` 与看板可见。
- AC13 证据可复核：`report.json` 的 `evidence` 为对象数组 `{command, exit_code, output_digest}`；字符串证据被包装（兼容旧产物）并判为不可复核；review 提示显式给出「本次报告的可复核证据：有/无」，并要求「无」时必须 reject。
- AC14 中枢服务：`bitlink serve` 默认绑定 `127.0.0.1:8788`；`POST /say` 落库即返回 202；后台串行处理；未知路径 404；非预期异常回 500 `{"error":"internal"}`；worker 单次认领异常不退出。
- AC15 投递语义：`bitlink say --no-wait` 只入队不执行；同步 `bitlink say` 只认领自己那条消息（不替队列里更早的消息执行），超时与执行失败退出码 4；router 回传的 lint 警告要打印。
- AC17 指定项目：`bitlink say --project P` 的 P 必须约束判定与执行（`mode=task` 时 codex 也在 P 里跑），不许落到别的项目；P 没初始化时退出码 3、消息不入队；`--data-dir X` 指定的库要能被解析成候选项目。
- AC16 中间态回收：进程崩在 `classifying`/`executing` 的消息，在 `serve` 下次启动时被 `reclaim_stale(5400)` 放回 `pending` 并记录原因；阈值内的中间态不动。阈值必须严格大于单轮最坏耗时（执行 1800 + 复审 1800 = 3600 秒），否则仍在复审的消息会被另一个 `serve` 抢走重复执行。

AC11–AC16 的用例映射见 `04-test/test-report.md` 的「增量轮次」一节。
- AC18 复审评分：review 输出 0-100 粗分 `score`；解析不出、越界或模型漏写时落 `unknown`（库里 `-1`，不是 `0`，避免和真判 0 分混淆）；分数随 attempt 落库（`attempts.review_score`，schema v4）；`bitlink show` 与看板都能看到分数，未给分显示 `unknown`。评分只用于趋势观察，判定仍以 verdict 为准。
- AC19 聚合统计：看板首页与 `/api/stats`、`bitlink stats [--json]` 输出同一份统计——任务总数与状态分布、一次通过率（分母是 done 任务）、平均 attempts、平均单次耗时、平均 review 分、没给分的 review 条数、打回归因分布。旧库缺 `review_score`/`review_category` 列时对应指标为 `null`/`unknown`，不得渲染成 0；无 done 任务时一次通过率是 `null`。
- AC20 三个版本号：一份产物能回答「它是哪版契约/提示词/模板产出的」。`plan_schema_version`（卡的结构版本，整数）、`planner_prompt_version`（planner 提示词版本）、`template_version`（执行模板版本）各自独立、只增不改；卡的 `plan_schema_version` 在 `add` 时写入，`planner_prompt_version` 仅 `plan --apply` 与 `say` 的 task 模式写入（手写卡为空串）；attempt 的 `template_version` 在每次执行开始时写入（schema v5，旧库可迁移）。三者与库的 `schema_version` 不是一回事：那一个描述库结构，这三个描述产物出处。`bitlink show` 可见。

- AC21 小 diff 静态闸门：当 `review.small_diff_lines = N > 0` 且一次 attempt 的 diff 改动行数（新增+删除，不含文件头）不超过 N 时，不启动 reviewer，改由静态闸门判定——要求 ① diff 非空 ② `files_changed` 与 diff 涉及的文件完全一致（多报少报都拒） ③ 至少一条可复核证据。三条都过判 pass、任一不过判 reject 并按归因落 `parse`/`criteria`/`execute`；两种结果都写 `attempts.review_mode = "static"`。默认 `N = 0`（关闭），即默认仍然每次调用 reviewer；静态判定不给分（`review_score` 为 `unknown`），`stats` 与看板能数出静态判定的次数。

- AC22 慢环（经验回流）：被打回的尝试按 `review_category` 聚合后，作为「历史打回经验」注入 planner 提示词——每类药物给次数与最多两条近期样例；条数上限由 `plan.lessons` 控制（默认 5，0 关闭），无经验时提示词里不出现该段落。`bitlink lessons [--json]` 必须能打印「当前会注入的内容」（上限、每类次数、样例），保证回流对人是可见的，不是黑盒。旧库缺 `review_category` 列时归入 `unknown`，不得报错。

- AC23 派发优先级：卡可以带 `priority`（整数，缺省 0，允许负数）。daemon 认领 ready 卡时按 `priority` 降序、其次 `created_at` 升序；优先级只改派发顺序，不改依赖门控（被阻塞的卡无论多高优先级都不派发）。`priority` 必须是整数，非整数（含 `true/false`）在 `add`/`plan` 阶段以退出码 2 拒绝。`list`/`show`/看板必须看得见优先级；旧库（v6）升级后所有卡按 0 处理且不报错。

- AC24 隔离强度可核对：每次尝试必须留下执行与复审各自使用的沙箱模式（`exec_sandbox` / `review_sandbox`），`bitlink show` 逐条打印，`bitlink stats` 与看板给出「无沙箱执行」次数。静态闸门判定没有启动 reviewer 时，`review_sandbox` 必须为空串而不是沿用复审配置，避免把「没跑」记成「跑过且是 service」。旧库（v7）升级后两列为空且各展示端不报错。

- AC25 浏览器看板（客户端）：`bitlink serve` 同时托管 `web/dist` 与只读 JSON API。打开 `http://127.0.0.1:<port>/` 即为看板：按状态分列的卡片、单卡抽屉（描述/验收标准/依赖/尝试时间线，含复审结论、分数、归因、执行与复审沙箱）、项目切换与聚合统计。状态变化必须在 1–2 秒内反映到已打开的页面（SSE 推送整份快照，不用手动刷新）。API：`GET /api/board`（快照，客户端首屏与断线兜底）、`GET /api/events`（SSE，首帧即当前快照）、`GET /api/tasks/<id>?project=<path|data_dir|name>`（卡片详情，含全部 attempts）。约束：所有数据走只读连接，前端不能写；`/api/` 优先于静态资源；`web/dist` 不存在时 `/` 退回 JSON 404 而不是 500；静态资源禁止路径穿越；`index.html` 不缓存、带 hash 的资源长缓存。代理环境掐断 SSE 时可用 `?sse=0` 退化为 2 秒轮询。

- AC26 看板写操作（人工干预）：抽屉里必须能直接 `通过 / 打回 / 重试 / 取消`，可用动作由卡片当前状态决定（`review` 才能通过，`review` 才能打回；`failed/blocked/review` 可重试；`ready/running/review/failed/blocked` 可取消），状态不允许时返回 `409 state.not_allowed` 而不是猜意图。打回必须填原因（写进事件，供慢环回流），取消必须二次确认。写操作的信任边界画在连接层：请求来自回环地址直接放行；来自其它地址必须带 `X-BitLink-Token` 且服务端配置了 `serve.token`，否则 `403 write.forbidden`（文案要提到 `serve.token`）。动作端点 `POST /api/tasks/<id>/actions`，body `{action, project, reason?, note?}`，成功返回 `{result: {task_id, action, from, to}}`；缺 `project` 一律 `400 project.required` 且不写库。前端不做乐观更新，动作成功后靠 SSE 快照刷新，避免界面和服务端长期不一致。

- AC27 收件箱与前端测试：看板顶部提供「需我处理」条，只列 `review` / `failed` / `blocked` 三种已停下等人的卡，按「复审 → 失败 → 卡住」再按更新时间倒序排列，每条给出「等的是什么」的一句话说明；没有这类卡时整条不渲染（不占版面、不制造待办假象）。前端必须有自己的单测覆盖行为而不是只靠构建通过：收件箱筛选与排序、动作栏按状态给按钮、打回必填原因、取消二次确认、服务端拒绝时显示 `detail` 且不把失败当成功。前端测试命令 `cd web && pnpm test`（vitest），与后端 `unittest` 分开跑。

- AC28 详情页动态（事件流）：单卡详情必须能看这张卡「经历过的每一步」——谁（daemon / human）在什么时间、做了哪类动作（认领、完成、失败、打回、中断、人工取消等）。数据来自 `attempts` 之外的 `events` 表：新接口 `GET /api/tasks/<id>/events?project=<path|data_dir|name>` 按事件 id 升序返回 `{events:[{id, at, actor, type, payload}]}`；任务不存在回 `404 tasks.not_found`（与「任务存在但还没有事件」的 `{events: []}` 区分开），缺 `project` 回 `400 project.required`。payload 存的是 JSON 字符串，接口要解码成对象再返回，解不出来就原样给字符串（不报错）。前端事件类型必须翻译成人话（未知 type 原样显示、不能崩）。

- AC29 三区壳（图标轨 + 侧栏 + 内容）：看板改成 HiFox 式的三区布局——最左 56px 图标轨（看板 / 收件箱 / 统计 / 设置 + 底部机器图标），中间 280px 侧栏（产品名、项目列表可切换、加号占位、进阶指引占位），右侧内容区（顶部 40px 全局条：项目名 + 计数徽标 + 搜索入口 `Ctrl K` + 连接状态与时间）。四个页面用 `?view=` 持久化（刷新后保持，非法值回落看板）。整页外边距 8px、容器圆角描边，与 HiFox 实测一致。

- AC30 主题与空列折叠：界面默认浅色纸面、跟随系统 `prefers-color-scheme` 切暗色，两套都由同一组语义令牌（surface/panel/panel-2/edge/ink/muted/faint/accent/accent-ink）驱动，组件里不硬编码颜色。看板列去掉底板，只留列头（状态点 + 名称 + 计数）；0 张卡的列不占横向空间，收进右侧「折叠的列」窄条（每行状态点 + 名称 + 计数，点击可展开）。

- AC31 拖拽改状态（受控）：卡片可拖拽。落点只允许「取消」这一种安全动作——拖到「已取消」列即调 cancel（确认后执行，失败给提示）；拖到其它列只提示「状态由 daemon 驱动，人工只能取消/重试/审批」，不得假装修改状态。这条限制是刻意的：把「拖拽 = 任意改状态」做出来会是假象。

- AC32 命令面板与整页详情：`Ctrl/Cmd+K` 打开命令面板，模糊过滤全部项目的任务标题，选中即切到该任务所属项目并打开详情（不能读到别的库）。详情从「右侧抽屉」升级为「整页」（面包屑 + 24px 标题 + meta 徽标 + 描述 + 验收标准 + 动态/尝试时间线双 tab + 右属性栏含动作按钮）；深链 `?task=<id>&project=<path>` 能直接打开指定卡。收件箱升级为整页三 tab（收件箱 / 稍后 / 已清理，「稍后」存本机 `localStorage`，不写回后端）。

- AC33 对话页（复刻 Orca 接入 agent 的对话）：图标轨新增「对话」页。后端 `POST /api/chat`（body `{project, text}`）用 `dsh headless --json` 在**该项目的仓库目录**里跑一轮 agent，把 dsh 的原生事件（session / status / tool_call / tool_result / text / final / error）逐条转成 SSE 回推；同一段对话用 dsh 的 `--session-id` 续多轮（首轮省略该参数，dsh 回 session 事件后记住 id）。前端用 `fetch` + `ReadableStream` 读 SSE：`text` 逐段拼成助手气泡（真流式），`tool_call`/`tool_result` 按 `callId` 配成工具卡片（运行中=黄点、完成=绿点、失败=红点，可点开看命令与输出），`error` 显示错误条。约束：对话只对当前选中的项目；项目校验失败回 `400 project.required`、空文本回 `400`；写操作沿用回环/token 授权。dsh headless 是非交互一次性模式（`--approval-policy` 只有 `ask|never`），没有「点 Allow 才放行」的审批握手，因此不做假审批卡，只做真实工具卡片；默认模型走本机 magpie 网关（`--patch` 覆盖 agent-default-model），避开需要 key 的 deepseek-official。

- AC34 视觉重做（参照 DSH 的 DeepSeek 品牌卡）：整套前端令牌换成 DSH `dsh-claude-style` 插件的 DeepSeek 品牌卡——accent `#4d6bfe`、浅画布 `#fbfcff`、深画布 `#13161d`、浅文字 `#131416`、深文字 `#f4f9ff`、读者气泡浅 `#ecf0ff`/深 `#262b36`、hover-plate 浅 `#f0f1f4`/深 `#2b2f37`；圆角阶梯 4/8/16px、4px 节奏、浅色默认 + 系统暗色（`prefers-color-scheme`）。三区壳改为「图标轨（56px，品牌蓝 B 标） + 项目侧栏（268px，选中行 accent 洗色） + 内容区顶栏（40px，居中搜索 pill + 右侧状态徽标）」，整页去圆角浮层、直接坐满窗口。对话页按 STYLE.md「Process rows · Column」把一组工具调用收成一张过程卡（1px 描边 + 8px 圆角、每行 36px、行间 0.5px 分隔线、行首无图标、行尾 chevron 展开），读者气泡改用卡片 bubble 洗色而非品牌实心蓝；composer 改为实体卡片（附件 / 模型 / 权限 / 目录 / 发送一行，底部不淡出）。看板列头 24px、任务卡 12px 圆角带轻投影、统计页 16px 卡片。约束：功能与交互（导航、SSE、写操作、附件、模型/权限）一律不变，只换视觉层；后端 405 条测试、前端 vitest 15 条全绿，`tsc -b` / `vite build` 通过；四页 + 暗色均经 headless Chrome 真实点击逐页截图核对。

- AC35 工作区连续性与可访问性：Rail 在看板/收件箱/对话/统计/设置之间切换时，即使当前打开任务详情，也必须退出详情并让 URL、激活图标和内容区一致；每个项目的对话在切页时保持挂载，草稿、消息和进行中的请求状态不得因查看其它页面而丢失。对话输出仅在用户距底部不足 96px 时自动跟随，向上阅读时不强制滚底，并提供「回到最新」；助手正文支持安全的段落、列表、粗体、行内/围栏代码与 http(s) 链接，不执行 HTML 或危险协议。窄屏（<768px）项目栏改为可关闭抽屉，详情主区与属性栏上下排列，375px/768px 均不得出现整页横向溢出。空「已取消」列从首次拖拽起就是合法落点；看板不得保留无动作入口。搜索面板具备 `role=dialog`、`aria-modal`、Tab/Shift+Tab 焦点圈定、Escape 关闭与焦点恢复；辅助文字令牌在浅/深画布上的对比度均至少 4.5:1。前端行为测试、后端全量测试及真实浏览器交互均须通过。

- AC36 真实停止生成：生成期间发送按钮原位变为「停止生成」，点击后仅停止当前 `turn_id`，不得影响其它项目或新轮次。停止必须结束后端 dsh 进程及其工具子进程，不能只中断浏览器读取；客户端断开或事件回调异常同样不得留下孤儿进程。停止后过程卡显示「已停止 · N 步未完成」，运行工具标为停止，消息显示「已停止生成」，流式光标消失且 composer 恢复，可继续发送。未知或已结束 turn 返回 404，空 turn_id 返回 400，停止接口继续遵守项目写入权限。验收须同时覆盖单元测试、真实浏览器取消态和操作系统无残留进程。

- AC37 刷新连续性与中断诚实：每个项目的消息、草稿、附件写入本机 `localStorage`，刷新后按项目恢复；历史只留最近 100 条消息，单个工具输出最多保存 4000 字符，超出截断并标注「历史记录已截断」。恢复时，刷新前未完成的助手消息必须标为「中断」而非成功或已停止：过程卡显示「已中断 · N 步未完成」，运行中的工具标为「中断」，消息出现「页面刷新，输出未完整接收」，且发送可用。活动 `turn_id` 存本标签页 `sessionStorage`，同一标签页刷新要能补发一次幂等 `/api/chat/stop` 停掉旧轮次，其它标签页不得看到或误停该轮次；`pagehide` 用 `sendBeacon` 兜底。流异常中断（包括刷新卸载）不得清除轮次记录，只有正常读完流才清除。验收须覆盖前端行为用例、`tsc -b` / `vite build`，并用真实浏览器刷新验证服务端收到停止请求且系统无残留进程。

- AC38 daemon 非阻塞派发：daemon 的调度循环不得被单个任务的执行拖住。`tick()` 只做依赖阻塞检查、空闲槽计算、`claim_ready` 与提交，必须立即返回；实际执行交给常驻线程池，池大小由 `concurrency` 决定。一张慢卡（单卡默认超时 1800 秒）执行期间，新入队且依赖满足的 ready 卡必须能在下一次轮询被认领并启动，不因慢卡而停摆。停止 daemon 时必须排空并终止已提交任务，进程退出后不得遗留 running/review；正常达到 `max_iterations` 时也要等已提交任务自然结束再退出。验收覆盖三条路径：`tick` 不等待执行；慢卡期间新 ready 卡可启动；停止/中断不遗留 running。
