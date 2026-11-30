"""任务卡流水线：把一张卡从入队到提交走过的阶段算成一张只读视图。

五个阶段固定有序：排队 → 准备工作区 → 执行 → 复审 → 提交。
每张卡只有一个处理它的 daemon，所以「它现在走到哪一步」完全由库里的
tasks / attempts / events 三张表加上 `attempts/<task>/<n>/` 下的日志文件决定，
不需要 daemon 额外上报——这也是它能在 daemon 重启、页面刷新后照样成立的原因。

时间来源（全部是已有事实，不做估算之外的推断）：

- 排队：`tasks.created_at` → 第一条 `claimed` 事件
- 准备工作区：`claimed` → `events.jsonl` 的创建时间（执行会话第一次落盘）
- 执行：`events.jsonl` 创建 → `report.json` 的修改时间（执行中则尚未结束）
- 复审：`review.jsonl` 创建 → `attempts.ended_at`
- 提交：`attempts.ended_at` → `done` 事件

日志事件本身不带时间戳，所以「执行日志」只按顺序展示，不伪造时间。

只读：本模块不写任何库，也不启动进程。
"""

import json
import os
import time
from datetime import datetime, timezone

from bitlink import db as db_module

STAGES = (
    ("queued", "排队"),
    ("worktree", "准备工作区"),
    ("exec", "执行"),
    ("review", "复审"),
    ("commit", "提交"),
)

STATE_PENDING = "pending"
STATE_ACTIVE = "active"
STATE_DONE = "done"
STATE_FAILED = "failed"
STATE_SKIPPED = "skipped"

LOG_TAIL_LIMIT = 200
LOG_READ_LIMIT = 8 * 1024 * 1024
TEXT_LIMIT = 400
FILE_NAMES_LIMIT = 4

_TERMINAL_WITHOUT_CLAIM = (db_module.STATUS_CANCELLED,)
_EXEC_FAILURE_PHASES = ("failed", "timeout", "interrupted")
_FILE_CHANGE_LABEL = {"add": "新增", "update": "修改", "delete": "删除"}


def _epoch(value):
    """ISO 时间 → epoch 秒；空值或坏值返回 None。"""
    if not value:
        return None
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return None


def _iso(epoch):
    if epoch is None:
        return None
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="seconds")


def _birth(path):
    """文件创建时间（epoch 秒）；拿不到创建时间的平台退回元数据变更时间。"""
    try:
        stat = os.stat(path)
    except OSError:
        return None
    birth = getattr(stat, "st_birthtime", None)
    return birth if birth is not None else stat.st_ctime


def _modified(path):
    try:
        return os.stat(path).st_mtime
    except OSError:
        return None


def _clip(text, limit=TEXT_LIMIT):
    if text is None:
        return ""
    if not isinstance(text, str):
        text = json.dumps(text, ensure_ascii=False)
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _item_text(item_type, item):
    if item_type == "command_execution":
        # codex 在 Windows 上给每条命令都套一层 powershell 包装，露出真正要跑的那段就够了
        command = str(item.get("command") or "")
        marker = " -Command "
        position = command.find(marker)
        if command.lower().startswith(("powershell", "cmd", "\"c:\\windows")) and position >= 0:
            command = command[position + len(marker) :]
        return _clip(command)
    if item_type == "file_change":
        parts = []
        for change in (item.get("changes") or [])[:FILE_NAMES_LIMIT]:
            if not isinstance(change, dict):
                continue
            verb = _FILE_CHANGE_LABEL.get(change.get("kind") or "", "改动")
            parts.append(f"{verb} {os.path.basename(str(change.get('path') or ''))}")
        total = len(item.get("changes") or [])
        if total > FILE_NAMES_LIMIT:
            parts.append(f"等 {total} 个文件")
        return "、".join(parts)
    if item_type == "web_search":
        return _clip(f"搜索 {item.get('query') or ''}")
    if item_type in ("reasoning", "agent_message"):
        return _clip(item.get("text") or "")
    return _clip(json.dumps(item, ensure_ascii=False))


