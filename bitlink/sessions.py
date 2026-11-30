"""会话视图：把「常驻对话」和「任务执行会话」汇总成一份只读快照。

两类会话的数据来源不同，前端需要在一个页面同时看到：

1. 常驻会话（hub / 对话页）：`hub.sqlite` 的 conversations 表记录历史；
   `chat._ACTIVE` 里是本进程正在跑的轮次（进程启动时尚未落库）。
2. 执行会话（每张卡）：项目库 `bitlink.db` 的 tasks/attempts。exec 与 review
   的 session id 原本要等子进程结束才写进 attempts，这里在运行中额外从
   `attempts/<task>/<n>/events.jsonl` 与 `review.jsonl` 的首段事件解析，
   所以「正在执行的会话」在跑的时候就能显示。

只读：本模块不写任何库，也不启动进程。
"""

import json
import os
import sqlite3
from datetime import datetime, timezone

from bitlink import chat as chat_module
from bitlink import db as db_module
from bitlink import hub as hub_module
from bitlink import manager as manager_module
from bitlink import pipeline as pipeline_module
from bitlink import procs
from bitlink import running as running_module

RECENT_LIMIT = 20
CONVERSATION_LIMIT = 200


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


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


def _seconds_since(value):
    started = _epoch(value)
    if started is None:
        return None
    return max(0, int(datetime.now(timezone.utc).timestamp() - started))


def _project_key(path):
    return os.path.normcase(os.path.realpath(os.path.abspath(path or ".")))


def _file_info(path):
    if not path:
        return None, None
    try:
        stat = os.stat(path)
    except OSError:
        return None, None
    modified = datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(timespec="seconds")
    return stat.st_size, modified


def _first_session(path):
    if not path or not os.path.isfile(path):
        return None
    try:
        return procs.first_session_id(path)
    except OSError:
        return None


def _clean_label(label, project_name):
    """旧库里可能有控制台编码坏掉的 label，别把它直接展示出来。"""
    if not label:
        return ""
    if "\ufffd" in label or any(0xD800 <= ord(ch) <= 0xDFFF for ch in label):
        return f"{project_name} · 会话" if project_name else "会话"
    return label


def _conversation_payload(conversation, project, turn):
    project_path = conversation.get("project_path") or ""
    name = ""
    if project:
        name = project["name"]
    elif project_path:
        name = os.path.basename(project_path.rstrip("\\/"))
    return {
        "session_id": conversation.get("session_id") or "",
        "project_path": project_path,
        "project_name": name,
        "label": _clean_label(conversation.get("label") or "", name),
        "source": conversation.get("source") or "hub",
        "created_at": conversation.get("created_at"),
        "last_used_at": conversation.get("last_used_at"),
        "status": "active" if turn else "idle",
        "turn": turn,
    }


def _conversations(store, projects):
    """常驻会话列表：历史会话 + 尚未落库的活跃轮次。"""
    by_path = {_project_key(project["path"]): project for project in projects}
    active_turns = chat_module.active_turns()
    active_by_path = {}
    for turn in active_turns:
        active_by_path.setdefault(_project_key(turn.get("project_path")), []).append(turn)

    rows = []
    seen = set()
    for conversation in store.list_conversations(limit=CONVERSATION_LIMIT):
        project_path = conversation.get("project_path") or ""
        # 只展示仍在本机 BitLink 项目清单里的会话，避免点开已删除的临时项目。
        if _project_key(project_path) not in by_path:
            continue
        session_id = conversation.get("session_id") or ""
        seen.add(session_id)
        project = by_path.get(_project_key(project_path))
        candidates = active_by_path.get(_project_key(project_path), [])
        turn = None
        for item in candidates:
            # 轮次刚启动时还没有 session id，只能按项目匹配；一旦拿到 id 就精确匹配。
            if not item.get("session_id") or item.get("session_id") == session_id:
                turn = item
                break
        rows.append(_conversation_payload(conversation, project, turn))

    for turn in active_turns:
        session_id = turn.get("session_id")
        if session_id and session_id in seen:
            continue
        if _project_key(turn.get("project_path")) not in by_path:
            continue
        project = by_path.get(_project_key(turn.get("project_path")))
        rows.append(
            {
                "session_id": session_id or "",
                "project_path": turn.get("project_path") or "",
                "project_name": project["name"] if project else "",
                "label": (project["name"] + " · 对话") if project else "对话",
                "source": "chat",
                "created_at": turn.get("started_at"),
                "last_used_at": turn.get("last_event_at") or turn.get("started_at"),
                "status": "active",
                "turn": turn,
            }
        )

    rows.sort(
        key=lambda item: (
            0 if item["status"] == "active" else 1,
            -(_epoch(item.get("last_used_at")) or 0),
        )
    )
    return rows


def _attempt_for_task(conn, task):
    row = conn.execute(
        "SELECT * FROM attempts WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1",
        (task["id"],),
    ).fetchone()
    return dict(row) if row else None


