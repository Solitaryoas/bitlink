"""命令行入口：init/add/plan/list/show/cancel/retry/approve/reject/daemon/dashboard/serve/say。

退出码统一为：0 成功、2 输入非法、3 不存在或环境不满足、
4 没拿到可接受结果（状态不允许该操作、`say` 等待超时或消息执行失败）。
"""

import argparse
import json
import os
import shlex
import sys
import time

from bitlink import cards as cards_module
from bitlink import actions as actions_module
from bitlink import config as config_module
from bitlink import db
from bitlink import hub as hub_module
from bitlink import planner as planner_module
from bitlink import dashboard as dashboard_module
from bitlink import report as report_module
from bitlink import router as router_module
from bitlink import server as server_module
from bitlink import lessons as lessons_module
from bitlink import versions

EXIT_OK = 0
EXIT_INPUT = 2
EXIT_ENV = 3
EXIT_STATE = 4

COMMANDS = (
    "init",
    "add",
    "plan",
    "list",
    "show",
    "cancel",
    "retry",
    "approve",
    "reject",
    "daemon",
    "manager",
    "dashboard",
    "serve",
    "say",
    "stats",
    "lessons",
)

# 状态机只有一份：CLI 与看板共用 actions.py 里的定义与实现
CANCELLABLE = actions_module.CANCELLABLE
RETRYABLE = actions_module.RETRYABLE
REJECTABLE = actions_module.REJECTABLE


class CliError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _add_common(parser, suppress_defaults=False):
    default = argparse.SUPPRESS if suppress_defaults else None
    parser.add_argument("--project", default=default, help="项目路径，默认当前目录")
    parser.add_argument("--data-dir", default=default, help="数据目录，默认放在项目之外")
    parser.add_argument(
        "--json",
        dest="json",
        action="store_true",
        default=argparse.SUPPRESS if suppress_defaults else False,
        help="以 JSON 输出",
    )


def build_parser():
    parser = argparse.ArgumentParser(prog="bitlink", description="本地任务编排器")
    _add_common(parser)
    subparsers = parser.add_subparsers(dest="command", required=True)

    for name in COMMANDS:
        sub = subparsers.add_parser(name)
        _add_common(sub, suppress_defaults=True)
        if name == "add":
            sub.add_argument("--file", required=True, help="任务卡 JSON 文件")
        if name == "plan":
            sub.add_argument("--request", default=None, help="需求文本")
            sub.add_argument("--file", default=None, help="从文件读取需求文本")
            sub.add_argument("--out", default=None, help="草稿输出路径，默认写进 <data-dir>/plans/")
            sub.add_argument(
                "--apply",
                action="store_true",
                help="校验通过后直接入队；不加时只出草稿，不动数据库",
            )
        if name == "list":
            sub.add_argument("--status", default=None)
        if name in ("show", "cancel", "retry", "approve"):
            sub.add_argument("task_id")
        if name == "approve":
            sub.add_argument("--note", default=None, help="人工放行备注，写进事件")
        if name == "reject":
            sub.add_argument("task_id")
            sub.add_argument("--reason", default="")
        if name == "daemon":
            sub.add_argument("--concurrency", type=int, default=None)
        if name == "manager":
            sub.add_argument("--interval", type=float, default=2.0, help="巡检间隔秒数")
            sub.add_argument("--concurrency", type=int, default=None, help="覆盖每个项目的并发上限")
            sub.add_argument("--max-restarts", type=int, default=3, help="单个 daemon 连续异常后的最大重启次数")
        if name == "dashboard":
            sub.add_argument("--host", default=None)
            sub.add_argument("--port", type=int, default=None)
        if name == "serve":
            sub.add_argument("--host", default="127.0.0.1", help="监听地址，默认只本机")
            sub.add_argument("--port", type=int, default=8788)
        if name == "say":
            sub.add_argument("text", nargs="?", default=None, help="消息内容")
            sub.add_argument("--file", default=None, help="从文件读取消息内容")
            sub.add_argument(
                "--no-wait", action="store_true", help="只入队，不等执行结果"
            )
            sub.add_argument(
                "--timeout", type=int, default=1800, help="等待执行结果的秒数"
            )
    return parser


