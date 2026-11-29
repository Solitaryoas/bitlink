"""review：独立、只读、不同于执行会话的 codex 进程，按验收标准判定。"""

import json
import os
import re
from dataclasses import dataclass, field

from bitlink import report as report_module
from bitlink.jsonout import find_json_object
from bitlink.procs import first_session_id, run_process

SCHEMA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schemas")
REVIEW_SCHEMA_PATH = os.path.join(SCHEMA_DIR, "review.schema.json")

VALID_VERDICTS = ("pass", "reject")
# 打回时的失败归因；三类对应三种完全不同的修法，统计时直接按它分组
VALID_CATEGORIES = ("parse", "execute", "criteria")
CATEGORY_UNKNOWN = "unknown"
# 0-100 粗分，缺省即「没给分」，用 -1 而不是 0，避免和真判 0 分混淆
SCORE_UNKNOWN = -1
DIFF_INLINE_LIMIT = 60000
REPORT_INLINE_LIMIT = 8000


@dataclass
class ReviewResult:
    verdict: str
    reason: str
    findings: list = field(default_factory=list)
    category: str = ""
    score: int = SCORE_UNKNOWN
    session_id: object = None
    jsonl_path: str = ""
    report_path: str = ""
    exit_code: object = None
    timed_out: bool = False


def _read_text(path, limit, fallback):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            text = handle.read()
    except OSError:
        return fallback
    if len(text) > limit:
        return text[:limit] + "\n... (内容过长已截断)"
    return text


def build_review_prompt(task, worktree_path, diff_path, report_path):
    """把补丁和报告内联进提示：沙箱读不到工作区外的路径。"""
    diff_text = _read_text(diff_path, DIFF_INLINE_LIMIT, "(diff 不可读)")
    report_text = _read_text(report_path, REPORT_INLINE_LIMIT, "(报告不可读)")
    payload, error = report_module.load_report(report_path, persist=False)
    verifiable = error is None and report_module.has_verifiable_evidence(payload)
    lines = [
        "你是独立 review 进程。请在只读沙箱里对照验收标准判断这次改动是否通过。",
        f"工作区：{worktree_path}",
        "沙箱约束：工作区之外的路径和 .git 不可读，不要执行 git 命令；下面的补丁与报告已内联，不需要再去读文件。",
        f"任务标题：{task.get('title')}",
        f"任务描述：{task.get('description')}",
        "验收标准原文：",
        str(task.get("acceptance") or ""),
        "改动补丁（diff.patch）：",
        diff_text,
        "执行报告（report.json）：",
        report_text,
        "逐条核对验收标准，必须基于补丁和报告里的磁盘事实判断；找不到证据就 reject。",
        "如果补丁显示「不可读」或含「内容过长已截断」，说明你看不到完整改动，必须 reject 并在 reason 里说明原因。",
        "报告里的 evidence 每条是对象：command（执行的命令）、exit_code（退出码）、output_digest（输出摘要）。",
        "命令为空或退出码缺失的证据不可复核，不能仅凭它判 pass。",
        "本次报告的可复核证据：" + ("有（至少一条含命令与退出码）" if verifiable else "无"),
        "可复核证据为「无」时必须 reject，不留例外：补丁能看出来做了改动，"
        "也不等于验收标准被证明达成。"
        "此时 category 选 execute（实现没给出可复核证据）或 criteria（验收标准无法用命令表达）。",
        "判定 reject 时必须给出 category，三选一：",
        "parse —— 任务卡本身有问题（验收标准不可测、缺项，或与仓库现状矛盾），照卡做也做不对；",
        "execute —— 任务卡没问题，但实现偏离、遗漏或应有的检查没通过；",
        "criteria —— 验收标准本身写错或不可能满足，做对了也判不过。",
        '评分 score 是你对「这次改动达成验收标准的程度」的粗判，0-100 整数，100 表示全部验收标准都有可复核证据、无保留意见；60 以下表示不该通过。它只用于趋势观察，判定仍以 verdict 为准。',
        '最后一条消息只输出一个 JSON 对象：{"verdict":"pass|reject","score":0,"category":"parse|execute|criteria","reason":"...","findings":[{"severity":"P1","message":"..."}]}。',
        'pass 时 category 可以省略。',
        '注意：reason 是 JSON 字符串，里面不能直接写双引号；要引用代码或字段时用单引号或反引号，'
        '确实需要双引号就写成 \\"。',
        "不要 markdown 围栏，不要额外解释。",
    ]
    return "\n".join(lines)


VERDICT_PATTERN = re.compile(r'"verdict"\s*:\s*"?(pass|reject)"?', re.I)
REASON_PATTERN = re.compile(r'"reason"\s*:\s*"(.*?)"\s*(?:,\s*"findings"|}\s*$)', re.S)


def _lenient_review(text):
    """JSON 被模型写坏时，用正则捞 verdict 与 reason，避免白白浪费一次尝试。"""
    verdict_match = VERDICT_PATTERN.search(text)
    if verdict_match is None:
        return None
    verdict = verdict_match.group(1).lower()
    reason_match = REASON_PATTERN.search(text)
    reason = reason_match.group(1) if reason_match else ""
    return verdict, reason


