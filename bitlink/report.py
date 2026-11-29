"""执行报告契约：字段别名、类型规范化和合法性判定。

daemon 用它校验磁盘报告，执行器用它判断 `-o` 产物是不是一份合规报告，
两边共用，避免「能解析」被当成「是报告」。

evidence 从 v3 起是对象数组：command / exit_code / output_digest。
字符串证据仍然接受（包装成只有摘要的对象），免得旧报告直接失效，
但只有对象证据才可能被判为「可复核」。
"""

import json
import os

from bitlink.jsonout import find_json_object

REPORT_FIELDS = ("status", "summary", "evidence", "files_changed", "blockers")
STATUSES = ("completed", "failed", "blocked")
REPORT_ALIASES = {"changes": "files_changed", "verification": "evidence"}
EVIDENCE_ALIASES = {
    "cmd": "command",
    "exit": "exit_code",
    "output": "output_digest",
    "digest": "output_digest",
}


def _as_text_item(item):
    if isinstance(item, str):
        return item
    return json.dumps(item, ensure_ascii=False)


def _normalize_evidence_item(item):
    """单条证据规范化；既没命令也没摘要时返回 None（视为空证据丢弃）。"""
    if isinstance(item, str):
        text = item.strip()
        if not text:
            return None
        return {"command": "", "exit_code": None, "output_digest": text}
    if not isinstance(item, dict):
        return None

    data = dict(item)
    for alias, target in EVIDENCE_ALIASES.items():
        if target not in data and alias in data:
            data[target] = data[alias]

    command = data.get("command")
    command = command.strip() if isinstance(command, str) else ""

    digest = data.get("output_digest")
    if digest is None:
        digest = ""
    digest = digest if isinstance(digest, str) else json.dumps(digest, ensure_ascii=False)
    digest = digest.strip()

    exit_code = data.get("exit_code")
    if isinstance(exit_code, bool):
        exit_code = None
    elif isinstance(exit_code, str) and exit_code.strip().lstrip("-").isdigit():
        exit_code = int(exit_code.strip())
    elif not isinstance(exit_code, int):
        exit_code = None

    if not command and not digest:
        return None
    return {"command": command, "exit_code": exit_code, "output_digest": digest}


def normalize_report(payload):
    """把模型输出规范成契约要求的五个字段；不可修复时返回 None。"""
    if not isinstance(payload, dict):
        return None
    payload = dict(payload)
    for alias, target in REPORT_ALIASES.items():
        if target not in payload and alias in payload:
            payload[target] = payload[alias]
        payload.pop(alias, None)
    payload.setdefault("files_changed", [])
    payload.setdefault("blockers", [])
    if payload.get("status") not in STATUSES:
        return None
    if not isinstance(payload.get("summary"), str):
        return None
    for key in ("files_changed", "blockers"):
        value = payload.get(key)
        if not isinstance(value, list):
            return None
        payload[key] = [_as_text_item(item) for item in value if str(item).strip()]
    evidence = payload.get("evidence")
    if not isinstance(evidence, list):
        return None
    normalized = []
    for item in evidence:
        entry = _normalize_evidence_item(item)
        if entry is not None:
            normalized.append(entry)
    payload["evidence"] = normalized
    return payload


def _write_report_atomic(path, payload):
    """同目录临时文件 + os.replace：写一半被杀不会留下半截报告。

    临时名带 pid：同一个报告被两个进程同时规范化时，不会互相覆盖对方的半成品。
    """
    tmp_path = f"{path}.{os.getpid()}.tmp"
    try:
        with open(tmp_path, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
        os.replace(tmp_path, path)
    except OSError:
        try:
            os.remove(tmp_path)
        except OSError:
            pass


def load_report(path, persist=True):
    """校验 report.json；返回 (report, error)。error 为 None 表示合法。

    最终消息可能是「说明文字 + JSON」或带 markdown 围栏，也可能先回显任务卡，
    因此扫描所有 JSON 对象，取第一个真正符合报告契约的。`persist=True` 时把
    规范化结果原子写回同一路径（daemon 用）；只读场景（如 `bitlink show`）
    传 False，避免查看历史报告就改写磁盘证据。
    """
    if not os.path.isfile(path):
        return None, "report_missing"
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            text = handle.read()
    except OSError:
        return None, "report_invalid"
    payload = find_json_object(text, lambda item: normalize_report(item) is not None)
    payload = normalize_report(payload) if payload is not None else None
    if payload is None:
        return None, "report_invalid"
    if persist:
        _write_report_atomic(path, payload)
    return payload, None


def has_evidence(payload):
    return bool(payload.get("evidence"))


def has_verifiable_evidence(payload):
    """至少一条带命令与退出码，review 才能复核而不是只复述摘要。"""
    return any(
        isinstance(item, dict) and item.get("command") and item.get("exit_code") is not None
        for item in payload.get("evidence") or []
    )