def _is_json(args):
    return bool(getattr(args, "json", False))


def _print_json(payload):
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def _open_repository(args, require_init=True):
    config = config_module.load_config(args.project, args.data_dir)
    data_dir = config["data_dir"]
    if require_init and not os.path.exists(db.db_path(data_dir)):
        raise CliError(
            EXIT_ENV, f"数据目录尚未初始化，请先运行 bitlink init（{data_dir}）"
        )
    repo = db.Repository(db.connect(data_dir))
    db.migrate(repo.conn)
    return config, repo


def _require_task(repo, task_id):
    task = repo.get_task(task_id)
    if task is None:
        raise CliError(EXIT_ENV, f"任务不存在：{task_id}")
    return task


# --- commands ----------------------------------------------------------


def cmd_init(args):
    try:
        project_root = config_module.git_toplevel(args.project or os.getcwd())
        base_ref = config_module.git_head(project_root)
    except config_module.ConfigError as exc:
        raise CliError(EXIT_ENV, str(exc)) from exc

    data_dir = (
        os.path.abspath(args.data_dir)
        if args.data_dir
        else config_module.default_data_dir(project_root)
    )
    os.makedirs(data_dir, exist_ok=True)

    repo = db.Repository(db.connect(data_dir))
    try:
        db.migrate(repo.conn)
        repo.set_meta("project_root", project_root)
        repo.set_meta("base_ref", base_ref)
    finally:
        repo.close()

    payload = {"project_root": project_root, "data_dir": data_dir, "base_ref": base_ref}
    if _is_json(args):
        _print_json(payload)
    else:
        print(f"已初始化\n项目: {project_root}\n数据目录: {data_dir}\nbase_ref: {base_ref}")
    return EXIT_OK


def cmd_add(args):
    config, repo = _open_repository(args)
    try:
        existing = {task["id"] for task in repo.list_tasks()}
        parsed = cards_module.load_cards_file(args.file, existing_ids=existing)
        warnings = [
            f"第 {index} 张卡（{card['title']}）：{warning}"
            for index, card in enumerate(parsed, start=1)
            for warning in cards_module.lint_acceptance(card["acceptance"])
        ]
        ids = repo.create_cards(parsed)
    finally:
        repo.close()
    if _is_json(args):
        _print_json({"ids": ids, "warnings": warnings})
    else:
        for warning in warnings:
            print(f"警告：{warning}", file=sys.stderr)
        for task_id in ids:
            print(task_id)
    return EXIT_OK


def _codex_command():
    """规划器用的 codex 可执行文件；BITLINK_CODEX 可覆盖（JSON 数组或命令字符串）。"""
    raw = os.environ.get("BITLINK_CODEX")
    if not raw:
        return "codex"
    if raw.strip().startswith("["):
        return json.loads(raw)
    return shlex.split(raw)


