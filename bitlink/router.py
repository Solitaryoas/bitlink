"""消息路由：判定「哪个项目、续还是新开」，再执行并把结果落库。

判定和执行是两步，判定结果先写 `decisions` 再动手；任何一步失败都会在库里
留下失败原因，不会出现「消息没了但不知道派到哪」的状态。
"""

import json
import os
import uuid
from datetime import datetime

from bitlink import cards as cards_module
from bitlink import config as config_module
from bitlink import db
from bitlink import hub as hub_module
from bitlink import planner as planner_module
from bitlink import lessons as lessons_module
from bitlink import versions
from bitlink import procs
from bitlink.jsonout import find_json_object

MODES = ("continue", "new", "task")
CLASSIFY_TIMEOUT = 180
CHAT_TIMEOUT = 900
MAX_LABEL = 80
MAX_CONVERSATIONS = 50


class RouteError(ValueError):
    """消息无法完成路由（识别不出项目、会话不存在等）。"""


def build_classify_prompt(text, projects, conversations, project_hint=None):
    lines = [
        "你是 BitLink 的中枢调度器。判断下面这条消息属于哪个项目，以及应该",
        "继续一个已有对话、新开一个对话，还是拆成任务卡交给执行器。",
        "",
        "## 可选项目",
    ]
    for project in projects:
        lines.append(f"- 路径：{project['path']}（名称：{project['name']}）")
    lines += ["", "## 已有对话（session_id / 所属项目 / 主题）"]
    if conversations:
        for conversation in conversations:
            label = (conversation.get("label") or "").replace("\n", " ")
            lines.append(
                f"- {conversation['session_id']} | {conversation['project_path']} | {label}"
            )
    else:
        lines.append("- （无）")
    if project_hint:
        lines += [
            "",
            "## 约束",
            f"用户已用 --project 指定项目：{project_hint}，只能输出这个路径。",
        ]
    lines += [
        "",
        "## 消息",
        text.strip(),
        "",
        "## 判定规则",
        "- 问问题、讨论方案、要我解释代码：能接上某个已有对话就用 continue，否则 new",
        "- 明确要求改代码、加功能、修 bug：用 task，并把需求改写成一段可执行的需求描述",
        "- continue 时必须给出 conversations 里列出的 session_id，不许编造",
        "- 项目只能用上面列出的路径之一，不许输出不存在的路径",
        "",
        "## 输出要求",
        "只输出一个 JSON 对象，不要 markdown 围栏，不要额外解释：",
        '{"project": "项目绝对路径", "mode": "continue|new|task", '
        '"session_id": "continue 时填，否则 null", "reason": "一句话说明为什么这样判", '
        '"request": "task 模式下的需求描述，其余模式可为空"}',
    ]
    return "\n".join(lines)


def parse_classification(text):
    """从模型输出里取判定 JSON；容忍围栏与前后散文。"""
    payload = find_json_object(
        text or "", lambda item: isinstance(item.get("mode"), str)
    )
    if payload is None:
        raise RouteError("判定输出里找不到带 mode 的 JSON 对象")
    return payload


def resolve_project(value, projects):
    if not isinstance(value, str) or not value.strip():
        return None
    raw = value.strip().strip('"').strip("'")
    # realpath 而不是 abspath：Windows 上 `%TEMP%` 常带 8.3 短名（SOLITA~1），
    # 与登记时用的长名不是同一个字符串，但指向同一个目录。
    wanted = os.path.normcase(os.path.realpath(os.path.abspath(raw)))
    for project in projects:
        if os.path.normcase(os.path.realpath(os.path.abspath(project["path"]))) == wanted:
            return project
    lowered = raw.lower()
    by_name = [
        project
        for project in projects
        if project["name"].lower() == lowered
        or os.path.basename(project["path"].rstrip("\\/")).lower() == lowered
    ]
    if len(by_name) == 1:
        return by_name[0]
    partial = [
        project
        for project in projects
        if lowered in project["path"].lower() or project["name"].lower() in lowered
    ]
    if len(partial) == 1:
        return partial[0]
    return None


