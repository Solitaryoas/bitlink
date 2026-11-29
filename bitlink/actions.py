"""人工干预动作：cancel / retry / approve / reject。

CLI 与看板走同一份实现，避免两处各写一套状态机——「界面能点、命令行不能点」
是最容易漏的那种不一致。
"""

from bitlink import db

ACTOR = "human"

CANCELLABLE = [
    db.STATUS_READY,
    db.STATUS_RUNNING,
    db.STATUS_REVIEW,
    db.STATUS_FAILED,
    db.STATUS_BLOCKED,
]
RETRYABLE = [db.STATUS_FAILED, db.STATUS_BLOCKED, db.STATUS_REVIEW]
REJECTABLE = [
    db.STATUS_READY,
    db.STATUS_BLOCKED,
    db.STATUS_FAILED,
    db.STATUS_REVIEW,
]

#: 每个动作允许的起始状态、目标状态，以及需要哪些附加参数。
ACTIONS = {
    "cancel": {"expect": CANCELLABLE, "to": db.STATUS_CANCELLED, "payload": ()},
    "retry": {"expect": RETRYABLE, "to": db.STATUS_READY, "payload": ()},
    "approve": {"expect": [db.STATUS_REVIEW], "to": db.STATUS_DONE, "payload": ("note",)},
    "reject": {"expect": REJECTABLE, "to": db.STATUS_READY, "payload": ("reason",)},
}


class ActionError(Exception):
    """动作不成立。`code` 供调用方映射成 HTTP 状态码或退出码。"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _payload_for(action, reason, note):
    extra = ACTIONS[action]["payload"]
    if "reason" in extra:
        return {"reason": (reason or "").strip()}
    if "note" in extra:
        text = (note or "").strip()
        return {"note": text} if text else None
    return None


def apply_action(repo, task_id, action, reason="", note=""):
    """执行一个人工干预动作；返回 {task_id, action, from, to}。

    前置状态不匹配时不猜意图：直接报「当前状态不允许」，让界面去刷新，
    而不是悄悄把卡推到别的状态。
    """
    if action not in ACTIONS:
        raise ActionError("action.unknown", f"未知动作：{action}（可选 {sorted(ACTIONS)}）")
    task = repo.get_task(task_id)
    if task is None:
        raise ActionError("tasks.not_found", f"任务不存在：{task_id}")

    spec = ACTIONS[action]
    changed = repo.transition(
        task_id, spec["expect"], spec["to"], block_reason=None
    )
    if not changed:
        raise ActionError(
            "state.not_allowed", f"任务当前状态为 {task['status']}，不允许 {action}"
        )
    repo.record_event(task_id, ACTOR, action, _payload_for(action, reason, note))
    return {"task_id": task_id, "action": action, "from": task["status"], "to": spec["to"]}