def cmd_plan(args):
    """把一段需求拆成任务卡草稿；默认只写文件，--apply 才入队。"""
    if args.request and args.file:
        raise CliError(EXIT_INPUT, "--request 与 --file 只能选一个")
    request = args.request
    if args.file:
        try:
            with open(args.file, "r", encoding="utf-8-sig") as handle:
                request = handle.read()
        except OSError as exc:
            raise CliError(EXIT_ENV, f"无法读取需求文件：{args.file}（{exc}）") from exc
    if not request or not request.strip():
        raise CliError(EXIT_INPUT, "缺少需求文本：用 --request 或 --file 提供")

    config, repo = _open_repository(args)
    try:
        existing = repo.list_tasks()
        plan_lessons = lessons_module.collect_lessons(
            repo.conn, (config.get("plan") or {}).get("lessons", 5)
        )
    finally:
        repo.close()
    existing_ids = {task["id"] for task in existing}
    active_statuses = {db.STATUS_READY, db.STATUS_RUNNING, db.STATUS_REVIEW}
    # 只有还在队列里的任务才算「别重复建卡」；done 单独告知，cancelled 不参与，
    # 否则被取消的卡会让规划器以为这件事已经有人做了，直接产出空计划。
    existing_titles = [task["title"] for task in existing if task["status"] in active_statuses]
    completed_titles = [task["title"] for task in existing if task["status"] == db.STATUS_DONE]

    plan_config = config.get("plan") or {}
    planner = planner_module.Planner(
        executable=_codex_command(),
        project_root=config["project_root"],
        model=plan_config.get("model"),
    )
    plans_dir = os.path.join(config["data_dir"], "plans")
    out_path = args.out or os.path.join(plans_dir, f"{time.strftime('%Y%m%d-%H%M%S')}.json")
    raw_path = os.path.splitext(out_path)[0] + ".raw.json"

    result = planner.plan(
        request,
        out_path,
        raw_path,
        plan_config.get("timeout_seconds") or 300,
        existing_ids=existing_ids,
        existing_titles=existing_titles,
        completed_titles=completed_titles,
        lessons=plan_lessons,
    )
    cards = result["cards"]

    ids = None
    if args.apply:
        config, repo = _open_repository(args)
        try:
            ids = repo.create_cards(
                cards, planner_prompt_version=versions.PLANNER_PROMPT_VERSION
            )
        finally:
            repo.close()

    if _is_json(args):
        payload = {
            "draft_path": result["draft_path"],
            "raw_path": result["raw_path"],
            "warnings": result["warnings"],
            "cards": cards,
        }
        if ids is not None:
            payload["ids"] = ids
        _print_json(payload)
        return EXIT_OK

    print(f"计划草稿：{result['draft_path']}")
    print(f"{'id':<10}{'依赖':<20}title")
    for card in cards:
        print(f"{card['id'][:8]:<10}{str(len(card['blocked_by'])) + ' 个':<20}{card['title']}")
    for warning in result["warnings"]:
        print(f"注意：{warning}")
    if ids is None:
        print(f"\n确认无误后入队：bitlink add --file \"{result['draft_path']}\"")
        print("或直接重跑并加 --apply。")
    else:
        print("\n已入队：" + " ".join(ids))
    return EXIT_OK


def _priority_text(row):
    """旧库没有 priority 列时按 0 显示，而不是渲染成 None。"""
    return str(row.get("priority") or 0)


def cmd_list(args):
    config, repo = _open_repository(args)
    try:
        rows = repo.list_tasks(args.status)
    finally:
        repo.close()
    if _is_json(args):
        _print_json(rows)
        return EXIT_OK
    if not rows:
        print("（没有任务）")
        return EXIT_OK
    print(f"{'id':<10}{'status':<12}{'attempts':<10}{'prio':<6}title")
    for row in rows:
        print(
            f"{row['id'][:8]:<10}{row['status']:<12}"
            f"{str(row['attempt_count']) + '/' + str(row['max_attempts']):<10}"
            f"{_priority_text(row):<10}{row['title']}"
        )
    return EXIT_OK


