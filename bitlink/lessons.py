"""把「打回」变成下次拆卡的输入：慢环的第一步。

P0 补齐了归因（`review_category`），但归因只是躺在库里。这里把它聚合成人能读、
planner 能用的几条经验，注入规划提示词——否则同一类卡会被反复造错。

只做「读历史、写提示词」这两件确定性的事：不训练、不自改提示词、不猜因果。
数量上限由 `plan.lessons` 控制，默认 5 条，设 0 关闭。
"""

CATEGORY_LABELS = {
    "parse": "卡本身有问题（字段缺失或无法解析）",
    "execute": "执行偏离（改了不该改的、或没改该改的）",
    "criteria": "验收标准有问题（不可验证、或与实现不符）",
    "unknown": "未归因",
}

DEFAULT_LIMIT = 5
# 每条经验带几条样例原因：太多会把提示词撑满，太少又看不出共性问题
SAMPLES_PER_CATEGORY = 2
MAX_SAMPLE_CHARS = 160


def _attempt_columns(conn):
    return {row[1] for row in conn.execute("PRAGMA table_info(attempts)").fetchall()}


def collect_lessons(conn, limit=DEFAULT_LIMIT):
    """按归因聚合被打回的尝试，返回 `[{category, label, count, samples}]`。

    只读连接可能没跑迁移（旧库），缺列时按 `unknown` 归因，而不是抛错。
    """
    try:
        limit = int(limit or 0)
    except (TypeError, ValueError):
        limit = 0
    if limit <= 0:
        return []

    columns = _attempt_columns(conn)
    if not columns:
        return []
    category_expr = "a.review_category" if "review_category" in columns else "NULL"
    rows = conn.execute(
        "SELECT COALESCE({0}, 'unknown') AS category, COUNT(*) AS count"
        " FROM attempts a WHERE a.review_verdict = 'reject'"
        " GROUP BY category ORDER BY count DESC, category".format(category_expr)
    ).fetchall()
    if not rows:
        return []

    lessons = []
    for row in rows[:limit]:
        category = row["category"]
        samples = []
        for attempt in conn.execute(
            "SELECT a.review_reason AS reason, t.title AS title"
            " FROM attempts a LEFT JOIN tasks t ON t.id = a.task_id"
            " WHERE a.review_verdict = 'reject' AND COALESCE({0}, 'unknown') = ?"
            " ORDER BY a.started_at DESC LIMIT ?".format(category_expr),
            (category, SAMPLES_PER_CATEGORY),
        ).fetchall():
            text = " ".join(
                part.strip() for part in (attempt["title"], attempt["reason"]) if part and part.strip()
            )
            if not text:
                continue
            text = text.replace("\n", " ")
            if len(text) > MAX_SAMPLE_CHARS:
                text = text[:MAX_SAMPLE_CHARS] + "…"
            samples.append(text)
        lessons.append(
            {
                "category": category,
                "label": CATEGORY_LABELS.get(category, CATEGORY_LABELS["unknown"]),
                "count": row["count"],
                "samples": samples,
            }
        )
    return lessons


def render_lessons(lessons):
    """给提示词用的几行文本；没有经验时返回空串（不占提示词预算）。"""
    if not lessons:
        return ""
    lines = ["## 历史打回经验（同类卡曾在这里失败，拆卡时避开）"]
    for lesson in lessons:
        lines.append(f"- {lesson['label']}：{lesson['count']} 次")
        for sample in lesson["samples"]:
            lines.append(f"  - 上次：{sample}")
    return "\n".join(lines)
