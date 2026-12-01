import { useEffect, useMemo, useState, type CSSProperties } from "react";

import type { Attempt, ProjectEntry, ReportEvidence, Task, TaskEvent, TaskLiveSnapshot } from "../lib/api";
import { useTaskDetail, useTaskDiff, useTaskEvents, useTaskLive, useTaskReport } from "../lib/api";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { CopyButton } from "./ui/copy-button";
import { STATUS_META, verdictTone } from "./TaskCard";
import { formatBlockReason, formatDuration, formatPhase, formatTime, parseBlockedBy } from "../lib/utils";
import {
  loadReviewComments,
  newReviewComment,
  reviewCommentsKey,
  saveReviewComments,
  summarizeReviewComments,
  type ReviewComment,
} from "../lib/reviewComments";
import { ActionBar } from "./ActionBar";
import { ActivityFeed, PipelineFlow, stageHeadline } from "./Pipeline";

function scoreText(score?: number | null) {
  if (score === null || score === undefined) return "unknown";
  if (score < 0) return "unknown";
  return String(score);
}

/**
 * 事件类型 → 中文标签。
 *
 * 未知 type 原样显示（见 eventLabel），所以这张表只需覆盖已知的谱系；
 * 后端新增一类事件时，界面会退化成显示原始 type，不会崩也不会空白。
 */
export const EVENT_LABELS: Record<string, string> = {
  // 实际会出现在库里的 daemon 事件（与 bitlink/daemon.py、bitlink/db.py 的 type 字面量对齐）
  claimed: "派发认领",
  done: "完成",
  failed: "失败",
  blocked: "卡住",
  rejected: "打回",
  interrupted: "中断",
  done_transition_missed: "完成（状态未变）",
  failed_transition_missed: "失败（状态未变）",
  reject_transition_missed: "打回（状态未变）",
  // 人工动作（bitlink/actions.py 用 action 名直接当 type）
  cancel: "人工取消",
  retry: "人工重试",
  approve: "人工通过",
  reject: "人工打回",
  // 历史/兼容：早期或语义化的别名，保留以便旧库仍显示中文
  task_created: "建卡",
  task_dispatched: "派发",
  task_started: "开始执行",
  attempt_started: "尝试开始",
  attempt_finished: "尝试结束",
  attempt_failed: "尝试失败",
  review_started: "复审开始",
  review_passed: "复审通过",
  review_rejected: "打回",
  review_failed: "复审失败",
  task_done: "完成",
  task_failed: "失败",
  task_blocked: "卡住",
  "human approve": "人工通过",
  "human reject": "人工打回",
  "human retry": "人工重试",
  "human cancel": "人工取消",
  human_cancel: "人工取消",
};

function eventLabel(type: string): string {
  return EVENT_LABELS[type] ?? type;
}

function actorTone(actor: string): "accent" | "green" | "neutral" {
  if (actor === "daemon") return "accent";
  if (actor === "human") return "green";
  return "neutral";
}

/** 从事件 payload 里挑重点：标题/原因/判定等，拼成一句话摘要。 */
function payloadSummary(payload: unknown): string {
  if (payload === null || payload === undefined) return "";
  if (typeof payload === "string") return formatBlockReason(payload);
  if (typeof payload !== "object") return String(payload);
  const record = payload as Record<string, unknown>;
  const picks: string[] = [];
  if (record.attempt_no !== undefined && record.attempt_no !== null) {
    picks.push(`第 ${record.attempt_no} 次`);
  }
  if (typeof record.commit === "string" && record.commit) {
    picks.push(`提交 ${record.commit.slice(0, 8)}`);
  }
  const keys = ["title", "reason", "verdict", "summary", "status", "phase", "category", "message"];
  for (const key of keys) {
    const value = record[key];
    if (value === null || value === undefined || value === "") continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      const text = String(value);
      picks.push(key === "reason" ? formatBlockReason(text) : text);
    }
  }
  if (picks.length > 0) return picks.join(" · ");
  try {
    return JSON.stringify(payload);
  } catch {
    return "";
  }
}

function AttemptRow({ attempt }: { attempt: Attempt }) {
  const staticGate = attempt.review_mode === "static";
  return (
    <li className="rounded-[10px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Badge tone="neutral">#{attempt.attempt_no}</Badge>
          <Badge tone={attempt.phase === "passed" ? "green" : attempt.phase === "rejected" ? "red" : "accent"}>
            {formatPhase(attempt.phase)}
          </Badge>
          {attempt.review_verdict && (
            <Badge tone={verdictTone(attempt.review_verdict)}>{attempt.review_verdict}</Badge>
          )}
          {staticGate && <Badge tone="violet">静态闸门</Badge>}
        </div>
        <span className="text-[12px] text-[color:var(--color-faint)]">
          {formatDuration(attempt.started_at, attempt.ended_at)}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px]">
        <Badge tone="neutral">分 {scoreText(attempt.review_score)}</Badge>
        <Badge tone={attempt.review_category ? "amber" : "neutral"}>
          归因 {attempt.review_category || "—"}
        </Badge>
        <Badge tone={attempt.exec_sandbox === "bypass" ? "red" : "neutral"}>
          执行沙箱 {attempt.exec_sandbox || "—"}
        </Badge>
        <Badge tone={attempt.review_sandbox === "bypass" ? "red" : "neutral"}>
          复审沙箱 {attempt.review_sandbox || (staticGate ? "未启动" : "—")}
        </Badge>
        {attempt.exit_code !== null && attempt.exit_code !== undefined && (
          <Badge tone={attempt.exit_code === 0 ? "neutral" : "red"}>
            exit {attempt.exit_code}
          </Badge>
        )}
      </div>

      {attempt.report_summary && (
        <p className="mt-2 text-[12px] leading-5 text-[color:var(--color-muted)]">
          {attempt.report_summary}
        </p>
      )}
      {attempt.review_reason && (
        <p className="mt-1.5 border-l-2 border-[color:var(--color-edge)] pl-2 text-[12px] leading-5 text-[color:var(--color-muted)]">
          {attempt.review_reason}
        </p>
      )}
      <div className="mt-2 text-[12px] text-[color:var(--color-faint)]">
        {formatTime(attempt.started_at)} → {formatTime(attempt.ended_at)}
      </div>
    </li>
  );
}