def _consume(item, entries, by_id, counts):
    kind = item.get("type") or "unknown"
    if kind in ("item.started", "item.completed"):
        payload = item.get("item") if isinstance(item.get("item"), dict) else {}
        item_type = payload.get("type") or "item"
        item_id = str(payload.get("id") or "")
        text = _item_text(item_type, payload)
        if kind == "item.started":
            entry = {"kind": kind, "item_type": item_type, "id": item_id, "status": "running", "text": text}
            entries.append(entry)
            if item_id:
                by_id[item_id] = entry
            return
        counts[item_type] = counts.get(item_type, 0) + 1
        entry = by_id.get(item_id)
        if entry is None:
            entry = {"kind": kind, "item_type": item_type, "id": item_id, "status": "completed", "text": text}
            entries.append(entry)
        entry["kind"] = kind
        entry["status"] = "completed"
        entry["text"] = text or entry.get("text") or ""
        if payload.get("exit_code") is not None:
            entry["exit_code"] = payload.get("exit_code")
        return
    text = ""
    if kind == "thread.started":
        text = _clip(f"会话 {item.get('thread_id') or ''}")
    elif kind == "turn.started":
        text = "开始一轮"
    elif kind == "turn.completed":
        usage = item.get("usage") if isinstance(item.get("usage"), dict) else {}
        text = (
            f"一轮结束 · 输入 {usage.get('input_tokens', '—')} tok · 输出 {usage.get('output_tokens', '—')} tok"
        )
    elif kind == "error":
        text = _clip(item.get("message") or json.dumps(item, ensure_ascii=False))
    else:
        text = _clip(json.dumps(item, ensure_ascii=False))
    entries.append({"kind": kind, "item_type": "", "id": "", "status": "completed", "text": text})


def read_log(path):
    """解析一份 codex JSONL 日志：条目列表（旧→新）、各类条目完成数、仍在进行中的条目。"""
    if not path or not os.path.isfile(path):
        return None
    size = os.path.getsize(path)
    entries = []
    by_id = {}
    counts = {}
    truncated = False
    try:
        with open(path, "rb") as handle:
            if size > LOG_READ_LIMIT:
                handle.seek(size - LOG_READ_LIMIT)
                handle.readline()  # 丢掉可能被截断的半行
                truncated = True
            data = handle.read()
    except OSError:
        return None
    for raw in data.decode("utf-8", "replace").splitlines():
        line = raw.strip()
        if not line:
            continue
        try:
            item = json.loads(line)
        except ValueError:
            entries.append({"kind": "unparsed", "item_type": "", "id": "", "status": "completed", "text": _clip(line)})
            continue
        if not isinstance(item, dict):
            continue
        _consume(item, entries, by_id, counts)
    running = [entry for entry in entries if entry["status"] == "running"]
    last = {}
    for entry in entries:
        if entry["item_type"]:
            last[entry["item_type"]] = entry["text"]
    return {
        "entries": entries[-LOG_TAIL_LIMIT:],
        "truncated": truncated or len(entries) > LOG_TAIL_LIMIT,
        "counts": counts,
        "in_progress": [_clip(entry["text"], 120) for entry in running[:3]],
        "last": last,
        "updated_at": _iso(_modified(path)),
        "size": size,
    }


def _event_at(events, event_type):
    for event in events or []:
        if event.get("type") == event_type:
            return _epoch(event.get("at"))
    return None


def _stage(key, label, state, started=None, ended=None, detail=None, now=None):
    duration = None
    if started is not None and state != STATE_SKIPPED:
        close = ended if ended is not None else (now if state == STATE_ACTIVE else None)
        if close is not None:
            duration = max(0, int(close - started))
    return {
        "key": key,
        "label": label,
        "state": state,
        "started_at": _iso(started),
        "ended_at": _iso(ended),
        "duration_seconds": duration,
        "detail": detail,
    }


def _row_dict(cursor, row):
    if row is None:
        return None
    if isinstance(row, dict):
        return dict(row)
    return {column[0]: value for column, value in zip(cursor.description, row)}


def _stage_agents(data_dir, attempt):
    """每个阶段由谁处理：agent 名 + 所用模型（读 config.json，只读、不建目录）。

    执行 / 复审是真正的 LLM 阶段，模型取 config 的 exec.model / review.model
    （None 表示用执行器默认模型）；排队 / 工作区 / 提交是确定性步骤，没有模型。
    """
    config = {}
    try:
        path = os.path.join(data_dir, "config.json")
        if os.path.isfile(path):
            with open(path, "r", encoding="utf-8-sig") as handle:
                payload = json.load(handle)
            if isinstance(payload, dict):
                config = payload
    except (OSError, ValueError):
        config = {}
    exec_model = (config.get("exec") or {}).get("model")
    review_model = (config.get("review") or {}).get("model")
    static = attempt.get("review_mode") == "static"
    return {
        "queued": {"agent": "调度器", "model": None},
        "worktree": {"agent": "git worktree", "model": None},
        "exec": {"agent": "Codex", "model": exec_model},
        "review": {"agent": "静态闸门" if static else "Codex 复审", "model": None if static else review_model},
        "commit": {"agent": "git", "model": None},
    }


