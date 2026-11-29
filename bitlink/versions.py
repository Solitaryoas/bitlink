"""plan 契约、planner 提示词与执行模板的版本号。

`db.py` 的 `schema_version` 是数据库迁移用的，和这三个不是一回事：那一个回答
「库结构是哪一版」，这三个回答「这张卡、这次执行是哪一版契约/提示词产出的」。

版本只增不改：提示词或模板有实质改动就换一个新值，否则事后无法回答
「变好是因为换了提示词，还是换了模型」。

planner 提示词 2026-11-29.2：开始注入历史打回经验（慢环）。.1 → .2 的差异
只有这一段，所以通过率若在这一版之后变化，可以归到「有过往经验可用」。
"""

PLAN_SCHEMA_VERSION = 1
PLANNER_PROMPT_VERSION = "planner-2026-11-29.2"
TEMPLATE_VERSION = "template-2026-11-29.1"

UNKNOWN_VERSION = ""


def as_dict():
    """给 CLI / 看板 / 事件用的快照。"""
    return {
        "plan_schema_version": PLAN_SCHEMA_VERSION,
        "planner_prompt_version": PLANNER_PROMPT_VERSION,
        "template_version": TEMPLATE_VERSION,
    }
