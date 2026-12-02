"""DSH 会话的原生 fork。

DSH 的会话日志是 v4 JSONL（首行 header，其余每行一个带 seq 的事件，桌面端
默认 zstd 压缩）。原生分支在格式上只需要三样东西：

1. 复制父会话到某个轮次边界（含该边界）的事件前缀；
2. 在前缀末尾写一条 ``session/end-seed`` 标记，声明该位置是继承切口；
3. 用 ``forked`` 原因补齐父会话在切口处尚未收尾的工具结果 / step / turn。

这样新会话被 ``dsh --session-id`` 恢复时，会把前缀当作继承历史，后续轮次
继续追加自己的事件，父子上下文天然一致，不需要再注入摘要。
"""

from __future__ import annotations

import glob
import json
import os
import re
import time
import uuid

try:  # Python 3.14+ 自带 zstd
    from compression import zstd  # type: ignore
except ImportError:  # pragma: no cover - 低版本 Python 只能读明文日志
    zstd = None


class ForkError(Exception):
    """原生 fork 失败；code 供 HTTP 层映射状态码。"""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _units(text: str):
    """按 JS 的 charCodeAt 口径遍历 UTF-16 code unit。"""
    encoded = text.encode("utf-16-le", "surrogatepass")
    for index in range(0, len(encoded), 2):
        yield int.from_bytes(encoded[index : index + 2], "little")


def _safe_unit(code: int) -> bool:
    char = chr(code)
    return char != "~" and bool(re.match(r"^[A-Za-z0-9._-]$", char))


def encode_segment(raw: str) -> str:
    """会话 id → 单段目录名（与 dsh 的 encodeSegment 一致）。"""
    if not raw:
        raise ForkError("fork.invalid_id", "会话 id 不能为空")
    if raw == ".":
        return "~002E"
    if raw == "..":
        return "~002E~002E"
    out = []
    for code in _units(raw):
        if _safe_unit(code):
            out.append(chr(code))
        else:
            out.append("~%04X" % code)
    return "".join(out)


def project_key(cwd: str) -> str:
    """项目路径 → dsh 的 project 目录名（分隔符合并成 '-'，超长截断）。"""
    if not cwd:
        raise ForkError("fork.invalid_cwd", "会话缺少 cwd")
    out = []
    separator_run = False
    for code in _units(cwd):
        char = chr(code)
        if char in "/\\:":
            if not separator_run:
                out.append("-")
            separator_run = True
        elif _safe_unit(code):
            out.append(char)
            separator_run = False
        else:
            out.append("~%04X" % code)
            separator_run = False
    readable = "".join(out).lstrip("-") or "root"
    return "--%s--" % readable[:251]


def sessions_root() -> str:
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    return os.path.join(home, "sessions")


def find_log(session_id: str, cwd: str | None = None) -> str:
    """定位会话日志；优先按 cwd 推导，找不到再全量 glob。"""
    root = sessions_root()
    names = ("session.v4.jsonl.zstd", "session.v4.jsonl")
    candidates = []
    if cwd:
        folder = os.path.join(root, project_key(cwd), encode_segment(session_id))
        candidates.extend(os.path.join(folder, name) for name in names)
    for path in candidates:
        if os.path.isfile(path):
            return path
    for folder in glob.glob(os.path.join(root, "*", encode_segment(session_id))):
        for name in names:
            path = os.path.join(folder, name)
            if os.path.isfile(path):
                return path
    raise ForkError("fork.session_log_missing", "找不到父会话的 dsh 日志：%s" % session_id)


def read_log(path: str):
    with open(path, "rb") as handle:
        raw = handle.read()
    if path.endswith(".zstd"):
        if zstd is None:
            raise ForkError("fork.zstd_unavailable", "当前 Python 不支持 zstd，无法读取会话日志")
        raw = zstd.decompress(raw)
    lines = [json.loads(line) for line in raw.decode("utf-8").splitlines() if line.strip()]
    if not lines or lines[0].get("type") != "session":
        raise ForkError("fork.bad_log", "会话日志缺少 header")
    return lines[0], lines[1:]


def resolve_boundary(events: list, at_turn: int | None = None) -> int:
    """返回 fork 的包含边界 seq；at_turn 是 1 起的 dsh 轮次。"""
    if not events:
        raise ForkError("fork.empty_session", "父会话还没有任何事件，无法分支")
    if at_turn is None:
        return int(events[-1]["seq"])
    if not isinstance(at_turn, int) or at_turn < 1:
        raise ForkError("fork.bad_turn", "at_turn 必须是正整数")
    ends = [
        int(event["seq"])
        for event in events
        if event.get("type") == "turn/end"
    ]
    if at_turn > len(ends):
        raise ForkError(
            "fork.turn_missing",
            "父会话只记录了 %d 轮，找不到第 %d 轮" % (len(ends), at_turn),
        )
    return ends[at_turn - 1]


_FORKED_TEXT = {
    "started": (
        "The history inherited by this branch records this tool call starting but does not include "
        "its result. The parent session may have completed it after the fork point. Decide whether "
        "to retry from the tool semantics: retry only if the operation is read-only or idempotent; "
        "if it may have side effects, first verify external state or ask the user. Do not retry blindly."
    ),
    "notStarted": (
        "The history inherited by this branch has no record of this tool call starting. The parent "
        "session may have executed it after the fork point. Decide whether to retry from the tool "
        "semantics: retry only if the operation is read-only or idempotent; if it may have side "
        "effects, first verify external state or ask the user. Do not retry blindly."
    ),
}