function EventRow({ event }: { event: TaskEvent }) {
  const summary = payloadSummary(event.payload);
  return (
    <li className="flex gap-2 border-b border-[color:var(--color-edge)]/60 py-2 last:border-b-0">
      <span className="shrink-0 pt-0.5 text-[12px] tabular-nums text-[color:var(--color-faint)]">
        {formatTime(event.at)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={actorTone(event.actor)}>{event.actor}</Badge>
          <span className="text-[12px] font-medium text-[color:var(--color-ink)]">
            {eventLabel(event.type)}
          </span>
        </div>
        {summary && (
          <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-5 text-[color:var(--color-muted)]">
            {summary}
          </p>
        )}      </div>
    </li>
  );
}

/** 执行中的卡 1.5 秒拉一次，其它状态 6 秒：静止的卡不值得频繁读盘。 */
const LIVE_ACTIVE_MS = 1500;
const LIVE_IDLE_MS = 6000;

function liveInterval(snapshot: TaskLiveSnapshot): number {
  const status = snapshot.task.status;
  return status === "running" || status === "review" ? LIVE_ACTIVE_MS : LIVE_IDLE_MS;
}

/** 右上角的实时标记：绿点呼吸表示正在轮询，接口不可用时说明「实时更新不可用」。 */
function LiveIndicator({ state }: { state: "idle" | "live" | "offline" }) {
  if (state === "offline") {
    return (
      <span className="text-[12px] text-amber-700 dark:text-amber-300" data-testid="detail-live" data-state="offline">
        实时更新不可用
      </span>
    );
  }
  if (state !== "live") return null;
  return (
    <span
      className="inline-flex items-center gap-1.5 text-[12px] text-[color:var(--color-muted)]"
      data-testid="detail-live"
      data-state="live"
    >
      <span className="size-1.5 rounded-full bg-[color:var(--color-accent)] bl-pulse" />
      实时更新
    </span>
  );
}

type DetailTab = "events" | "attempts" | "review";

/** 验收标准可能是文本列表，也可能是 planner 写的 JSON items；两种都摊平成条目。 */
function acceptanceItems(raw?: string | null): string[] {
  if (!raw) return [];
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>).items
        : null;
    if (Array.isArray(list)) {
      return list
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object") {
            const record = item as Record<string, unknown>;
            return String(record.text ?? record.criterion ?? record.description ?? JSON.stringify(item));
          }
          return String(item);
        })
        .map((item) => item.trim())
        .filter(Boolean);
    }
  } catch {
    // 不是 JSON：按普通文本拆行
  }
  // 验收标准常被写成一行内的 "1) ... 2) ... 3) ..."，先按编号拆开。
  const numbered = text
    .split(/(?=\d+[.)]\s)/)
    .map((part) => part.replace(/^\s*\d+[.)]\s*/, "").trim())
    .filter(Boolean);
  if (numbered.length > 1) return numbered;
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s*/, "").trim())
    .filter(Boolean);
}

const MAX_DIFF_LINES = 2000;

const DIFF_LINE_CLASS = {
  added: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  removed: "bg-rose-500/10 text-rose-800 dark:text-rose-200",
  hunk: "bg-sky-500/5 text-sky-700 dark:text-sky-300",
  file: "font-semibold text-[color:var(--color-ink)]",
  meta: "text-[color:var(--color-muted)]",
};

interface DiffLine {
  text: string;
  index: number;
  kind: "file" | "hunk" | "add" | "del" | "context";
  lineNo: number | null;
  label: string | null;
  file: string | null;
}