def cmd_stats(args):
    """把看板首页的统计搬到终端：一次通过率、耗时、归因、评分。"""
    config, repo = _open_repository(args)
    try:
        stats = dashboard_module.summary_stats(repo.conn)
    finally:
        repo.close()
    if _is_json(args):
        _print_json(stats)
        return EXIT_OK

    print(f"任务总数：{stats['tasks_total']}")
    statuses = "、".join(
        f"{name}={count}" for name, count in sorted(stats["by_status"].items())
    )
    print(f"按状态：{statuses or '（没有任务）'}")
    rate = "—" if stats["first_pass_rate"] is None else f"{stats['first_pass_rate'] * 100:.0f}%"
    print(f"一次通过率：{rate}（{stats['first_pass']}/{stats['done']}）")
    avg_attempts = "—" if stats["avg_attempts"] is None else stats["avg_attempts"]
    print(f"平均 attempts：{avg_attempts}")
    seconds = "—" if stats["avg_attempt_seconds"] is None else f"{stats['avg_attempt_seconds']} 秒"
    print(f"平均单次耗时：{seconds}")
    score = "—" if stats["avg_review_score"] is None else stats["avg_review_score"]
    print(f"平均 review 分：{score}（没给分的 review：{stats['reviewed_without_score']}）")
    categories = "、".join(
        f"{name}={count}" for name, count in sorted(stats["reject_categories"].items())
    )
    print(f"打回归因：{categories or '（没有打回记录）'}")
    print(f"静态闸门判定：{stats['static_reviews']} 次（未启动 reviewer）")
    print(f"无沙箱执行：{stats['unsandboxed_executions']} 次")
    return EXIT_OK


def cmd_lessons(args):
    """打印当前会注入 planner 的历史打回经验（慢环的可见面）。"""
    config, repo = _open_repository(args)
    try:
        limit = (config.get("plan") or {}).get("lessons", 5)
        payload = lessons_module.collect_lessons(repo.conn, limit)
    finally:
        repo.close()
    if _is_json(args):
        _print_json({"lessons": payload, "limit": limit})
        return EXIT_OK
    if not payload:
        print(f"没有可注入的经验（上限 {limit} 条）")
        return EXIT_OK
    print(f"会注入 planner 的经验（上限 {limit} 条）：")
    for lesson in payload:
        print(f"- {lesson['label']}：{lesson['count']} 次")
        for sample in lesson["samples"]:
            print(f"    - {sample}")
    return EXIT_OK


def cmd_show(args):
    config, repo = _open_repository(args)
    try:
        task = repo.show_task(args.task_id)
    finally:
        repo.close()
    if task is None:
        raise CliError(EXIT_ENV, f"任务不存在：{args.task_id}")
    if _is_json(args):
        _print_json(task)
        return EXIT_OK

    attempts = task["attempts"]
    print(f"id: {task['id']}")
    print(f"title: {task['title']}")
    print(f"status: {task['status']}")
    print(f"attempts: {task['attempt_count']}/{task['max_attempts']}")
    print(f"priority: {task.get('priority') or 0}")
    print(f"blocked_by: {task['blocked_by']}")
    print(f"branch: {task['branch']}")
    print(f"worktree: {task['worktree_path']}")
    print(f"base_commit: {task['base_commit']}")
    print(f"commit: {task['commit_sha']}")
    print(f"block_reason: {task['block_reason']}")
    print(f"plan_schema_version: {task['plan_schema_version']}")
    print(f"planner_prompt_version: {task['planner_prompt_version'] or ''}")
    print(f"created_at: {task['created_at']}")
    print(f"updated_at: {task['updated_at']}")
    print(f"acceptance: {task['acceptance']}")
    print(f"description: {task['description']}")
    print("尝试记录:")
    if not attempts:
        print("  （无）")
    for attempt in attempts:
        print(
            f"  #{attempt['attempt_no']} phase={attempt['phase']} "
            f"exit={attempt['exec_exit_code']} reason={attempt['reason']}"
        )
        print(f"    exec_session={attempt['exec_session_id']} review_session={attempt['review_session_id']}")
        print(f"    events.jsonl={attempt['exec_jsonl_path']}")
        print(f"    report.json={attempt['report_path']}")
        print(f"    review.jsonl={attempt['review_jsonl_path']}")
        print(f"    review_verdict={attempt['review_verdict']} review_reason={attempt['review_reason']}")
        print(f"    review_category={attempt['review_category'] or ''}")
        print(f"    review_score={_score_note(attempt['review_score'])}")
        print(f"    attempt_template={attempt['template_version'] or ''}")
        print(f"    review_mode={attempt['review_mode'] or ''}")
        print(f"    exec_sandbox={attempt.get('exec_sandbox') or ''}")
        print(f"    review_sandbox={attempt.get('review_sandbox') or ''}")
        evidence_note = _evidence_note(attempt["report_path"])
        if evidence_note:
            print(f"    {evidence_note}")
    return EXIT_OK


