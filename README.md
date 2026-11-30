# BitLink

本地任务编排器：把「一句话/一批卡」变成由 `codex exec` 执行、独立 worktree 隔离、复审把关的提交。核心是三条契约——**验收标准可机检**、**报告五字段 + 证据可复核**、**复审独立进程**。

## 快速开始

```bash
python3 -m bitlink init --project .     # 初始化（数据目录在 %LOCALAPPDATA%\BitLink\<hash>）
python3 -m bitlink add --file cards.json # 建卡
python3 -m bitlink serve                # 起看板：打开 http://127.0.0.1:8788/
python3 -m bitlink manager              # 常驻巡检：自动守护所有项目的 daemon
python3 -m bitlink daemon               # 也可只跑单个项目（与 manager 二选一）
```

daemon 按 `concurrency` 维持常驻并发槽：慢卡执行期间，新入队且依赖满足的卡会在下一轮轮询被认领，不会被单卡拖住。

`bitlink manager` 是确定性的常驻调度巡检，不是 AI：它扫描本机已初始化项目，为每个项目启动并守护一个 daemon，把槽位、待派发、失败与最近事件写到 `manager.json` / `manager-events.jsonl`；daemon 异常退出会按 `--max-restarts` 上限重启。任务分发、并发上限、优先级和失败重试仍由 daemon 的代码规则执行——对话页和中枢只负责提需求，模型不参与调度。看板「会话」页的「调度会话」块会展示它的运行状态和巡检事件。

Windows 上第一次跑 daemon 前，要在数据目录的 `config.json` 里选沙箱模式：

```json
{"exec": {"windows_sandbox": "bypass"}}
```

`bypass` = 不套沙箱（产物可读，隔离边界只有 worktree）；`service` = 用系统沙箱服务（更严，但产物可能读不出来）。

## 看板

`bitlink serve` 同时托管浏览器看板：按状态分列的卡片、单卡详情页（描述/验收标准/尝试时间线，含复审结论、分数、归因、执行与复审沙箱）、项目切换与统计。状态变化走 SSE 推送，不用刷新。

「对话」页可以对着当前项目真跑 agent；消息、草稿与附件按项目保存在本机，刷新后恢复。刷新前没跑完的输出会如实标成「中断」，并在恢复时停掉旧轮次，不会假装成功或已停止。输入框上方可切换「对话 / 派发任务」：派发模式只把需求交给 planner 拆成任务卡入队，不会启动执行，需要另开 `bitlink daemon` 才会跑。

「会话」页把两类会话放在同一张视图里：**常驻会话**（对话页按项目保活的 dsh 会话 + 中枢 `/say` 历史会话，标出来源、最近使用与进行中的轮次）和**执行会话**（当前 `running` / `review` 的任务 attempt，显示 exec 与 review 两条 session id、PID、已运行时间与 worktree）。顶部「调度会话」块展示 `bitlink manager` 的存活、项目槽位与最近巡检事件；底部保留最近 20 条执行会话，方便对照「执行与复审是两个不同会话」的隔离证据。

顶上有一条「需我处理」：只挑 `复审中 / 失败 / 卡住` 的卡，按该先看的顺序排（复审挡着依赖链，排最前）。没有这类卡时整条消失。

抽屉里可以直接做人工干预：`通过`、`打回`（必填原因）、`重试`、`取消`（二次确认）。可用动作由卡片当前状态决定，不合法的动作返回 409 而不是悄悄忽略。

写操作默认只允许本机（回环地址）。要让别的机器也能改，在 `config.json` 里配一个 token：

```json
{ "serve": { "token": "自己定的一串" } }
```

请求带上同名头 `X-BitLink-Token`。绑在非回环地址又没配 token 时，服务启动会警告，跨机写操作一律拒绝。

改前端：`cd web && pnpm install && pnpm build`，然后重开页面（`pnpm dev` 走 5173 并代理到 8788）。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `bitlink init` / `add` / `plan` / `list` / `show` | 建库、建卡、让 planner 拆卡、看列表与单卡详情 |
| `bitlink daemon` | 派发并执行（独立 worktree，pass 后提交） |
| `bitlink manager` | 常驻巡检并守护所有项目的 daemon；写调度状态与事件 |
| `bitlink serve` / `say` | 看板服务；把一句话交给 router 判定并执行 |
| `bitlink stats` / `lessons` | 聚合统计；当前会注入 planner 的历史打回经验 |
| `bitlink cancel` / `retry` / `approve` / `reject` | 人工干预（daemon 不覆盖人工结果） |

退出码：`0` 成功、`2` 输入非法、`3` 环境不满足、`4` 没拿到可接受结果（超时、消息失败、状态不允许）。

## 测试

```bash
PYTHONUTF8=1 PYTHONPATH=tests python3 -m unittest discover -s tests -t .   # 后端与集成
cd web && pnpm test                                                        # 前端（vitest）
```

两套分开跑：后端 431 条（含真实子进程与临时仓库），前端 34 条（收件箱排序、动作栏的按钮与错误处理、对话刷新连续性、会话页聚合展示、对话页派发任务、调度 Manager）。

产物与设计记录在 `artifacts/bitlink/`（需求、设计、代码报告、测试报告、知识沉淀）。
