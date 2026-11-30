import { useEffect, useMemo, useState } from "react";

import type { Attempt, ProjectEntry, Task, TaskEvent, TaskLiveSnapshot } from "../lib/api";
import { useTaskDetail, useTaskDiff, useTaskEvents, useTaskLive } from "../lib/api";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { CopyButton } from "./ui/copy-button";
import { STATUS_META, verdictTone } from "./TaskCard";
import { formatBlockReason, formatDuration, formatPhase, formatTime, parseBlockedBy } from "../lib/utils";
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

function DiffView({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const shown = lines.slice(0, MAX_DIFF_LINES);
  return (
    <div className="max-h-[520px] overflow-auto rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-code-bg)] font-mono text-[12px] leading-5">
      {shown.map((line, index) => {
        const added = line.startsWith("+") && !line.startsWith("+++");
        const removed = line.startsWith("-") && !line.startsWith("---");
        const hunk = line.startsWith("@@");
        const file = line.startsWith("diff --git");
        const tone = added
          ? DIFF_LINE_CLASS.added
          : removed
            ? DIFF_LINE_CLASS.removed
            : hunk
              ? DIFF_LINE_CLASS.hunk
              : file
                ? DIFF_LINE_CLASS.file
                : DIFF_LINE_CLASS.meta;
        return (
          <div key={index} className={`flex gap-2 px-2 ${tone}`}>
            <span className="w-9 shrink-0 select-none text-right text-[color:var(--color-faint)]">
              {index + 1}
            </span>
            <span className="min-w-0 whitespace-pre-wrap break-words">{line || " "}</span>
          </div>
        );
      })}
      {lines.length > MAX_DIFF_LINES && (
        <div className="border-t border-[color:var(--color-edge)] px-2 py-1 text-[12px] text-[color:var(--color-faint)]">
          只显示前 {MAX_DIFF_LINES} 行，完整内容可复制。
        </div>
      )}
    </div>
  );
}

function ReviewPanel({
  project,
  task,
  attempts,
}: {
  project: ProjectEntry;
  task: Task;
  attempts: Attempt[];
}) {
  const latestAttemptNo = attempts.length > 0 ? attempts[attempts.length - 1].attempt_no : null;
  const [attemptNo, setAttemptNo] = useState<number | null>(latestAttemptNo);
  const { data, loading, error, refresh } = useTaskDiff(
    project,
    task.id,
    attemptNo,
    attempts.length > 0,
  );
  const selected = attempts.find((item) => item.attempt_no === attemptNo) ?? null;
  const criteria = useMemo(() => acceptanceItems(task.acceptance), [task.acceptance]);
  const [checked, setChecked] = useState<Set<number>>(new Set());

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

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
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
          <div className="ml-auto flex items-center gap-2">
            {data?.available && <CopyButton text={data.diff} label="复制 diff" />}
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
        {data?.available && <DiffView text={data.diff} />}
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
            <ul className="mt-2 space-y-1.5">
              {criteria.map((item, index) => (
                <li key={`${index}-${item}`}>
                  <label className="flex items-start gap-2 text-[12px] leading-5 text-[color:var(--color-muted)]">
                    <input
                      type="checkbox"
                      checked={checked.has(index)}
                      onChange={() => toggle(index)}
                      className="mt-1 size-3.5 shrink-0 accent-[color:var(--color-accent)]"
                    />
                    <span className={checked.has(index) ? "line-through opacity-70" : ""}>{item}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-[color:var(--color-faint)]">仅本地核对，不写回任务。</p>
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
          通过 / 打回 / 重试在右侧「动作」栏完成。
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
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      {/* 左主区：手机上跟整页一起滚动，避免和右侧属性栏形成两个独立滚动区 */}
      <div className="flex min-w-0 flex-col lg:flex-1 lg:overflow-y-auto">
        <div className="border-b border-[color:var(--color-edge)] px-5 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-[color:var(--color-muted)]">
              <span className="truncate">{project.name}</span>
              <span className="text-[color:var(--color-faint)]">/</span>
              <code className="shrink-0 text-[color:var(--color-muted)]">{taskId.slice(0, 10)}</code>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <LiveIndicator state={liveState} />
              <Button variant="ghost" onClick={onClose}>
                返回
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
                <ReviewPanel project={project} task={task} attempts={attempts} />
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
        <aside className="flex w-full shrink-0 flex-col gap-4 border-t border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-4 py-4 lg:w-[300px] lg:overflow-y-auto lg:border-l lg:border-t-0">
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
            <ActionBar project={project} task={task} onChanged={onChanged} />
          </section>
        </aside>
      )}
    </div>
  );
}