def _execution_payload(project, task, attempt):
    attempt_no = (attempt or {}).get("attempt_no") or task.get("attempt_count") or 1
    attempt_dir = os.path.join(project["data_dir"], "attempts", task["id"], str(attempt_no))
    exec_log = (attempt or {}).get("exec_jsonl_path") or os.path.join(attempt_dir, "events.jsonl")
    review_log = (attempt or {}).get("review_jsonl_path") or os.path.join(attempt_dir, "review.jsonl")

    exec_session = (attempt or {}).get("exec_session_id") or _first_session(exec_log)
    review_session = (attempt or {}).get("review_session_id") or _first_session(review_log)
    exec_size, exec_modified = _file_info(exec_log)
    review_size, review_modified = _file_info(review_log)
    last_event_at = None
    for candidate in (exec_modified, review_modified):
        if candidate and (last_event_at is None or candidate > last_event_at):
            last_event_at = candidate

    marker = running_module.read_marker(project["data_dir"], task["id"]) or {}
    pid = marker.get("pid")
    started_at = (attempt or {}).get("started_at") or task.get("updated_at")
    phase = (attempt or {}).get("phase") or ""
    if task.get("status") == db_module.STATUS_REVIEW and phase == "completed":
        phase = "reviewing"

    return {
        "project_path": project["path"],
        "project_name": project["name"],
        "task_id": task["id"],
        "title": task.get("title") or "",
        "status": task.get("status"),
        "attempt_no": attempt_no,
        "phase": phase,
        "exec_session_id": exec_session,
        "review_session_id": review_session,
        "worktree_path": task.get("worktree_path"),
        "pid": pid,
        "pid_alive": running_module.pid_is_alive(pid) if pid else False,
        "started_at": started_at,
        "elapsed_seconds": _seconds_since(started_at),
        "timeout_seconds": task.get("timeout_seconds"),
        "exec_log_path": exec_log,
        "exec_log_size": exec_size,
        "review_log_path": review_log,
        "review_log_size": review_size,
        "last_event_at": last_event_at,
        "last_event_age_seconds": _seconds_since(last_event_at),
        # 精简流水线：阶段状态 + 正在做什么，不带日志条目
        "pipeline": pipeline_module.build(project["data_dir"], task, attempt, compact=True),
    }


def _executions(projects):
    rows = []
    errors = []
    for project in projects:
        try:
            conn = db_module.connect(project["data_dir"], readonly=True)
        except (sqlite3.Error, OSError) as exc:
            errors.append({"project": project["name"], "error": f"{type(exc).__name__}: {exc}"})
            continue
        try:
            tasks = conn.execute(
                "SELECT * FROM tasks WHERE status IN (?, ?) ORDER BY updated_at, id",
                (db_module.STATUS_RUNNING, db_module.STATUS_REVIEW),
            ).fetchall()
            for task in tasks:
                attempt = _attempt_for_task(conn, task)
                rows.append(_execution_payload(project, dict(task), attempt))
        except sqlite3.Error as exc:
            errors.append({"project": project["name"], "error": f"{type(exc).__name__}: {exc}"})
        finally:
            conn.close()
    rows.sort(key=lambda item: -(_epoch(item.get("started_at")) or 0))
    return rows, errors


def _recent(projects):
    rows = []
    for project in projects:
        try:
            conn = db_module.connect(project["data_dir"], readonly=True)
        except (sqlite3.Error, OSError):
            continue
        try:
            attempts_rows = conn.execute(
                "SELECT a.*, t.title, t.status AS task_status FROM attempts a "
                "JOIN tasks t ON t.id = a.task_id "
                "WHERE (a.exec_session_id IS NOT NULL AND a.exec_session_id <> '') "
                "   OR (a.review_session_id IS NOT NULL AND a.review_session_id <> '') "
                "ORDER BY COALESCE(a.ended_at, a.started_at) DESC LIMIT ?",
                (RECENT_LIMIT,),
            ).fetchall()
        except sqlite3.Error:
            attempts_rows = []
        finally:
            conn.close()
        for attempt in attempts_rows:
            item = dict(attempt)
            started = _epoch(item.get("started_at"))
            ended = _epoch(item.get("ended_at"))
            rows.append(
                {
                    "project_path": project["path"],
                    "project_name": project["name"],
                    "task_id": item["task_id"],
                    "title": item.get("title") or "",
                    "status": item.get("task_status"),
                    "attempt_no": item.get("attempt_no"),
                    "phase": item.get("phase"),
                    "exec_session_id": item.get("exec_session_id"),
                    "review_session_id": item.get("review_session_id"),
                    "exec_exit_code": item.get("exec_exit_code"),
                    "review_verdict": item.get("review_verdict"),
                    "started_at": item.get("started_at"),
                    "ended_at": item.get("ended_at"),
                    "duration_seconds": int(ended - started) if started is not None and ended is not None else None,
                }
            )
    rows.sort(key=lambda item: -(item.get("ended_at") and _epoch(item["ended_at"]) or 0))
    return rows[:RECENT_LIMIT]


def snapshot(store, projects=None):
    """所有会话的只读快照。单个项目库读不了只记 errors，不影响其它项目。"""
    if projects is None:
        projects = hub_module.scan_projects()
    executions, errors = _executions(projects)
    message_counts = store.message_counts() if hasattr(store, "message_counts") else {}
    return {
        "generated_at": _now(),
        "queue": message_counts,
        "conversations": _conversations(store, projects),
        "executions": executions,
        "recent": _recent(projects),
        "manager": manager_module.status_snapshot(),
        "errors": errors,
    }