def load(conn, data_dir, task, compact=False):
    """从项目库里读出这张卡的最新尝试与事件，再算流水线。"""
    attempt_cursor = conn.execute(
        "SELECT * FROM attempts WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1", (task["id"],)
    )
    attempt = _row_dict(attempt_cursor, attempt_cursor.fetchone())
    events_cursor = conn.execute("SELECT at, type FROM events WHERE task_id = ? ORDER BY id", (task["id"],))
    events = [_row_dict(events_cursor, row) for row in events_cursor.fetchall()]
    try:
        return build(data_dir, task, attempt, events, compact=compact)
    except OSError:
        # 日志文件读不了不该让整张卡消失：退化成「没有活动信息」的流水线
        return build(data_dir, task, attempt, events, compact=True)


def build(data_dir, task, attempt=None, events=None, compact=False, now=None):
    """一张卡的流水线视图。

    `attempt` 默认取最新一次尝试；`compact=True` 用于看板快照——不带日志条目，
    避免每秒把整份日志推给所有看板客户端。
    """
    now = time.time() if now is None else now
    attempt = attempt or {}
    status = task.get("status")
    phase = attempt.get("phase") or ""
    verdict = attempt.get("review_verdict")
    reason = attempt.get("reason")
    attempt_no = attempt.get("attempt_no") or task.get("attempt_count") or 1
    attempt_dir = os.path.join(data_dir, "attempts", task["id"], str(attempt_no))
    exec_log = attempt.get("exec_jsonl_path") or os.path.join(attempt_dir, "events.jsonl")
    review_log = attempt.get("review_jsonl_path") or os.path.join(attempt_dir, "review.jsonl")
    report_path = attempt.get("report_path") or os.path.join(attempt_dir, "report.json")

    created_at = _epoch(task.get("created_at"))
    # 认领时间以最新一次尝试为准：attempts.started_at 就是认领那一刻写入的，
    # 重试过的卡会有多条 claimed 事件，不能拿第一条。
    claimed_at = _epoch(attempt.get("started_at")) or _event_at(events, "claimed")
    done_at = _event_at(events, "done")
    ended_at = _epoch(attempt.get("ended_at"))
    exec_birth = _birth(exec_log)
    exec_end = _modified(report_path) if report_path and os.path.isfile(report_path) else None
    if exec_end is None and phase != "running" and exec_birth is not None:
        exec_end = _modified(exec_log)
    review_birth = _birth(review_log)
    review_end = ended_at if verdict else None

    stages = []

    # 1. 排队：建卡 → 被 daemon 认领
    if claimed_at is not None:
        stages.append(_stage("queued", STAGES[0][1], STATE_DONE, created_at, claimed_at, now=now))
    elif status == db_module.STATUS_READY:
        stages.append(_stage("queued", STAGES[0][1], STATE_ACTIVE, created_at, now=now))
    elif status == db_module.STATUS_BLOCKED:
        stages.append(
            _stage("queued", STAGES[0][1], STATE_ACTIVE, created_at, detail=task.get("block_reason"), now=now)
        )
    else:
        stages.append(_stage("queued", STAGES[0][1], STATE_SKIPPED, created_at))

    # 2. 准备工作区：认领 → 执行日志第一次落盘
    if claimed_at is None:
        state = STATE_SKIPPED if status in _TERMINAL_WITHOUT_CLAIM else STATE_PENDING
        stages.append(_stage("worktree", STAGES[1][1], state, claimed_at))
    elif exec_birth is not None:
        stages.append(_stage("worktree", STAGES[1][1], STATE_DONE, claimed_at, exec_birth, now=now))
    elif status == db_module.STATUS_RUNNING:
        stages.append(_stage("worktree", STAGES[1][1], STATE_ACTIVE, claimed_at, now=now))
    else:
        stages.append(_stage("worktree", STAGES[1][1], STATE_DONE, claimed_at))

    # 3. 执行
    if claimed_at is None:
        state = STATE_SKIPPED if status in _TERMINAL_WITHOUT_CLAIM else STATE_PENDING
        stages.append(_stage("exec", STAGES[2][1], state, exec_birth))
    elif phase == "running" and status == db_module.STATUS_RUNNING:
        stages.append(_stage("exec", STAGES[2][1], STATE_ACTIVE, exec_birth, detail="执行会话运行中", now=now))
    elif phase in _EXEC_FAILURE_PHASES:
        stages.append(_stage("exec", STAGES[2][1], STATE_FAILED, exec_birth, exec_end, detail=reason, now=now))
    elif exec_birth is None and status == db_module.STATUS_RUNNING and ended_at is None:
        # 认领了但还没有日志：不是失败也不是完成，如实标成进行中
        stages.append(_stage("exec", STAGES[2][1], STATE_ACTIVE, exec_birth, now=now))
    else:
        exit_code = attempt.get("exec_exit_code")
        detail = f"退出码 {exit_code}" if exit_code is not None else None
        # 日志已被清理的旧尝试：按尝试结果算走完，不因为读不到日志就永远亮着
        stages.append(_stage("exec", STAGES[2][1], STATE_DONE, exec_birth, exec_end, detail=detail, now=now))

    # 4. 复审：执行没走完就不会开始；静态闸门没有复审会话，直接算走完
    exec_state = stages[-1]["state"]
    if attempt.get("review_mode") == "static":
        stages.append(_stage("review", STAGES[3][1], STATE_DONE, review_birth, review_end, detail="静态闸门", now=now))
    elif exec_state in (STATE_FAILED, STATE_SKIPPED):
        stages.append(_stage("review", STAGES[3][1], STATE_SKIPPED, review_birth))
    elif exec_state in (STATE_PENDING, STATE_ACTIVE):
        stages.append(_stage("review", STAGES[3][1], STATE_PENDING, review_birth))
    elif verdict == "reject" or phase == "rejected":
        stages.append(
            _stage("review", STAGES[3][1], STATE_FAILED, review_birth, review_end, detail=attempt.get("review_reason"), now=now)
        )
    elif verdict == "pass":
        stages.append(_stage("review", STAGES[3][1], STATE_DONE, review_birth, review_end, detail=f"评分 {attempt.get('review_score')}", now=now))
    elif status == db_module.STATUS_REVIEW:
        stages.append(_stage("review", STAGES[3][1], STATE_ACTIVE, review_birth, now=now))
    else:
        stages.append(_stage("review", STAGES[3][1], STATE_SKIPPED, review_birth))

    # 5. 提交：前一步还没走完时它只是「还没轮到」，不是「跳过」
    review_state = stages[-1]["state"]
    if task.get("commit_sha") or status == db_module.STATUS_DONE:
        stages.append(
            _stage("commit", STAGES[4][1], STATE_DONE, ended_at or review_end, done_at, detail=task.get("commit_sha"), now=now)
        )
    elif review_state == STATE_DONE and status == db_module.STATUS_REVIEW:
        stages.append(_stage("commit", STAGES[4][1], STATE_ACTIVE, ended_at, now=now))
    elif review_state in (STATE_PENDING, STATE_ACTIVE):
        stages.append(_stage("commit", STAGES[4][1], STATE_PENDING))
    else:
        stages.append(_stage("commit", STAGES[4][1], STATE_SKIPPED))

    if status in _TERMINAL_WITHOUT_CLAIM:
        stages = [
            {**stage, "state": STATE_SKIPPED} if stage["state"] == STATE_PENDING else stage
            for stage in stages
        ]

    # 每个阶段标注处理它的 agent / 模型，侧边栏据此显示「谁在跑这一步」
    agents = _stage_agents(data_dir, attempt)
    for stage in stages:
        info = agents.get(stage["key"]) or {}
        stage["agent"] = info.get("agent")
        stage["model"] = info.get("model")

    current = None
    for key, _ in STAGES:
        stage = next(item for item in stages if item["key"] == key)
        if stage["state"] == STATE_ACTIVE:
            current = key
            break

    # 当前该看哪份日志：复审进行中看复审，否则有执行日志就看执行
    source = None
    log_path = None
    if current == "review" and review_log and os.path.isfile(review_log):
        source, log_path = "review", review_log
    elif exec_log and os.path.isfile(exec_log):
        source, log_path = "exec", exec_log
    elif review_log and os.path.isfile(review_log):
        source, log_path = "review", review_log
    log = read_log(log_path) if log_path else None

    activity = None
    if log is not None:
        activity = {
            "source": source,
            "counts": log["counts"],
            "in_progress": log["in_progress"],
            "last_message": log["last"].get("agent_message") or "",
            "last_command": log["last"].get("command_execution") or "",
            "log_updated_at": log["updated_at"],
            "log_size": log["size"],
        }
        if not compact:
            activity["log"] = log["entries"]
            activity["log_truncated"] = log["truncated"]

    pipeline = {
        "attempt_no": attempt_no,
        "attempt_count": task.get("attempt_count") or 0,
        "stages": stages,
        "current": current,
        "activity": activity,
    }
    if compact:
        for stage in pipeline["stages"]:
            stage.pop("duration_seconds", None)
    return pipeline