def _score_note(score):
    """评分为 -1/None 表示这次 review 没给分（旧库或模型漏写），显示成 unknown。"""
    if score is None or int(score) < 0:
        return "unknown"
    return str(int(score))


def _evidence_note(report_path):
    """报告证据的可复核性摘要；报告缺失或不合规时返回空串。"""
    if not report_path:
        return ""
    payload, error = report_module.load_report(report_path, persist=False)
    if error is not None:
        return ""
    if not payload["evidence"]:
        return "evidence=0 条（按契约应判失败）"
    if report_module.has_verifiable_evidence(payload):
        return f"evidence={len(payload['evidence'])} 条，可复核"
    return f"evidence={len(payload['evidence'])} 条，不可复核（缺命令或退出码）"


_ACTION_EXIT = {
    "action.unknown": EXIT_INPUT,
    "tasks.not_found": EXIT_ENV,
    "state.not_allowed": EXIT_STATE,
}


def _run_action(args, action, reason="", note=""):
    config, repo = _open_repository(args)
    try:
        actions_module.apply_action(repo, args.task_id, action, reason=reason, note=note)
    except actions_module.ActionError as exc:
        raise CliError(_ACTION_EXIT.get(exc.code, EXIT_STATE), exc.message) from exc
    finally:
        repo.close()
    return EXIT_OK


def cmd_cancel(args):
    return _run_action(args, "cancel")


def cmd_retry(args):
    return _run_action(args, "retry")


def cmd_approve(args):
    return _run_action(args, "approve", note=getattr(args, "note", ""))


def cmd_reject(args):
    return _run_action(args, "reject", reason=getattr(args, "reason", ""))


def cmd_daemon(args):
    from bitlink import daemon as daemon_module

    config = config_module.load_config(args.project, args.data_dir)
    data_dir = config["data_dir"]
    if not os.path.exists(db.db_path(data_dir)):
        raise CliError(EXIT_ENV, f"数据目录尚未初始化，请先运行 bitlink init（{data_dir}）")
    if args.concurrency:
        config["concurrency"] = args.concurrency
    instance = daemon_module.Daemon(config)
    try:
        instance.run()
    except daemon_module.AlreadyRunning as exc:
        raise CliError(EXIT_ENV, str(exc)) from exc
    return EXIT_OK


def cmd_manager(args):
    """常驻巡检并守护每个项目的 daemon；不启动 AI，只做确定性调度。"""
    from bitlink import daemon as daemon_module
    from bitlink import manager as manager_module

    project_paths = None
    if args.project:
        try:
            wanted = config_module.git_toplevel(args.project)
        except config_module.ConfigError as exc:
            raise CliError(EXIT_ENV, str(exc)) from exc
        wanted_key = os.path.normcase(os.path.realpath(os.path.abspath(wanted)))
        projects = hub_module.scan_projects()
        matches = [
            project
            for project in projects
            if os.path.normcase(os.path.realpath(os.path.abspath(project["path"]))) == wanted_key
        ]
        if not matches:
            raise CliError(
                EXIT_ENV,
                f"项目尚未初始化：{wanted}（先对该仓库执行 bitlink init）",
            )
        project_paths = [matches[0]["path"]]

    instance = manager_module.Manager(
        project_paths=project_paths,
        interval_seconds=args.interval,
        max_restarts=args.max_restarts,
        concurrency_override=args.concurrency,
    )
    print(
        "调度 Manager 已启动；用 Ctrl+C 停止。"
        f"（巡检间隔 {args.interval:g}s，状态写入 {manager_module._state_path()}）",
        flush=True,
    )
    try:
        instance.run()
    except daemon_module.AlreadyRunning as exc:
        raise CliError(EXIT_ENV, str(exc)) from exc
    return EXIT_OK