/** 解析 unified diff，给每行算出文件名与行号，评论才能定位到真实代码行。 */
function parseDiff(text: string): DiffLine[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let file = "";
  let inHunk = false;
  let oldNo = 0;
  let newNo = 0;
  return lines.map((line, index) => {
    if (line.startsWith("diff --git ")) {
      const match = line.match(/ b\/(.+)$/);
      file = match?.[1] ?? file;
      inHunk = false;
      return { text: line, index, kind: "file", lineNo: null, label: null, file: file || null };
    }
    if (line.startsWith("+++ ") || line.startsWith("--- ")) {
      const path = line.slice(4).trim().replace(/^[ab]\//, "");
      if (path && path !== "/dev/null") file = path;
      inHunk = false;
      return { text: line, index, kind: "file", lineNo: null, label: null, file: file || null };
    }
    if (line.startsWith("@@")) {
      const match = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      oldNo = match ? Number(match[1]) : 0;
      newNo = match ? Number(match[2]) : 0;
      inHunk = true;
      return { text: line, index, kind: "hunk", lineNo: null, label: null, file: file || null };
    }
    if (!inHunk) {
      return { text: line, index, kind: "context", lineNo: null, label: null, file: file || null };
    }
    if (line.startsWith("+")) {
      const lineNo = newNo;
      newNo += 1;
      return {
        text: line,
        index,
        kind: "add",
        lineNo,
        label: file ? `${file}:${lineNo}` : null,
        file: file || null,
      };
    }
    if (line.startsWith("-")) {
      const lineNo = oldNo;
      oldNo += 1;
      return {
        text: line,
        index,
        kind: "del",
        lineNo,
        label: file ? `${file}:${lineNo}` : null,
        file: file || null,
      };
    }
    if (line.startsWith("\\ No newline")) {
      return { text: line, index, kind: "context", lineNo: null, label: null, file: file || null };
    }
    const lineNo = newNo;
    newNo += 1;
    oldNo += 1;
    return {
      text: line,
      index,
      kind: "context",
      lineNo,
      label: file ? `${file}:${lineNo}` : null,
      file: file || null,
    };
  });
}

function diffFiles(lines: DiffLine[]) {
  const files = new Map<string, { path: string; additions: number; deletions: number; firstIndex: number }>();
  for (const line of lines) {
    if (!line.file) continue;
    const entry = files.get(line.file) ?? {
      path: line.file,
      additions: 0,
      deletions: 0,
      firstIndex: line.index,
    };
    if (line.kind === "add") entry.additions += 1;
    if (line.kind === "del") entry.deletions += 1;
    files.set(line.file, entry);
  }
  return Array.from(files.values()).sort((left, right) => left.firstIndex - right.firstIndex);
}

function DiffView({
  lines,
  comments,
  onAddComment,
  onRemoveComment,
}: {
  lines: DiffLine[];
  comments: ReviewComment[];
  onAddComment: (line: number, label: string, text: string) => void;
  onRemoveComment: (id: string) => void;
}) {
  const shown = lines.slice(0, MAX_DIFF_LINES);
  const [composing, setComposing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const byLine = useMemo(() => {
    const map = new Map<number, ReviewComment[]>();
    for (const comment of comments) {
      const bucket = map.get(comment.line) ?? [];
      bucket.push(comment);
      map.set(comment.line, bucket);
    }
    return map;
  }, [comments]);

  const save = (line: DiffLine) => {
    const value = draft.trim();
    if (!value) return;
    onAddComment(line.index, line.label ?? `diff 第 ${line.index + 1} 行`, value);
    setDraft("");
    setComposing(null);
  };

  return (
    <div className="max-h-[520px] overflow-auto rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-code-bg)] font-mono text-[12px] leading-5">
      {shown.map((line) => {
        const tone =
          line.kind === "add"
            ? DIFF_LINE_CLASS.added
            : line.kind === "del"
              ? DIFF_LINE_CLASS.removed
              : line.kind === "hunk"
                ? DIFF_LINE_CLASS.hunk
                : line.kind === "file"
                  ? DIFF_LINE_CLASS.file
                  : DIFF_LINE_CLASS.meta;
        const lineComments = byLine.get(line.index) ?? [];
        return (
          <div key={line.index}>
            <div className={`group flex gap-2 px-2 ${tone}`}>
              <span className="w-9 shrink-0 select-none text-right text-[color:var(--color-faint)]">
                {line.lineNo ?? ""}
              </span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{line.text || " "}</span>
              <button
                type="button"
                onClick={() => {
                  setComposing(line.index);
                  setDraft("");
                }}
                aria-label={`在 ${line.label ?? `diff 第 ${line.index + 1} 行`} 添加评论`}
                className="shrink-0 px-1 text-[12px] text-[color:var(--color-faint)] opacity-40 transition-opacity hover:text-[color:var(--color-accent-deep)] hover:opacity-100"
              >
                ＋
              </button>
            </div>

            {lineComments.map((comment) => (
              <div
                key={comment.id}
                className="mx-2 mb-1 ml-11 rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 py-1.5 font-sans text-[12px] leading-5"
              >
                <div className="flex items-start gap-2">
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[color:var(--color-ink)]">
                    {comment.text}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveComment(comment.id)}
                    aria-label="删除评论"
                    className="shrink-0 text-[color:var(--color-faint)] hover:text-rose-600"
                  >
                    ×
                  </button>
                </div>
              </div>
            ))}

            {composing === line.index && (
              <div className="mx-2 mb-1 ml-11 rounded-[6px] border border-[color:var(--color-accent)]/40 bg-[color:var(--color-panel)] p-2 font-sans">
                <textarea
                  autoFocus
                  rows={2}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder={`对 ${line.label ?? `diff 第 ${line.index + 1} 行`} 评论`}
                  className="w-full resize-y rounded-[4px] border border-[color:var(--color-edge)] bg-[color:var(--color-surface)] px-2 py-1 text-[12px] text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)]"
                />
                <div className="mt-1 flex justify-end gap-2 text-[12px]">
                  <button
                    type="button"
                    onClick={() => {
                      setComposing(null);
                      setDraft("");
                    }}
                    className="text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => save(line)}
                    disabled={!draft.trim()}
                    className="font-medium text-[color:var(--color-accent-deep)] disabled:opacity-40"
                  >
                    保存评论
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {lines.length > MAX_DIFF_LINES && (
        <div className="border-t border-[color:var(--color-edge)] px-2 py-1 font-sans text-[12px] text-[color:var(--color-faint)]">
          只显示前 {MAX_DIFF_LINES} 行，完整内容可复制。
        </div>
      )}
    </div>
  );
}

function inferredExitCode(item: ReportEvidence): number | null {
  if (typeof item.exit_code === "number") return item.exit_code;
  const match = item.output_digest.match(/(?:退出码|exit(?:\s*code)?)\s*[A-Z]?\s*[:=]?\s*(-?\d+)/i);
  return match ? Number(match[1]) : null;
}

function evidenceForCriterion(
  criterion: string,
  evidence: ReportEvidence[],
): { evidence: ReportEvidence; verdict: "pass" | "fail" | "unknown" } | null {
  const backticked = [...criterion.matchAll(/`([^`]+)`/g)].map((match) => match[1].trim());
  // 验收标准常把命令写在代码串里，单靠整段反引号匹配不到；再抽一层常见命令片段。
  const commandLike = criterion.match(
    /\b(?:npm run|pnpm|yarn|npx|pytest|python3? -m|node -e|tsc|git|go test|cargo test|dotnet test|pwsh|powershell)\b[^`"'\n]{0,60}/gi,
  ) ?? [];
  const tokens = [...backticked, ...commandLike]
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  for (const item of evidence) {
    const haystack = `${item.command} ${item.output_digest}`.trim().toLowerCase();
    if (!haystack) continue;
    if (tokens.some((token) => haystack.includes(token))) {
      const exitCode = inferredExitCode(item);
      return {
        evidence: item,
        verdict: exitCode === 0 ? "pass" : exitCode === null ? "unknown" : "fail",
      };
    }
  }
  return null;
}

function evidenceBadge(match: ReturnType<typeof evidenceForCriterion>) {
  if (!match) return <Badge tone="neutral">待人工</Badge>;
  if (match.verdict === "pass") return <Badge tone="green">证据通过</Badge>;
  if (match.verdict === "fail") return <Badge tone="red">证据失败</Badge>;
  return <Badge tone="amber">证据待复核</Badge>;
}

function reportUnavailableText(error?: string | null) {
  if (error === "report_missing") return "本轮还没有 report.json。";
  if (error === "report_too_large") return "报告过大，已跳过读取。";
  if (error === "report_invalid") return "报告格式不合法。";
  if (error === "attempt_missing") return "还没有尝试记录。";
  return error || "没有可读的执行报告。";
}

function ReviewPanel({
  project,
  task,
  attempts,
  compact,
  onCommentsChange,
}: {
  project: ProjectEntry;
  task: Task;
  attempts: Attempt[];
  compact: boolean;
  onCommentsChange: (summary: string) => void;
}) {
  const latestAttemptNo = attempts.length > 0 ? attempts[attempts.length - 1].attempt_no : null;
  const [attemptNo, setAttemptNo] = useState<number | null>(latestAttemptNo);
  const { data, loading, error, refresh } = useTaskDiff(
    project,
    task.id,
    attemptNo,
    attempts.length > 0,
  );
  const report = useTaskReport(project, task.id, attemptNo, attempts.length > 0);
  const selected = attempts.find((item) => item.attempt_no === attemptNo) ?? null;
  const criteria = useMemo(() => acceptanceItems(task.acceptance), [task.acceptance]);
  const matches = useMemo(
    () => criteria.map((item) => evidenceForCriterion(item, report.data?.evidence ?? [])),
    [criteria, report.data?.evidence],
  );
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const commentsKey = reviewCommentsKey(project.data_dir, task.id, attemptNo);
  const [comments, setComments] = useState<ReviewComment[]>(() => loadReviewComments(commentsKey));
  const diffLines = useMemo(
    () => (data?.available ? parseDiff(data.diff) : []),
    [data?.available, data?.diff],
  );
  const files = useMemo(() => diffFiles(diffLines), [diffLines]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const showTree = !compact && files.length > 1;
  const layoutClass = showTree
    ? "grid gap-4 xl:grid-cols-[170px_minmax(0,1fr)_260px]"
    : "grid gap-4 xl:grid-cols-[minmax(0,1fr)_260px]";
  const visibleLines = useMemo(
    () => (selectedFile ? diffLines.filter((line) => line.file === selectedFile) : diffLines),
    [diffLines, selectedFile],
  );
  const visibleDiff = useMemo(
    () => visibleLines.map((line) => line.text).join("\n"),
    [visibleLines],
  );

  useEffect(() => {
    if (selectedFile && !files.some((file) => file.path === selectedFile)) {
      setSelectedFile(null);
    }
  }, [files, selectedFile]);

  useEffect(() => {
    setComments(loadReviewComments(commentsKey));
  }, [commentsKey]);

  useEffect(() => {
    onCommentsChange(summarizeReviewComments(comments));
  }, [comments, onCommentsChange]);

  useEffect(() => {
    if (latestAttemptNo === null) {
      setAttemptNo(null);
      return;
    }
    if (attemptNo === null || !attempts.some((item) => item.attempt_no === attemptNo)) {
      setAttemptNo(latestAttemptNo);
    }
  }, [attempts, attemptNo, latestAttemptNo]);

  useEffect(() => {
    setChecked(new Set());
  }, [task.id, attemptNo]);

  const toggle = (index: number) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const updateComments = (next: ReviewComment[]) => {
    setComments(next);
    saveReviewComments(commentsKey, next);
  };

  return (
    <div className={layoutClass}>
      {showTree && (
        <aside className="min-w-0 rounded-[10px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-2">
          <div className="px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-faint)]">
            文件 {files.length}
          </div>
          <button
            type="button"
            onClick={() => setSelectedFile(null)}
            className={[
              "w-full rounded-[4px] px-1.5 py-1 text-left text-[12px]",
              selectedFile === null
                ? "bg-[color:var(--color-hover)] text-[color:var(--color-ink)]"
                : "text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)]",
            ].join(" ")}
          >
            全部文件
          </button>
          <ul className="mt-1 space-y-0.5">
            {files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  onClick={() => setSelectedFile(file.path)}
                  className={[
                    "w-full rounded-[4px] px-1.5 py-1 text-left text-[12px]",
                    selectedFile === file.path
                      ? "bg-[color:var(--color-hover)] text-[color:var(--color-ink)]"
                      : "text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)]",
                  ].join(" ")}
                >
                  <span className="block truncate" title={file.path}>{file.path}</span>
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400">+{file.additions}</span>{" "}
                  <span className="text-[10px] text-rose-600 dark:text-rose-400">-{file.deletions}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
      )}

      <section className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[13px] font-medium text-[color:var(--color-ink)]">改动 diff</h3>
          {attempts.length > 0 && (
            <select
              aria-label="选择尝试"
              value={attemptNo ?? ""}
              onChange={(event) => setAttemptNo(Number(event.target.value))}
              className="h-7 rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 text-[12px] text-[color:var(--color-ink)] outline-none"
            >
              {attempts.map((item) => (
                <option key={item.attempt_no} value={item.attempt_no}>
                  第 {item.attempt_no} 次 · {formatPhase(item.phase)}
                </option>
              ))}
            </select>
          )}
          {compact && files.length > 1 && (
            <select
              aria-label="选择 diff 文件"
              value={selectedFile ?? ""}
              onChange={(event) => setSelectedFile(event.target.value || null)}
              className="h-7 max-w-[180px] rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-2 text-[12px] text-[color:var(--color-ink)] outline-none"
            >
              <option value="">全部文件（{files.length}）</option>
              {files.map((file) => (
                <option key={file.path} value={file.path}>{file.path}</option>
              ))}
            </select>
          )}
          <div className="ml-auto flex items-center gap-2">
            {comments.length > 0 && (
              <span className="text-[12px] text-[color:var(--color-faint)]">
                {comments.length} 条评论
              </span>
            )}
            {data?.available && <CopyButton text={visibleDiff} label="复制 diff" />}
            <Button variant="ghost" onClick={refresh}>刷新</Button>
          </div>
        </div>

        {attempts.length === 0 && (
          <p className="rounded-[8px] bg-[color:var(--color-panel-2)] px-3 py-2 text-[12px] text-[color:var(--color-muted)]">
            还没有尝试记录。
          </p>
        )}
        {loading && <p className="text-[12px] text-[color:var(--color-muted)]">读取 diff…</p>}
        {error && (
          <p className="rounded-[8px] bg-rose-500/10 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-300">
            {error}
          </p>
        )}
        {!loading && !error && data && !data.available && attempts.length > 0 && (
          <p className="rounded-[8px] bg-[color:var(--color-panel-2)] px-3 py-2 text-[12px] leading-5 text-[color:var(--color-muted)]">
            本轮还没有 diff.patch。执行结束进入复审后，daemon 会把改动落盘到这里。
          </p>
        )}
        {data?.available && (
          <DiffView
            lines={visibleLines}
            comments={comments}
            onAddComment={(line, label, text) =>
              updateComments([...comments, newReviewComment(line, label, text)])
            }
            onRemoveComment={(id) => updateComments(comments.filter((item) => item.id !== id))}
          />
        )}
        {data?.truncated && (
          <p className="text-[12px] text-amber-700 dark:text-amber-300">
            diff 超过 512KB，已截断显示。
          </p>
        )}
        {data?.base_commit && (
          <p className="text-[11px] text-[color:var(--color-faint)]">
            base <code className="bl-inline-code">{data.base_commit.slice(0, 8)}</code>
            {data.commit_sha ? (
              <>
                {" → "}
                <code className="bl-inline-code">{data.commit_sha.slice(0, 8)}</code>
              </>
            ) : " → 工作区"}
          </p>
        )}
      </section>

      <aside className="space-y-3">
        <section className="rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-medium text-[color:var(--color-ink)]">验收标准</h3>
            <span className="text-[12px] tabular-nums text-[color:var(--color-faint)]">
              {checked.size}/{criteria.length} 已核对
            </span>
          </div>
          {criteria.length === 0 ? (
            <p className="mt-2 text-[12px] text-[color:var(--color-muted)]">没有可解析的验收条目。</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {criteria.map((item, index) => {
                const match = matches[index];
                return (
                  <li key={`${index}-${item}`}>
                    <div className="flex items-start gap-2">
                      <label className="flex min-w-0 flex-1 items-start gap-2 text-[12px] leading-5 text-[color:var(--color-muted)]">
                        <input
                          type="checkbox"
                          checked={checked.has(index)}
                          onChange={() => toggle(index)}
                          className="mt-1 size-3.5 shrink-0 accent-[color:var(--color-accent)]"
                        />
                        <span className={checked.has(index) ? "line-through opacity-70" : ""}>{item}</span>
                      </label>
                      <span title={match?.evidence.command} className="shrink-0">
                        {evidenceBadge(match)}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-[color:var(--color-faint)]">
            证据为命令自动匹配，仅供参考；勾选仅本地核对，不写回任务。
          </p>
        </section>

        <section className="space-y-2 rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-medium text-[color:var(--color-ink)]">执行证据</h3>
            <span className="text-[12px] tabular-nums text-[color:var(--color-faint)]">
              {report.data?.evidence.length ?? 0} 条
            </span>
          </div>
          {report.loading && <p className="text-[12px] text-[color:var(--color-muted)]">读取报告…</p>}
          {report.error && (
            <p className="text-[12px] text-rose-600 dark:text-rose-300">{report.error}</p>
          )}
          {!report.loading && !report.error && report.data && !report.data.available && (
            <p className="text-[12px] leading-5 text-[color:var(--color-muted)]">
              {reportUnavailableText(report.data.error)}
            </p>
          )}
          {report.data?.available && (
            <>
              {report.data.summary && (
                <p className="text-[12px] leading-5 text-[color:var(--color-muted)]">{report.data.summary}</p>
              )}
              {report.data.evidence.length === 0 ? (
                <p className="text-[12px] text-[color:var(--color-muted)]">报告里没有 evidence。</p>
              ) : (
                report.data.evidence.map((item, index) => {
                  const exitCode = inferredExitCode(item);
                  return (
                    <div
                      key={`${index}-${item.command}`}
                      className="rounded-[6px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-2"
                    >
                      <div className="flex items-start gap-2">
                        <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-[11px] text-[color:var(--color-ink)]">
                          {item.command || "文本证据"}
                        </code>
                        <Badge tone={exitCode === 0 ? "green" : exitCode === null ? "neutral" : "red"}>
                          {exitCode === null
                            ? "无退出码"
                            : item.exit_code === null
                              ? `推断 exit ${exitCode}`
                              : `exit ${exitCode}`}
                        </Badge>
                      </div>
                      {item.output_digest && (
                        <p className="mt-1 line-clamp-3 break-words text-[11px] leading-4 text-[color:var(--color-muted)]">
                          {item.output_digest}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
              {!report.data.evidence.some(
                (item) => Boolean(`${item.command} ${item.output_digest}`.trim()) && inferredExitCode(item) !== null,
              ) && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  没有可复核证据（缺命令或退出码）。
                </p>
              )}
            </>
          )}
        </section>

        {selected && (
          <section className="space-y-2 rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-3">
            <h3 className="text-[13px] font-medium text-[color:var(--color-ink)]">
              第 {selected.attempt_no} 次复审
            </h3>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={verdictTone(selected.review_verdict)}>
                {selected.review_verdict ?? "未判定"}
              </Badge>
              <Badge tone="neutral">分 {scoreText(selected.review_score)}</Badge>
              {selected.review_category && <Badge tone="amber">归因 {selected.review_category}</Badge>}
              {selected.review_mode === "static" && <Badge tone="violet">静态闸门</Badge>}
            </div>
            {selected.report_summary && (
              <p className="text-[12px] leading-5 text-[color:var(--color-muted)]">
                {selected.report_summary}
              </p>
            )}
            {selected.review_reason && (
              <p className="border-l-2 border-[color:var(--color-edge)] pl-2 text-[12px] leading-5 text-[color:var(--color-muted)]">
                {selected.review_reason}
              </p>
            )}
          </section>
        )}

        <p className="text-[11px] leading-5 text-[color:var(--color-faint)]">
          通过 / 打回 / 重试在右侧「动作」栏完成；打回时会自动带入行内评论。
        </p>
      </aside>
    </div>
  );
}

export function TaskDetail({
  project,
  taskId,
  onClose,
}: {
  project: ProjectEntry | null;
  taskId: string | null;
  onClose: () => void;
}) {
  const { detail, error, loading, refresh } = useTaskDetail(project, taskId);
  const {
    events: fallbackEvents,
    error: eventsError,
    loading: eventsLoading,
    refresh: refreshEvents,
  } = useTaskEvents(
    project,
    taskId,
  );
  const [tab, setTab] = useState<DetailTab>("events");
  const [reviewCommentsSummary, setReviewCommentsSummary] = useState("");
  const [panelWidth, setPanelWidth] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem("bitlink.taskdetail.width"));
      if (Number.isFinite(saved) && saved >= 520) return Math.min(1000, saved);
    } catch {
      // localStorage 不可用时用默认宽度
    }
    return Math.min(760, Math.max(560, Math.round(window.innerWidth * 0.52)));
  });
  const [resizing, setResizing] = useState(false);
  const compact = panelWidth < 900;

  useEffect(() => {
    setReviewCommentsSummary("");
  }, [taskId]);

  useEffect(() => {
    if (!resizing) return;
    const onMove = (event: MouseEvent) => {
      setPanelWidth(Math.min(1000, Math.max(520, window.innerWidth - event.clientX)));
    };
    const onUp = () => {
      setResizing(false);
      try {
        window.localStorage.setItem("bitlink.taskdetail.width", String(panelWidth));
      } catch {
        // 存不下也不影响本次使用
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizing, panelWidth]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);
  // 任务、事件、流水线统一走实时快照；打开瞬间的 detail / events 只作为第一帧和旧后端的兜底
  const {
    snapshot,
    state: liveState,
    refresh: refreshLive,
  } = useTaskLive(project, taskId, LIVE_IDLE_MS, liveInterval);

  const task = snapshot?.task ?? detail?.task;
  const events = snapshot?.events ?? fallbackEvents;
  const pipeline = snapshot?.pipeline ?? detail?.pipeline ?? null;
  const attempts = task?.attempts ?? [];
  const currentStage = pipeline?.stages.find((stage) => stage.key === pipeline.current);
  const failedStage = pipeline?.stages.find((stage) => stage.state === "failed");
  const finishedAll = Boolean(pipeline && pipeline.stages.length > 0 && pipeline.stages.every((stage) => stage.state === "done"));
  // 没有进行中的阶段时，流水线下面仍要说清结局：全部走完、还是停在哪一步
  const focusStage = currentStage ?? failedStage ?? null;
  const headline = focusStage ? stageHeadline(focusStage, pipeline?.activity) : "";
  const focusVerb = currentStage ? "正在" : finishedAll ? "已走完全部阶段" : "停在";
  const dependencies = parseBlockedBy(task?.blocked_by);
  const meta = task ? STATUS_META[task.status] : null;

  // 动作后详情与事件流都要刷新：裁决结果是新事件，不刷事件就等于界面看不到它
  const onChanged = () => {
    refresh();
    refreshEvents();
    refreshLive();
  };

  if (!project || !taskId) {
    return (
      <div className="flex h-full flex-1 items-center justify-center text-[13px] text-[color:var(--color-muted)]">
        从看板选一张卡
      </div>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-40">
      <div
        style={{ "--detail-width": `${panelWidth}px` } as CSSProperties}
        className="pointer-events-auto absolute inset-0 flex min-h-0 flex-col overflow-y-auto border-[color:var(--color-edge)] bg-[color:var(--color-surface)] shadow-[0_0_32px_rgba(20,20,19,0.18)] lg:bottom-0 lg:left-auto lg:right-0 lg:top-10 lg:w-[var(--detail-width)] lg:border-l"
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整任务详情宽度"
          onMouseDown={(event) => {
            event.preventDefault();
            setResizing(true);
          }}
          className="absolute left-0 top-0 z-10 hidden h-full w-1.5 cursor-col-resize bg-transparent transition-colors hover:bg-[color:var(--color-accent)]/30 lg:block"
        />
        <div className={`flex min-h-0 flex-1 flex-col ${compact ? "" : "h-full lg:flex-row lg:overflow-hidden"}`}>
          <div className={`flex min-w-0 flex-col ${compact ? "" : "lg:flex-1 lg:overflow-y-auto"}`}>
        <div className="border-b border-[color:var(--color-edge)] px-5 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-[color:var(--color-muted)]">
              <span className="truncate">{project.name}</span>
              <span className="text-[color:var(--color-faint)]">/</span>
              <code className="shrink-0 text-[color:var(--color-muted)]">{taskId.slice(0, 10)}</code>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <LiveIndicator state={liveState} />
              <Button variant="ghost" onClick={onClose} aria-label="关闭任务详情">
                关闭
              </Button>
            </div>
          </div>

          <h1 className="mt-2 text-[24px] leading-8 font-semibold text-[color:var(--color-ink)]">
            {task ? task.title : "读取中…"}
          </h1>

          {task && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
              {meta && <Badge tone={meta.tone}>{meta.label}</Badge>}
              <Badge tone="neutral">
                尝试 {task.attempt_count}/{task.max_attempts}
              </Badge>
              {task.priority ? <Badge tone="neutral">P{task.priority}</Badge> : null}
              <Badge tone="neutral">契约 v{task.plan_schema_version ?? "—"}</Badge>
            </div>
          )}

          {/* 流水线：这张卡从排队到提交走到哪一步 */}
          {task && (
            <div
              className="mt-3 rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-4 pt-3 pb-2.5"
              data-testid="task-pipeline"
            >
              <PipelineFlow pipeline={pipeline} />
              {(focusStage || finishedAll) && (
                <p
                  className="mt-1.5 truncate border-t border-[color:var(--color-edge)]/60 pt-1.5 text-[12px] text-[color:var(--color-muted)]"
                  data-testid="pipeline-headline"
                  title={headline}
                >
                  <span className="text-[color:var(--color-faint)]">{focusVerb}</span>
                  {focusStage && (
                    <span className="ml-1.5 font-medium text-[color:var(--color-ink)]">{focusStage.label}</span>
                  )}
                  {headline && <span className="ml-1.5">{headline}</span>}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="flex-1 space-y-4 px-5 py-4">
          {loading && <p className="text-[12px] text-[color:var(--color-muted)]">读取中…</p>}
          {error && (
            <p className="rounded-[8px] bg-rose-500/10 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-300">
              {error}
            </p>
          )}

          {task && (
            <>
              {task.description && (
                <section>
                  <h3 className="mb-1 text-[12px] font-medium text-[color:var(--color-muted)]">描述</h3>
                  <p className="whitespace-pre-wrap text-[14px] leading-6 text-[color:var(--color-ink)]">
                    {task.description}
                  </p>
                </section>
              )}

              {task.acceptance && (
                <section>
                  <h3 className="mb-1 text-[12px] font-medium text-[color:var(--color-muted)]">验收标准</h3>
                  <pre className="overflow-x-auto rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-2.5 text-[12px] leading-5 whitespace-pre-wrap text-[color:var(--color-ink)]">
                    {task.acceptance}
                  </pre>
                </section>
              )}

              {task.block_reason && (
                <p
                  title={task.block_reason}
                  className="rounded-[8px] bg-amber-500/12 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300"
                >
                  {formatBlockReason(task.block_reason)}
                </p>
              )}

              {/* tab 条 */}
              <div className="flex items-center gap-1 border-b border-[color:var(--color-edge)]">
                {(["events", "attempts", "review"] as DetailTab[]).map((key) => {
                  const active = tab === key;
                  const label =
                    key === "events"
                      ? "动态"
                      : key === "attempts"
                        ? `尝试时间线（${attempts.length}）`
                        : "复审";
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTab(key)}
                      className={[
                        "-mb-px border-b-2 px-3 py-2 text-[14px] font-medium transition-colors",
                        active
                          ? "border-[color:var(--color-accent)] text-[color:var(--color-ink)]"
                          : "border-transparent text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]",
                      ].join(" ")}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {tab === "events" && (
                <div className="space-y-4">
                  {/* agent 这一刻在做什么：命令、改动、回复，按时间滚动 */}
                  {pipeline && (
                    <ActivityFeed activity={pipeline.activity} key={`${pipeline.attempt_no}-${pipeline.activity?.source ?? "none"}`} />
                  )}

                  <section>
                    <h3 className="mb-1 text-[12px] font-medium text-[color:var(--color-muted)]">状态变化</h3>
                    {eventsLoading && (
                      <p className="text-[12px] text-[color:var(--color-muted)]">读取动态…</p>
                    )}
                    {eventsError && (
                      <p className="rounded-[8px] bg-rose-500/10 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-300">
                        {eventsError}
                      </p>
                    )}
                    {!eventsLoading && !eventsError && events.length === 0 && (
                      <p className="text-[12px] text-[color:var(--color-muted)]">还没有动态</p>
                    )}
                    {events.length > 0 && (
                      <ul>
                        {events.map((event) => (
                          <EventRow key={event.id} event={event} />
                        ))}
                      </ul>
                    )}
                  </section>
                </div>
              )}

              {tab === "review" && (
                <ReviewPanel
                  project={project}
                  task={task}
                  attempts={attempts}
                  compact={compact}
                  onCommentsChange={setReviewCommentsSummary}
                />
              )}

              {tab === "attempts" && (
                <section>
                  {attempts.length === 0 ? (
                    <p className="text-[12px] text-[color:var(--color-muted)]">还没有尝试</p>
                  ) : (
                    <ul className="space-y-2">
                      {attempts.map((attempt) => (
                        <AttemptRow key={attempt.attempt_no} attempt={attempt} />
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>

      {/* 右属性栏 */}
      {task && (
        <aside className={`flex w-full shrink-0 flex-col gap-4 border-t border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-4 py-4 ${compact ? "" : "lg:w-[300px] lg:overflow-y-auto lg:border-l lg:border-t-0"}`}>
          <section className="space-y-2">
            <h3 className="text-[16px] font-semibold text-[color:var(--color-ink)]">属性</h3>
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[color:var(--color-muted)]">状态</span>
              {meta && <Badge tone={meta.tone}>{meta.label}</Badge>}
            </div>
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[color:var(--color-muted)]">处理人</span>
              <span className="text-[color:var(--color-ink)]">本机 daemon</span>
            </div>
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[color:var(--color-muted)]">优先级</span>
              <span className="text-[color:var(--color-ink)]">{task.priority ?? "—"}</span>
            </div>
          </section>

          <section>
            <h3 className="mb-1.5 text-[12px] font-medium text-[color:var(--color-muted)]">依赖</h3>
            {dependencies.length === 0 ? (
              <p className="text-[12px] text-[color:var(--color-faint)]">无</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {dependencies.map((id) => (
                  <code
                    key={id}
                    className="rounded-[4px] bg-[color:var(--color-hover)] px-1.5 py-0.5 text-[12px]"
                  >
                    {id.slice(0, 10)}
                  </code>
                ))}
              </div>
            )}
          </section>

          {task.commit_sha && (
            <section className="flex items-center justify-between text-[12px]">
              <span className="text-[color:var(--color-muted)]">提交</span>
              <code className="text-[color:var(--color-ink)]">{task.commit_sha.slice(0, 12)}</code>
            </section>
          )}

          <section>
            <h3 className="mb-1.5 text-[12px] font-medium text-[color:var(--color-muted)]">动作</h3>
            <ActionBar
              project={project}
              task={task}
              onChanged={onChanged}
              suggestedReason={reviewCommentsSummary}
            />
          </section>
        </aside>
      )}
        </div>
      </div>
    </div>
  );
}