def last_agent_message(jsonl_path):
    """从事件流里取最后一条 agent 消息；用于 `-o` 文件缺失时的兜底。"""
    message = None
    try:
        with open(jsonl_path, "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    payload = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if payload.get("type") != "item.completed":
                    continue
                item = payload.get("item") or {}
                if item.get("type") == "agent_message" and item.get("text"):
                    message = item["text"]
    except OSError:
        return None
    return message


def _card_payload(task):
    """把任务行转成前端可渲染的小卡片；blocked_by 在库里是 JSON 字符串。"""
    blocked_by = task.get("blocked_by") or []
    if isinstance(blocked_by, str):
        try:
            parsed = json.loads(blocked_by)
        except (TypeError, ValueError):
            parsed = []
        blocked_by = parsed if isinstance(parsed, list) else []
    return {
        "id": task["id"],
        "title": task["title"],
        "status": task["status"],
        "priority": task.get("priority") or 0,
        "blocked_by": blocked_by,
    }


def dispatch_task(
    project,
    text,
    *,
    message_id=None,
    executable=("codex",),
    config_loader=None,
    planner_factory=None,
    filename_prefix=None,
):
    """把一段需求交给 planner 拆成任务卡并入队；不启动执行器。

    这是 `/say` 的 task 模式和对话页「派发任务」共用的唯一建卡入口。调用方
    只负责决定项目与需求文本；plan 草稿、任务行、来源版本都由这里统一落库。
    """
    request = (text or "").strip()
    if not request:
        raise RouteError("派发任务需要非空的需求描述")
    load_config = config_loader or config_module.load_config
    config = load_config(project["path"])
    data_dir = config["data_dir"]
    plans_dir = os.path.join(data_dir, "plans")
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    seed = str(message_id or uuid.uuid4().hex)
    prefix = filename_prefix or ("route" if message_id else "chat")
    out_path = os.path.join(plans_dir, f"{stamp}-{prefix}-{seed[:8]}.json")
    raw_path = os.path.join(plans_dir, f"{stamp}-{prefix}-{seed[:8]}-raw.json")
    os.makedirs(plans_dir, exist_ok=True)

    repo = db.Repository(db.connect(data_dir))
    try:
        db.migrate(repo.conn)
        tasks = repo.list_tasks()
        existing_ids = [task["id"] for task in tasks]
        existing_titles = [
            task["title"]
            for task in tasks
            if task["status"] in (db.STATUS_READY, db.STATUS_RUNNING, db.STATUS_REVIEW)
        ]
        completed_titles = [
            task["title"] for task in tasks if task["status"] == db.STATUS_DONE
        ]
        factory = planner_factory or planner_module.Planner
        planner = factory(
            executable=executable,
            project_root=project["path"],
            model=(config.get("plan") or {}).get("model"),
        )
        plan_config = config.get("plan") or {}
        plan = planner.plan(
            request,
            out_path,
            raw_path,
            timeout_seconds=plan_config.get("timeout_seconds", 300),
            lessons=lessons_module.collect_lessons(
                repo.conn, plan_config.get("lessons", 5)
            ),
            existing_ids=existing_ids,
            existing_titles=existing_titles,
            completed_titles=completed_titles,
        )
        card_ids = repo.create_cards(
            plan["cards"], planner_prompt_version=versions.PLANNER_PROMPT_VERSION
        )
        card_details = [
            _card_payload(task)
            for task in (repo.get_task(card_id) for card_id in card_ids)
            if task is not None
        ]
    finally:
        repo.close()

    return {
        "mode": "task",
        "cards": card_ids,
        "card_details": card_details,
        "draft": plan["draft_path"],
        "plan_session_id": plan["session_id"],
        "warnings": plan["warnings"],
        "note": "任务卡已入队，需要该项目执行 bitlink worker 才会开始跑",
    }


class Router:
    """把一条消息从判定推进到执行结果；所有依赖都可注入，便于测试。"""

    def __init__(
        self,
        store,
        codex=("codex",),
        projects_provider=None,
        runner=None,
        config_loader=None,
        planner_factory=None,
        classify_timeout=CLASSIFY_TIMEOUT,
        chat_timeout=CHAT_TIMEOUT,
    ):
        self.store = store
        self.codex = [codex] if isinstance(codex, str) else list(codex)
        self.projects_provider = projects_provider or hub_module.scan_projects
        self.runner = runner or self._run_process
        self.load_config = config_loader or config_module.load_config
        self.planner_factory = planner_factory or planner_module.Planner
        self.classify_timeout = classify_timeout
        self.chat_timeout = chat_timeout

    # --- 入口 -----------------------------------------------------------

    def process(self, message):
        message_id = message["id"]
        decision_id = None
        try:
            projects = self.projects_provider()
            if not projects:
                raise RouteError("没有任何已初始化的项目，先对目标仓库执行 bitlink init")
            hint_path = None
            hint = (message.get("project_hint") or "").strip()
            if hint:
                hinted = resolve_project(hint, projects)
                if hinted is None:
                    raise RouteError(
                        f"指定的项目没有初始化：{hint}，先对该仓库执行 bitlink init"
                    )
                projects = [hinted]
                hint_path = hinted["path"]
            conversations = self.store.list_conversations(limit=MAX_CONVERSATIONS, source="hub")
            if hint_path is not None:
                conversations = [
                    item
                    for item in conversations
                    if item["project_path"] == hint_path
                ]
            payload = self.classify(
                message["text"],
                projects,
                conversations,
                seed=f"{message_id}:classify",
                project_hint=hint_path,
            )
            project = resolve_project(payload.get("project"), projects)
            if project is None:
                raise RouteError(f"没识别出项目：{payload.get('project')!r}")
            mode = payload.get("mode")
            if mode not in MODES:
                raise RouteError(f"不支持的执行模式：{mode!r}")
            session_id = payload.get("session_id") or None
            request = (payload.get("request") or "").strip() or message["text"]
            reason = (payload.get("reason") or "").strip()

            if mode == "continue":
                conversation = self.store.get_conversation(session_id or "")
                if conversation is None or conversation["project_path"] != project["path"]:
                    raise RouteError(
                        f"要续接的会话不存在或不属于该项目：{session_id!r}"
                    )

            decision_id = self.store.add_decision(
                message_id, project["path"], mode, session_id, reason, request
            )
            self.store.set_message(message_id, hub_module.MESSAGE_EXECUTING)

            if mode == "continue":
                result = self._execute_continue(project, message, session_id)
            elif mode == "new":
                result = self._execute_new(project, message)
            else:
                result = self._execute_task(project, message, request)

            result.update(
                {
                    "mode": mode,
                    "project": project["path"],
                    "reason": reason,
                    "decision_id": decision_id,
                }
            )
            self.store.finish_decision(decision_id, "done", result)
            self.store.set_message(message_id, hub_module.MESSAGE_DONE)
            return result
        except Exception as exc:  # 任何失败都要落库，不能让消息停在中间态
            self._fail(message_id, decision_id, message["text"], exc)
            raise

    # --- 判定 -----------------------------------------------------------

    def classify(self, text, projects, conversations, seed="classify", project_hint=None):
        prompt = build_classify_prompt(text, projects, conversations, project_hint)
        run_dir = self._run_dir(seed)
        outcome = self._run(
            ["exec", "--skip-git-repo-check", "-s", "read-only"],
            [prompt],
            cwd=hub_module.home_dir(),
            run_dir=run_dir,
            timeout=self.classify_timeout,
        )
        if outcome.timed_out:
            raise RouteError(f"判定超时（{self.classify_timeout} 秒）")
        if outcome.exit_code != 0:
            raise RouteError(f"判定进程退出码 {outcome.exit_code}，详见 {outcome.stderr_path}")
        raw = self._read_outcome_text(outcome)
        if not raw:
            raw = self._read_path(outcome.jsonl_path)
        return parse_classification(raw)

    # --- 执行 -----------------------------------------------------------

    def _execute_continue(self, project, message, session_id):
        conversation = self.store.get_conversation(session_id)
        recorded = conversation.get("last_cwd") or ""
        cwd = recorded if recorded and os.path.isdir(recorded) else project["path"]
        run_dir = self._run_dir(message["id"])
        args = ["exec", "resume", *self._sandbox_args(project["path"])]
        outcome = self._run(
            args, [session_id, message["text"]], cwd=cwd, run_dir=run_dir, timeout=self.chat_timeout
        )
        result = self._finish_chat(outcome, "continue", session_id)
        result["cwd"] = cwd
        if cwd != recorded:
            result["cwd_fallback"] = recorded or None
        self.store.upsert_conversation(
            session_id, project["path"], cwd, None
        )
        return result

    def _execute_new(self, project, message):
        run_dir = self._run_dir(message["id"])
        args = [
            "exec",
            "--skip-git-repo-check",
            "-C",
            project["path"],
            "-s",
            "workspace-write",
            *self._sandbox_args(project["path"]),
        ]
        outcome = self._run(
            args, [message["text"]], cwd=project["path"], run_dir=run_dir, timeout=self.chat_timeout
        )
        result = self._finish_chat(outcome, "new", getattr(outcome, "session_id", None))
        if result["session_id"]:
            self.store.upsert_conversation(
                result["session_id"],
                project["path"],
                project["path"],
                message["text"][:MAX_LABEL],
            )
        return result

    def _execute_task(self, project, message, request):
        # 保持 Router 的可注入依赖（测试里的 planner_factory / config_loader）
        # 同时让对话页能直接复用同一段建卡逻辑。
        return dispatch_task(
            project,
            request,
            message_id=message["id"],
            executable=self.codex,
            config_loader=self.load_config,
            planner_factory=self.planner_factory,
        )

    # --- 子进程 ---------------------------------------------------------

    def _run(self, options, positionals, cwd, run_dir, timeout):
        os.makedirs(run_dir, exist_ok=True)
        out_path = os.path.join(run_dir, f"last-message-{uuid.uuid4().hex[:6]}.txt")
        jsonl_path = os.path.join(run_dir, "events.jsonl")
        stderr_path = os.path.join(run_dir, "stderr.log")
        # 选项必须排在位置参数之前：resume 的 SESSION_ID / PROMPT 之后不再接开关
        command = [*self.codex, *options, "--json", "-o", out_path, *positionals]
        outcome = self.runner(command, cwd, timeout, jsonl_path, stderr_path)
        outcome.out_path = out_path
        # ProcOutcome 只带 stdout/stderr 路径，这里补齐成执行结果契约
        if not getattr(outcome, "jsonl_path", None):
            outcome.jsonl_path = jsonl_path
        if not getattr(outcome, "stderr_path", None):
            outcome.stderr_path = stderr_path
        return outcome

    @staticmethod
    def _run_process(command, cwd, timeout, jsonl_path, stderr_path):
        return procs.run_process(command, jsonl_path, stderr_path, timeout, cwd=cwd)

    def _sandbox_args(self, project_path):
        if os.name != "nt":
            return []
        try:
            config = self.load_config(project_path)
        except Exception:
            return []
        mode = (config.get("exec") or {}).get("windows_sandbox")
        if mode == "bypass":
            return ["--dangerously-bypass-approvals-and-sandbox"]
        return []

    def _finish_chat(self, outcome, mode, session_id):
        if outcome.timed_out:
            raise RouteError(f"会话执行超时（{self.chat_timeout} 秒）")
        text = self._read_outcome_text(outcome)
        if not text:
            text = last_agent_message(outcome.jsonl_path) or ""
        if outcome.exit_code != 0:
            raise RouteError(
                f"codex 退出码 {outcome.exit_code}，详见 {outcome.stderr_path or 'stderr.log'}"
            )
        detected = getattr(outcome, "session_id", None) or procs.first_session_id(
            outcome.jsonl_path
        )
        # 续接时以入参为准：resume 的事件流可能先出现父会话 id
        final_session = session_id if mode == "continue" and session_id else detected
        return {
            "mode": mode,
            "session_id": final_session or session_id,
            "reply": text.strip(),
            "jsonl": outcome.jsonl_path,
        }

    @staticmethod
    def _read_outcome_text(outcome):
        path = getattr(outcome, "out_path", None)
        if not path:
            return None
        return Router._read_path(path)

    @staticmethod
    def _read_path(path):
        if not path:
            return None
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as handle:
                return handle.read()
        except OSError:
            return None

    def _run_dir(self, seed):
        token = uuid.uuid5(uuid.NAMESPACE_URL, f"bitlink:{seed}").hex[:12]
        return os.path.join(hub_module.home_dir(), "runs", token)

    # --- 失败落库 -------------------------------------------------------

    def _fail(self, message_id, decision_id, text, exc):
        error = str(exc) or type(exc).__name__
        try:
            if decision_id is None:
                decision_id = self.store.add_decision(
                    message_id, None, None, None, error, text
                )
            self.store.finish_decision(decision_id, "failed", {"error": error})
            self.store.set_message(message_id, hub_module.MESSAGE_FAILED, error)
        except Exception:
            # 落库本身失败时不再掩盖原始异常
            pass