def fork_closers(events: list) -> list:
    """按 dsh 的 openTurnClosers(forked) 补齐切口处未收尾的事件。"""
    open_turn = None
    open_step = None
    pending: dict[str, dict] = {}
    for event in events:
        kind = event.get("type")
        data = event.get("data") or {}
        if kind in ("turn/start", "turn/end", "step/end"):
            pending.clear()
        if kind == "turn/start":
            open_turn = data.get("turn")
            open_step = None
        elif kind == "turn/end":
            open_turn = None
            open_step = None
        elif kind == "step/start":
            open_step = data.get("step")
        elif kind == "step/end":
            open_step = None
        elif kind == "assistant/message":
            message = data.get("message") or {}
            for block in message.get("content") or []:
                if isinstance(block, dict) and block.get("type") == "tool-call":
                    pending[str(block.get("id"))] = {"turn": data.get("turn"), "step": data.get("step")}
        elif kind == "tool/call":
            entry = pending.get(str(data.get("callId")))
            if entry is not None:
                entry["callSeq"] = event.get("seq")
        elif kind == "tool/result":
            message = data.get("message") or {}
            source = message.get("source") or {}
            call_id = str(source.get("callId"))
            entry = pending.get(call_id)
            if (
                event.get("surfaceOp") == "append"
                and entry is not None
                and entry.get("turn") == data.get("turn")
                and entry.get("step") == data.get("step")
            ):
                pending.pop(call_id, None)

    if open_turn is None or not events:
        return []
    last = events[-1]
    seq = int(last["seq"]) + 1
    stamp = last.get("time")
    closers = []
    for call_id, entry in pending.items():
        started = "callSeq" in entry
        closers.append(
            {
                "type": "tool/result",
                "seq": seq,
                "time": stamp,
                "data": {
                    "turn": entry.get("turn"),
                    "step": entry.get("step"),
                    "message": {
                        "id": "forked-tool-result-%s-%d" % (call_id, seq),
                        "role": "tool",
                        "toolCallId": call_id,
                        "isError": True,
                        "source": {"kind": "tool", "callId": call_id},
                        "content": [
                            {
                                "type": "text",
                                "text": _FORKED_TEXT["started" if started else "notStarted"],
                            }
                        ],
                    },
                    "error": {
                        "name": "ToolOutcomeUnknownError" if started else "ToolNotStartedError",
                        "code": "TOOL_OUTCOME_UNKNOWN" if started else "TOOL_NOT_STARTED",
                    },
                },
                "surfaceOp": "append",
                **({"sourceEventSeqs": [entry["callSeq"]]} if started else {}),
            }
        )
        seq += 1
    if open_step is not None:
        closers.append(
            {"type": "step/end", "seq": seq, "time": stamp, "data": {"turn": open_turn, "step": open_step}}
        )
        seq += 1
    closers.append(
        {"type": "turn/end", "seq": seq, "time": stamp, "data": {"turn": open_turn, "reason": {"kind": "forked"}}}
    )
    return closers


def build_fork_lines(header: dict, events: list, boundary: int, new_id: str, parent_id: str) -> list:
    prefix = [event for event in events if int(event.get("seq", -1)) <= boundary]
    if not prefix or int(prefix[-1].get("seq", -1)) != boundary:
        raise ForkError("fork.bad_boundary", "fork 边界不在事件日志里")
    marker = {
        "type": "session/end-seed",
        "seq": boundary + 1,
        "time": prefix[-1].get("time"),
        "data": {"inherited": True},
    }
    seed = prefix + [marker]
    new_header = {
        "type": "session",
        "version": 4,
        "id": new_id,
        "createdAt": int(time.time() * 1000),
        **({"cwd": header["cwd"]} if isinstance(header.get("cwd"), str) else {}),
        "parentSession": parent_id,
        "isSeeded": True,
        "delegationDepth": 0,
    }
    return [new_header] + seed + fork_closers(seed)


def fork_session(
    parent_session_id: str,
    new_session_id: str | None = None,
    at_turn: int | None = None,
    cwd: str | None = None,
) -> dict:
    parent_id = parent_session_id.strip()
    if not parent_id:
        raise ForkError("fork.invalid_id", "父会话 id 不能为空")
    new_id = new_session_id or "session-%s" % uuid.uuid4()
    path = find_log(parent_id, cwd)
    header, events = read_log(path)
    boundary = resolve_boundary(events, at_turn)
    lines = build_fork_lines(header, events, boundary, new_id, parent_id)
    header_line = json.dumps(lines[0], ensure_ascii=False, separators=(",", ":")) + "\n"
    rest = "".join(
        json.dumps(line, ensure_ascii=False, separators=(",", ":")) + "\n" for line in lines[1:]
    )
    project_dir = os.path.dirname(os.path.dirname(path))
    target_dir = os.path.join(project_dir, encode_segment(new_id))
    os.makedirs(target_dir, exist_ok=True)
    if path.endswith(".zstd"):
        if zstd is None:
            raise ForkError("fork.zstd_unavailable", "当前 Python 不支持 zstd，无法写入会话日志")
        # dsh 按多帧读取：第一帧必须正好是 header 一行，其余事件可分批成帧。
        data = zstd.compress(header_line.encode("utf-8")) + zstd.compress(rest.encode("utf-8"))
        target = os.path.join(target_dir, "session.v4.jsonl.zstd")
    else:
        data = (header_line + rest).encode("utf-8")
        target = os.path.join(target_dir, "session.v4.jsonl")
    with open(target, "wb") as handle:
        handle.write(data)
    return {
        "session_id": new_id,
        "parent_session_id": parent_id,
        "cwd": header.get("cwd"),
        "boundary": boundary,
        "inherited": boundary + 1,
        "path": target,
    }