def cmd_dashboard(args):
    config = config_module.load_config(args.project, args.data_dir)
    data_dir = config["data_dir"]
    if not os.path.exists(db.db_path(data_dir)):
        raise CliError(EXIT_ENV, f"数据目录尚未初始化，请先运行 bitlink init（{data_dir}）")
    host = args.host or "127.0.0.1"
    port = args.port or config["dashboard"]["port"]
    try:
        dashboard_module.serve(data_dir, host=host, port=port)
    except OSError as exc:
        raise CliError(EXIT_ENV, f"看板启动失败：{exc}") from exc
    return EXIT_OK


def cmd_serve(args):
    """启动中枢服务：HTTP 收消息，后台串行判定与执行。"""
    store = hub_module.HubStore.open()
    reclaimed = store.reclaim_stale()
    if reclaimed:
        print(f"已回收 {reclaimed} 条卡住的中间态消息", flush=True)
    router = router_module.Router(
        store, codex=_codex_command(), projects_provider=lambda: _projects_for(args)
    )
    try:
        token = (config_module.load_config(args.project, args.data_dir).get("serve") or {}).get("token")
    except config_module.ConfigError:
        token = None
    if args.host not in ("127.0.0.1", "localhost", "::1") and not token:
        print(
            "警告：服务绑在非回环地址但 serve.token 未配置，看板写操作会被拒绝",
            flush=True,
        )
    print(f"中枢服务已启动：http://{args.host}:{args.port}", flush=True)
    try:
        server_module.serve(store, router, host=args.host, port=args.port, auth_token=token)
    except OSError as exc:
        raise CliError(EXIT_ENV, f"中枢服务启动失败：{exc}") from exc
    finally:
        store.close()
    return EXIT_OK


def cmd_say(args):
    """投递一条消息；默认等执行结束，把判定与结果一起打出来。"""
    text = args.text
    if args.file:
        try:
            with open(args.file, "r", encoding="utf-8-sig") as handle:
                text = handle.read()
        except OSError as exc:
            raise CliError(EXIT_ENV, f"无法读取消息文件：{args.file}（{exc}）") from exc
    if not text or not text.strip():
        raise CliError(EXIT_INPUT, "缺少消息内容：用位置参数或 --file 提供")
    if args.project:
        # 指定项目就当场校验：等 worker 异步判失败（退出码 4）会把「环境没准备好」
        # 混成「操作没结果」，用户还得去翻消息才知道是没 init。
        projects = _projects_for(args)
        if not projects:
            raise CliError(EXIT_ENV, "没有任何已初始化的项目，先对目标仓库执行 bitlink init")
        if router_module.resolve_project(args.project, projects) is None:
            raise CliError(
                EXIT_ENV,
                f"指定的项目没有初始化：{args.project}，先对该仓库执行 bitlink init",
            )

    store = hub_module.HubStore.open()
    try:
        message_id = store.add_message(text, args.project)
        router = router_module.Router(
            store, codex=_codex_command(), projects_provider=lambda: _projects_for(args)
        )
        if args.no_wait:
            payload = {"message_id": message_id, "status": hub_module.MESSAGE_PENDING}
        else:
            message = _wait_for_message(store, router, message_id, args.timeout)
            payload = {"message": message, "decision": store.get_decision(message_id)}
    finally:
        store.close()

    if _is_json(args):
        _print_json(payload)
    else:
        _print_say_result(payload)
    return _say_exit_code(payload)


def _say_exit_code(payload):
    """消息执行失败属于「没拿到可接受结果」，返回 4；入队与成功都算 0。"""
    if payload.get("status") == hub_module.MESSAGE_FAILED:
        return EXIT_STATE
    message = payload.get("message")
    if isinstance(message, dict) and message.get("status") == hub_module.MESSAGE_FAILED:
        return EXIT_STATE
    return EXIT_OK


