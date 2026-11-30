import { useEffect, useRef } from "react";

import type { ActivityLogEntry, PipelineActivity, PipelineStage, PipelineState, TaskPipeline } from "../lib/api";
import { cn } from "../lib/utils";

/**
 * 流水线图与执行日志。
 *
 * 阶段状态全部来自后端 `bitlink/pipeline.py`，前端只负责画：
 * 圆点表示阶段，连线表示推进，颜色只区分「已完成 / 进行中 / 失败 / 没轮到 / 不经过」。
 */

const STATE_TONE: Record<PipelineState, { ring: string; fill: string; text: string; mark: string }> = {
  done: { ring: "border-[color:var(--color-accent)]", fill: "bg-[color:var(--color-accent)]", text: "text-[color:var(--color-ink)]", mark: "✓" },
  active: { ring: "border-[color:var(--color-accent)]", fill: "bg-[color:var(--color-accent-tint)]", text: "text-[color:var(--color-ink)]", mark: "" },
  failed: { ring: "border-rose-400", fill: "bg-rose-400", text: "text-rose-700 dark:text-rose-300", mark: "×" },
  skipped: { ring: "border-dashed border-[color:var(--color-edge-2)]", fill: "bg-transparent", text: "text-[color:var(--color-faint)]", mark: "–" },
  pending: { ring: "border-[color:var(--color-edge-2)]", fill: "bg-[color:var(--color-panel)]", text: "text-[color:var(--color-faint)]", mark: "" },
};

const STATE_LABEL: Record<PipelineState, string> = {
  done: "已完成",
  active: "进行中",
  failed: "失败",
  skipped: "不经过",
  pending: "未开始",
};