def _normalize_category(value, verdict):
    """归因只在 reject 时有意义；缺失或拼错归为 unknown，方便统计时单独看待。"""
    if verdict != "reject":
        return ""
    text = str(value or "").strip().lower()
    return text if text in VALID_CATEGORIES else CATEGORY_UNKNOWN


def _normalize_score(value):
    """评分只在能解析成 0-100 整数时有效，其余一律 unknown（-1），不猜。"""
    if isinstance(value, bool):
        return SCORE_UNKNOWN
    if isinstance(value, (int, float)):
        score = int(value)
    else:
        text = str(value or "").strip()
        if not text.isdigit():
            return SCORE_UNKNOWN
        score = int(text)
    if score < 0 or score > 100:
        return SCORE_UNKNOWN
    return score


def _parse_review(review_path, outcome):
    """返回 (verdict, category, score, reason, findings)。"""
    if outcome.timed_out:
        return "reject", CATEGORY_UNKNOWN, SCORE_UNKNOWN, "review_timeout", []
    if not os.path.isfile(review_path):
        return "reject", CATEGORY_UNKNOWN, SCORE_UNKNOWN, "review_output_missing", []
    try:
        with open(review_path, "r", encoding="utf-8", errors="replace") as handle:
            text = handle.read()
    except OSError as exc:
        return "reject", CATEGORY_UNKNOWN, SCORE_UNKNOWN, f"review_output_invalid: {exc}", []

    def is_review(item):
        return str(item.get("verdict") or "").strip().lower() in VALID_VERDICTS

    payload = find_json_object(text, is_review)
    if payload is not None:
        verdict = str(payload.get("verdict")).strip().lower()
        findings = payload.get("findings")
        if not isinstance(findings, list):
            findings = []
        category = _normalize_category(payload.get("category"), verdict)
        score = _normalize_score(payload.get("score"))
        return verdict, category, score, str(payload.get("reason") or ""), findings

    lenient = _lenient_review(text)
    if lenient is not None:
        verdict, reason = lenient
        note = "review_output_repaired: " + reason if reason else "review_output_repaired"
        return verdict, _normalize_category("", verdict), SCORE_UNKNOWN, note[:1000], []
    return "reject", CATEGORY_UNKNOWN, SCORE_UNKNOWN, "review_output_invalid: 找不到含 verdict 的 JSON 对象", []


class CodexReviewer:
    """review 适配器；与执行器共用 procs.run_process，但沙箱只读。"""

    name = "codex-review"

    def __init__(
        self,
        executable="codex",
        project_root=None,
        schema_path=REVIEW_SCHEMA_PATH,
        model=None,
        env=None,
        registry=None,
        data_dir=None,
        sandbox_mode="service",
    ):
        self.executable = [executable] if isinstance(executable, str) else list(executable)
        self.project_root = project_root
        self.schema_path = schema_path
        self.model = model
        self.env = dict(os.environ) if env is None else {**os.environ, **env}
        self.registry = registry
        self.data_dir = data_dir
        self.sandbox_mode = sandbox_mode or "service"

    def build_command(self, worktree_path, review_json_path, prompt):
        command = [
            *self.executable,
            "exec",
            "-C",
            worktree_path,
            "-s",
            "read-only",
            "--json",
            "-o",
            review_json_path,
            "--output-schema",
            self.schema_path,
        ]
        if os.name == "nt" and self.sandbox_mode == "bypass":
            command.append("--dangerously-bypass-approvals-and-sandbox")
        if self.model:
            command.extend(["-m", self.model])
        command.append(prompt)
        return command

    def review(self, task, worktree_path, attempt_dir, diff_path, report_path, timeout_seconds):
        attempt_dir = os.path.abspath(attempt_dir)
        os.makedirs(attempt_dir, exist_ok=True)
        review_json_path = os.path.join(attempt_dir, "review.json")
        # 执行 agent 在 bypass 模式下有能力预写这个文件；开跑前清掉，避免伪造 pass
        if os.path.isfile(review_json_path):
            try:
                os.remove(review_json_path)
            except OSError:
                pass
        review_jsonl_path = os.path.join(attempt_dir, "review.jsonl")
        stderr_path = os.path.join(attempt_dir, "review_stderr.log")

        prompt = build_review_prompt(task, worktree_path, diff_path, report_path)
        command = self.build_command(worktree_path, review_json_path, prompt)
        outcome = run_process(
            command,
            review_jsonl_path,
            stderr_path,
            timeout_seconds,
            env=self.env,
            cwd=worktree_path,
            registry=self.registry,
            registry_key=task.get("id"),
            marker_dir=self.data_dir,
            marker_task_id=task.get("id") if self.data_dir else None,
        )
        verdict, category, score, reason, findings = _parse_review(review_json_path, outcome)
        return ReviewResult(
            verdict=verdict,
            reason=reason,
            findings=findings,
            category=category,
            score=score,
            session_id=first_session_id(review_jsonl_path),
            jsonl_path=review_jsonl_path,
            report_path=review_json_path,
            exit_code=outcome.exit_code,
            timed_out=outcome.timed_out,
        )