def _projects_for(args):
    """候选项目：根目录下扫到的 + 显式 `--data-dir` 指定的那个。"""
    projects = list(hub_module.scan_projects())
    if getattr(args, "data_dir", None):
        extra = hub_module.project_for_data_dir(args.data_dir)
        if extra is not None:
            known = {os.path.normcase(os.path.abspath(item["path"])) for item in projects}
            if os.path.normcase(os.path.abspath(extra["path"])) not in known:
                projects.append(extra)
    return projects


def _wait_for_message(store, router, message_id, timeout):
    """只认领并执行指定消息，直到 done/failed 或超时。

    不能复用 Worker 的「认领队列最早一条」：否则 `say A` 会替队列里更早的
    `say --no-wait B` 跑掉 B，A 自己反而等不到结果。
    """
    deadline = time.monotonic() + max(1, timeout)
    finished = (hub_module.MESSAGE_DONE, hub_module.MESSAGE_FAILED)
    interval = server_module.WORKER_INTERVAL
    message = store.get_message(message_id)
    while message["status"] not in finished:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise CliError(
                EXIT_STATE,
                f"等待执行结果超时（{timeout} 秒），"
                f"消息仍停在 {message['status']}：{message_id}",
            )
        claimed = store.claim_message(message_id)
        if claimed is not None:
            try:
                router.process(claimed)
            except Exception as exc:  # noqa: BLE001
                # Router 自己会把失败写进 messages；能抛到这里说明连那一笔都没写成功，
                # 把真实异常报给用户，比继续空等到超时更有用。
                raise CliError(
                    EXIT_STATE,
                    f"处理消息时出错：{exc}（消息 {message_id} 停在 {claimed['status']}）",
                ) from exc
        message = store.get_message(message_id)
        if message["status"] not in finished:
            time.sleep(min(interval, max(0.05, remaining)))
    return message


def _print_say_result(payload):
    if "message" not in payload:
        print(f"已入队：{payload['message_id']}（状态 {payload['status']}）")
        return
    message = payload["message"]
    decision = payload.get("decision") or {}
    print(f"消息：{message['id']}  状态：{message['status']}")
    if message.get("error"):
        print(f"错误：{message['error']}")
        return
    result = decision.get("result") or {}
    if decision.get("project_path"):
        print(f"项目：{decision['project_path']}")
    if decision.get("mode"):
        print(f"模式：{decision['mode']}")
    if decision.get("reason"):
        print(f"判定：{decision['reason']}")
    if decision.get("session_id"):
        print(f"会话：{decision['session_id']}")
    if result.get("reply"):
        print(f"\n{result['reply']}")
    if result.get("cards"):
        print("任务卡：" + " ".join(result["cards"]))
    for warning in result.get("warnings") or []:
        print(f"警告：{warning}")
    if result.get("note"):
        print(result["note"])


HANDLERS = {
    "init": cmd_init,
    "add": cmd_add,
    "plan": cmd_plan,
    "list": cmd_list,
    "show": cmd_show,
    "cancel": cmd_cancel,
    "retry": cmd_retry,
    "approve": cmd_approve,
    "reject": cmd_reject,
    "daemon": cmd_daemon,
    "manager": cmd_manager,
    "dashboard": cmd_dashboard,
    "serve": cmd_serve,
    "say": cmd_say,
    "stats": cmd_stats,
    "lessons": cmd_lessons,
}


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return HANDLERS[args.command](args)
    except CliError as exc:
        print(f"错误：{exc.message}", file=sys.stderr)
        return exc.code
    except config_module.ConfigError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return EXIT_ENV
    except cards_module.CardError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return EXIT_INPUT
    except planner_module.PlanError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return EXIT_INPUT
    except router_module.RouteError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return EXIT_INPUT
    except KeyboardInterrupt:
        print("已中断", file=sys.stderr)
        return 130