function formatSeconds(seconds?: number | null): string {
  if (seconds === null || seconds === undefined) return "";
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

/** 当前阶段在做什么：优先显示正在跑的条目，其次最近一条回复 / 命令。 */
export function activityHeadline(activity?: PipelineActivity | null): string {
  if (!activity) return "";
  const running = activity.in_progress?.[0];
  if (running) return running;
  if (activity.last_message) return activity.last_message;
  if (activity.last_command) return activity.last_command;
  return "";
}

export function stageHeadline(stage: PipelineStage | undefined, activity?: PipelineActivity | null): string {
  if (!stage) return "";
  if (stage.state === "active") return activityHeadline(activity) || stage.detail || "进行中";
  return stage.detail || "";
}

function StageNode({ stage, compact }: { stage: PipelineStage; compact: boolean }) {
  const tone = STATE_TONE[stage.state];
  // 手机上五列并排时「准备工作区」这类长名会被拆成三行，节点只显示前两个字，
  // 完整名称仍保留在 aria-label / title 和详情页的当前阶段说明里。
  const displayLabel = stage.label.length > 3 ? stage.label.slice(0, 2) : stage.label;
  const title = [
    stage.started_at ? `开始 ${stage.started_at}` : "",
    stage.ended_at ? `结束 ${stage.ended_at}` : "",
    stage.detail || "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center" title={title || undefined}>
      <span
        aria-label={`${stage.label}：${STATE_LABEL[stage.state]}`}
        className={[
          "flex size-5 shrink-0 items-center justify-center rounded-full border-2 text-[12px] leading-none font-semibold",
          tone.ring,
          tone.fill,
          tone.text,
          stage.state === "active" ? "bl-pulse" : "",
        ].join(" ")}
      >
        {tone.mark}
      </span>
      <span
        className={[
          "mt-1 w-full text-center",
          compact ? "truncate text-[11px]" : "text-[12px] leading-tight",
          stage.state === "pending" || stage.state === "skipped" ? "text-[color:var(--color-faint)]" : "text-[color:var(--color-ink)]",
        ].join(" ")}
      >
        {displayLabel}
      </span>
      {!compact && (
        <span className="h-4 w-full truncate text-center text-[11px] tabular-nums text-[color:var(--color-faint)]">
          {stage.state === "active" ? "进行中" : formatSeconds(stage.duration_seconds)}
        </span>
      )}
    </div>
  );
}

/** 横向流水线：五个阶段一排。`compact` 用于看板卡片和会话页，只画点与名称。 */
export function PipelineFlow({ pipeline, compact = false }: { pipeline: TaskPipeline | null | undefined; compact?: boolean }) {
  if (!pipeline || pipeline.stages.length === 0) return null;
  const stages = pipeline.stages;
  return (
    <div className="flex w-full items-start" role="img" aria-label={pipeline.current ? `当前阶段：${stages.find((s) => s.key === pipeline.current)?.label ?? pipeline.current}` : "流水线"}>
      {stages.map((stage, index) => {
        const previous = index > 0 ? stages[index - 1] : null;
        return (
          <div key={stage.key} className="flex min-w-0 flex-1 items-start">
            {index > 0 && (
              <span
                aria-hidden
                className={cn(
                  "mt-[9px] h-0.5 shrink-0 flex-1",
                  previous?.state === "skipped"
                    ? "border-t border-dashed border-[color:var(--color-edge-2)] bg-transparent"
                    : previous?.state === "done"
                      ? "bg-[color:var(--color-accent)]"
                      : "bg-[color:var(--color-edge-2)]",
                )}
              />
            )}
            <StageNode stage={stage} compact={compact} />
          </div>
        );
      })}
    </div>
  );
}

const ITEM_META: Record<string, { label: string; mono?: boolean }> = {
  command_execution: { label: "运行命令", mono: true },
  file_change: { label: "修改文件" },
  reasoning: { label: "思考" },
  agent_message: { label: "回复" },
  web_search: { label: "搜索" },
};

const KIND_LABEL: Record<string, string> = {
  "thread.started": "建立会话",
  "turn.started": "开始一轮",
  "turn.completed": "一轮结束",
  error: "错误",
  unparsed: "原始输出",
};

function entryMeta(entry: ActivityLogEntry): { label: string; mono: boolean } {
  if (entry.item_type) {
    const meta = ITEM_META[entry.item_type];
    return { label: meta?.label ?? entry.item_type, mono: Boolean(meta?.mono) };
  }
  return { label: KIND_LABEL[entry.kind] ?? entry.kind, mono: false };
}

function LogRow({ entry, index }: { entry: ActivityLogEntry; index: number }) {
  const meta = entryMeta(entry);
  const running = entry.status === "running";
  const failedExit = entry.exit_code !== undefined && entry.exit_code !== null && entry.exit_code !== 0;
  return (
    <li
      className={cn(
        "flex gap-2 border-b border-[color:var(--color-edge)]/60 py-1.5 last:border-b-0",
        running && "bg-[color:var(--color-accent-tint)]/40",
      )}
      data-testid={`log-row-${index}`}
    >
      <span className="w-[58px] shrink-0 pt-0.5 text-[12px] text-[color:var(--color-faint)]">{meta.label}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-1.5">
          <span
            className={cn(
              "min-w-0 flex-1 whitespace-pre-wrap break-words text-[12px] leading-5",
              meta.mono ? "font-mono text-[12px] text-[color:var(--color-muted)]" : "text-[color:var(--color-ink)]",
              entry.item_type === "reasoning" && "text-[color:var(--color-muted)]",
            )}
          >
            {entry.text || "（空）"}
          </span>
          {running && (
            <span className="bl-caret shrink-0 text-[12px] text-[color:var(--color-accent-deep)]">进行中</span>
          )}
          {failedExit && <span className="shrink-0 text-[12px] text-rose-600 dark:text-rose-300">exit {entry.exit_code}</span>}
        </div>
      </div>
    </li>
  );
}

/** 执行日志：按时间顺序，最新在最下面；执行中 / 复审中的条目会高亮。 */
export function ActivityFeed({ activity }: { activity: PipelineActivity | null | undefined }) {
  const entries = activity?.log ?? [];
  const listRef = useRef<HTMLUListElement | null>(null);
  const followRef = useRef(true);
  const countRef = useRef(0);

  // 贴近底部时才跟随新条目：用户往上翻日志时不被每个新片段拽回底部。
  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    if (followRef.current || countRef.current === 0) node.scrollTop = node.scrollHeight;
    countRef.current = entries.length;
  }, [entries.length]);

  const onScroll = () => {
    const node = listRef.current;
    if (!node) return;
    followRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
  };

  const sourceLabel = activity?.source === "review" ? "复审" : activity?.source === "exec" ? "执行" : "";
  const running = entries.some((entry) => entry.status === "running");
  const counts = activity?.counts ?? {};
  const parts = [
    counts.command_execution ? `命令 ${counts.command_execution}` : "",
    counts.file_change ? `改动 ${counts.file_change}` : "",
    counts.reasoning ? `思考 ${counts.reasoning}` : "",
    counts.web_search ? `搜索 ${counts.web_search}` : "",
  ].filter(Boolean);
  return (
    <div className="rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[color:var(--color-edge)] px-3 py-2">
        <span className="text-[12px] font-medium text-[color:var(--color-ink)]">
          {sourceLabel ? `${sourceLabel}日志` : "执行日志"}
        </span>
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] ring-1 ring-inset",
            running
              ? "bg-[color:var(--color-accent-tint)] text-[color:var(--color-accent-deep)] ring-[color:var(--color-accent-deep)]/30"
              : "text-[color:var(--color-faint)] ring-[color:var(--color-edge-2)]",
          )}
          data-testid="log-live"
        >
          {running ? <span className="size-1.5 rounded-full bg-current bl-pulse" /> : <span className="size-1.5 rounded-full bg-current opacity-50" />}
          {running ? "实时" : "已结束"}
        </span>
        {parts.length > 0 && <span className="text-[12px] tabular-nums text-[color:var(--color-faint)]">{parts.join(" · ")}</span>}
        {activity?.log_truncated && <span className="text-[12px] text-[color:var(--color-faint)]">只显示最近 200 条</span>}
      </div>
      {entries.length === 0 ? (
        <p className="px-3 py-3 text-[12px] text-[color:var(--color-muted)]">执行会话建立后，这里会实时出现运行过的命令、改动和回复。</p>
      ) : (
        <ul ref={listRef} onScroll={onScroll} className="max-h-[360px] overflow-y-auto px-3 py-0.5">
          {entries.map((entry, index) => (
            <LogRow key={`${entry.id || entry.kind}-${index}`} entry={entry} index={index} />
          ))}
        </ul>
      )}
    </div>
  );
}
