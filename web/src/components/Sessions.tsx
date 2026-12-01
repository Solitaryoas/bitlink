import type { ReactNode } from "react";

import {
  EMPTY_MANAGER,
  useSessions,
  type ManagerSnapshot,
  type SessionConversation,
  type SessionExecution,
  type SessionRecent,
} from "../lib/api";
import { Badge, type Tone } from "./ui/badge";
import { Button } from "./ui/button";
import { PipelineFlow, activityHeadline } from "./Pipeline";
import { cn, formatTime } from "../lib/utils";

const TASK_LABEL: Record<string, string> = {
  running: "执行中",
  review: "复审中",
  done: "已完成",
  failed: "失败",
  blocked: "卡住",
  cancelled: "已取消",
  ready: "待派发",
};

const TASK_TONE: Record<string, Tone> = {
  running: "accent",
  review: "violet",
  done: "green",
  failed: "red",
  blocked: "amber",
  cancelled: "neutral",
  ready: "neutral",
};

const PHASE_LABEL: Record<string, string> = {
  running: "执行代码",
  completed: "等待复审",
  reviewing: "复审代码",
  passed: "已通过",
  failed: "执行失败",
  interrupted: "已中断",
  cancelled: "已取消",
};

function relativeTime(value?: string | null): string {
  if (!value) return "—";
  const at = Date.parse(value);
  if (Number.isNaN(at)) return value;
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 10) return "刚刚";
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return formatTime(value);
}

function formatElapsed(seconds?: number | null): string {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

function shortId(value?: string | null, head = 10, tail = 6): string {
  if (!value) return "—";
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function StatusDot({ active }: { active: boolean }) {
  return (
    <span className="relative flex size-2.5 shrink-0">
      {active && (
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
      )}
      <span
        className={cn(
          "relative inline-flex size-2.5 rounded-full",
          active ? "bg-emerald-500" : "bg-[color:var(--color-edge-2)]",
        )}
      />
    </span>
  );
}

function Section({
  title,
  hint,
  count,
  children,
}: {
  title: string;
  hint?: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <div className="mb-2 flex flex-wrap items-baseline gap-2 px-0.5">
        <h3 className="text-[13px] font-semibold text-[color:var(--color-ink)]">{title}</h3>
        <Badge tone="neutral">{count}</Badge>
        {hint && <span className="text-[12px] text-[color:var(--color-faint)]">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function EmptyRow({ children }: { children: ReactNode }) {
  return (
    <div className="grid place-items-center rounded-[16px] border border-dashed border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-4 py-8 text-center text-[12px] leading-5 text-[color:var(--color-muted)]">
      {children}
    </div>
  );
}

/** 首屏还没拿到快照：给骨架，而不是先渲染「还没有会话」的空态。 */
function SessionsSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite">
      <div className="mb-3 flex items-center gap-2 text-[12px] text-[color:var(--color-muted)]">
        <span className="size-1.5 rounded-full bg-[color:var(--color-accent)] animate-pulse" />
        正在读取会话…
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        {[0, 1].map((item) => (
          <div key={item} className="space-y-2">
            {[0, 1].map((row) => (
              <div
                key={row}
                className="h-12 animate-pulse rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)]"
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function ConversationRow({
  conversation,
  onOpenConversation,
  onOpenProject,
}: {
  conversation: SessionConversation;
  onOpenConversation: (projectPath: string) => void;
  onOpenProject: (projectPath: string) => void;
}) {
  const active = conversation.status === "active";
  const sourceLabel = conversation.source === "chat" ? "对话页" : "中枢";
  const sourceTone: Tone = conversation.source === "chat" ? "accent" : "neutral";
  const open = conversation.source === "chat" ? onOpenConversation : onOpenProject;
  return (
    <div
      className="flex items-center gap-2.5 border-t border-[color:var(--color-edge)] px-3 py-2 first:border-t-0"
      title={conversation.session_id || undefined}
    >
      <StatusDot active={active} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12px] font-medium text-[color:var(--color-ink)]">
            {conversation.label || conversation.project_name || "未命名会话"}
          </span>
          <Badge tone={sourceTone}>{sourceLabel}</Badge>
          {active && <Badge tone="green">进行中</Badge>}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-[color:var(--color-faint)]">
          {conversation.project_name || "未知项目"} · 最近使用 {relativeTime(conversation.last_used_at)}
        </div>
      </div>
      {conversation.project_path && (
        <Button variant="ghost" onClick={() => open(conversation.project_path)}>
          {conversation.source === "chat" ? "打开对话" : "打开项目"}
        </Button>
      )}
    </div>
  );
}

function ExecutionCard({
  execution,
  onOpen,
}: {
  execution: SessionExecution;
  onOpen: (projectPath: string, taskId: string) => void;
}) {
  const reviewing = execution.status === "review" || execution.phase === "reviewing";
  const tone = reviewing ? "violet" : TASK_TONE[execution.status] ?? "neutral";
  const label = reviewing ? "复审中" : TASK_LABEL[execution.status] ?? execution.status;
  const activity = activityHeadline(execution.pipeline?.activity);
  return (
    <article
      className="flex flex-col rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-3"
      title={execution.worktree_path ?? undefined}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold text-[color:var(--color-ink)]" title={execution.title}>
            {execution.title || execution.task_id}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-[color:var(--color-faint)]">
            {execution.project_name} · 第 {execution.attempt_no} 次 ·{" "}
            {PHASE_LABEL[execution.phase] ?? execution.phase ?? "未知阶段"}
          </div>
        </div>
        <Badge tone={tone}>{label}</Badge>
      </div>

      {/* 这张卡此刻走到哪一步、在做什么 */}
      {execution.pipeline && (
        <div className="mt-2 rounded-[8px] bg-[color:var(--color-panel-2)] px-2 py-1.5" data-testid="execution-pipeline">
          <PipelineFlow pipeline={execution.pipeline} compact />
          {activity && (
            <p className="mt-1 truncate text-[11px] text-[color:var(--color-muted)]" title={activity}>
              {activity}
            </p>
          )}
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[color:var(--color-faint)]">
          <span>
            已运行{" "}
            <span className="tabular-nums text-[color:var(--color-ink)]">
              {formatElapsed(execution.elapsed_seconds)}
            </span>
          </span>
          <span>最近事件 {relativeTime(execution.last_event_at)}</span>
          <span
            className="truncate font-mono text-[color:var(--color-muted)]"
            title={execution.exec_session_id ?? "dsh 会话建立后会出现在这里"}
          >
            {execution.exec_session_id ? shortId(execution.exec_session_id) : "等待上报"}
          </span>
        </div>
        <Button variant="ghost" onClick={() => onOpen(execution.project_path, execution.task_id)}>
          查看任务
        </Button>
      </div>
    </article>
  );
}

function RecentRow({
  recent,
  onOpen,
}: {
  recent: SessionRecent;
  onOpen: (projectPath: string, taskId: string) => void;
}) {
  const tone = TASK_TONE[recent.status] ?? "neutral";
  return (
    <button
      type="button"
      onClick={() => onOpen(recent.project_path, recent.task_id)}
      title={recent.exec_session_id ?? undefined}
      className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-t border-[color:var(--color-edge)] px-3 py-2 text-left transition-colors first:border-t-0 hover:bg-[color:var(--color-hover)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--color-focus-ring)] sm:grid-cols-[minmax(0,1fr)_80px_80px]"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12px] font-medium text-[color:var(--color-ink)]">
            {recent.title || recent.task_id}
          </span>
          <Badge tone={tone}>{TASK_LABEL[recent.status] ?? recent.status}</Badge>
        </div>
        <div className="mt-0.5 truncate text-[11px] text-[color:var(--color-faint)]">
          {recent.project_name} · 第 {recent.attempt_no} 次 · {relativeTime(recent.ended_at)}
        </div>
        {/* 手机上隐藏了时长/判定两列，把这两项补进第二行，避免信息直接丢失 */}
        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[color:var(--color-muted)] sm:hidden">
          <span className="tabular-nums">{formatElapsed(recent.duration_seconds)}</span>
          <span className="text-[color:var(--color-faint)]">·</span>
          <span>{recent.review_verdict ?? "未给判定"}</span>
        </div>
      </div>
      <span className="hidden text-[12px] tabular-nums text-[color:var(--color-muted)] sm:inline">
        {formatElapsed(recent.duration_seconds)}
      </span>
      <span className="hidden text-[12px] text-[color:var(--color-faint)] sm:inline">
        {recent.review_verdict ?? "未给判定"}
      </span>
    </button>
  );
}

/** 调度 Manager 压成一条状态带：只留聚合指标，不再展开项目与事件清单。 */
function ManagerStrip({ manager }: { manager: ManagerSnapshot }) {
  const projectCount = manager.projects?.length ?? 0;
  const stateLabel = manager.stale
    ? "心跳过期"
    : manager.running
      ? "运行中"
      : "未启动";
  const stateTone: Tone = manager.stale ? "amber" : manager.running ? "green" : "neutral";
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-3 py-2 text-[12px]">
      <span className="font-medium text-[color:var(--color-ink)]">调度会话</span>
      <Badge tone={stateTone}>{stateLabel}</Badge>
      <span className="text-[color:var(--color-muted)]">
        槽位 {manager.totals.active_slots}/{manager.totals.concurrency || "—"}
      </span>
      <span className="text-[color:var(--color-muted)]">待派发 {manager.totals.ready_tasks}</span>
      <span className="text-[color:var(--color-muted)]">执行 {manager.totals.running_tasks}</span>
      <span className="text-[color:var(--color-muted)]">复审 {manager.totals.review_tasks}</span>
      <span className="text-[color:var(--color-muted)]">失败 {manager.totals.failed_tasks}</span>
      {projectCount > 1 && <span className="text-[color:var(--color-faint)]">{projectCount} 个项目</span>}
      <span className="ml-auto flex items-center gap-2 text-[color:var(--color-faint)]">
        {!manager.running && <span>运行 bitlink manager 后开始巡检</span>}
        <span>心跳 {relativeTime(manager.last_heartbeat)}</span>
        {manager.running && manager.pid ? <span>PID {manager.pid}</span> : null}
      </span>
    </div>
  );
}

export function SessionsPage({
  onOpenConversation,
  onOpenProject,
  onOpenTask,
}: {
  onOpenConversation: (projectPath: string) => void;
  onOpenProject: (projectPath: string) => void;
  onOpenTask: (projectPath: string, taskId: string) => void;
}) {
  const { snapshot, state, refresh } = useSessions();
  const manager = snapshot.manager ?? EMPTY_MANAGER;
  const activeConversations = snapshot.conversations.filter((item) => item.status === "active").length;
  const pendingMessages = (snapshot.queue.pending ?? 0) + (snapshot.queue.classifying ?? 0);
  const reviewing = snapshot.executions.filter((item) => item.status === "review").length;
  // 快照还没到（generated_at 为空）时显示读取中；离线但有旧快照则继续展示旧数据。
  const hasSnapshot = snapshot.generated_at !== null;
  const loading = state === "connecting" && !hasSnapshot;
  // 离线且从未成功加载：一条数据都没有，给错误态，不能假装「空」或「最后一次快照」。
  const unavailable = state === "offline" && !hasSnapshot;

  return (
    <div className="border-t border-[color:var(--color-edge)] px-4 pb-8 pt-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-[15px] font-semibold text-[color:var(--color-ink)]">会话</h2>
          <span className="text-[12px] text-[color:var(--color-muted)]">
            常驻 {snapshot.conversations.length}
            {activeConversations > 0 ? `（${activeConversations} 进行中）` : ""} · 执行{" "}
            {snapshot.executions.length}
            {reviewing > 0 ? `（${reviewing} 复审）` : ""} · 待处理 {pendingMessages}
          </span>
        </div>
        <div className="flex items-center gap-2 text-[12px] text-[color:var(--color-faint)]">
          <span className="hidden sm:inline">
            快照 {snapshot.generated_at ? formatTime(snapshot.generated_at) : "—"}
          </span>
          <Badge tone={state === "live" ? "green" : state === "offline" ? "red" : "amber"}>
            {state === "live" ? "实时" : state === "offline" ? "离线" : "连接中"}
          </Badge>
        </div>
      </div>

      {loading ? (
        <SessionsSkeleton />
      ) : unavailable ? (
        <div
          className="flex flex-col items-center gap-3 rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-4 py-12 text-center"
          aria-live="polite"
        >
          <p className="text-[13px] text-[color:var(--color-muted)]">
            会话数据拉取失败，暂时没有可展示的快照。
          </p>
          <Button variant="default" onClick={refresh}>重试</Button>
        </div>
      ) : (
        <>
          {state === "offline" && (
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-[12px] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
              <span className="min-w-0 flex-1">
                会话数据拉取失败，这里显示的是最后一次成功快照。
              </span>
              <Button variant="ghost" onClick={refresh}>重试</Button>
            </div>
          )}

          {snapshot.errors.length > 0 && (
            <div className="mb-4 rounded-[12px] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
              {snapshot.errors.map((item) => `${item.project}: ${item.error}`).join(" · ")}
            </div>
          )}

          <ManagerStrip manager={manager} />

          <div className="grid items-start gap-4 xl:grid-cols-2">
            <Section title="常驻会话" count={snapshot.conversations.length}>
              {snapshot.conversations.length === 0 ? (
                <EmptyRow>还没有常驻会话。在「对话」页发一条消息，这里就会出现对应会话。</EmptyRow>
              ) : (
                <div className="overflow-hidden rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
                  {snapshot.conversations.map((conversation, index) => (
                    <ConversationRow
                      key={`${conversation.source}:${conversation.session_id || conversation.project_path}:${index}`}
                      conversation={conversation}
                      onOpenConversation={onOpenConversation}
                      onOpenProject={onOpenProject}
                    />
                  ))}
                </div>
              )}
            </Section>

            <Section
              title="正在执行"
              count={snapshot.executions.length}
              hint={reviewing > 0 ? `${reviewing} 个在复审` : undefined}
            >
              {snapshot.executions.length === 0 ? (
                <EmptyRow>当前没有正在执行的任务。任务派发后，执行会话会出现在这里。</EmptyRow>
              ) : (
                <div className="space-y-2">
                  {snapshot.executions.map((execution) => (
                    <ExecutionCard
                      key={`${execution.project_path}:${execution.task_id}`}
                      execution={execution}
                      onOpen={onOpenTask}
                    />
                  ))}
                </div>
              )}
            </Section>
          </div>

          <div className="mt-5">
            <Section
              title="最近执行会话"
              count={snapshot.recent.length}
              hint={snapshot.recent.length > 8 ? `仅显示最近 8 条` : undefined}
            >
              {snapshot.recent.length === 0 ? (
                <EmptyRow>还没有已结束的执行会话。</EmptyRow>
              ) : (
                <div className="overflow-hidden rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
                  {snapshot.recent.slice(0, 8).map((recent) => (
                    <RecentRow
                      key={`${recent.project_path}:${recent.task_id}:${recent.attempt_no}`}
                      recent={recent}
                      onOpen={onOpenTask}
                    />
                  ))}
                </div>
              )}
            </Section>
          </div>
        </>
      )}
    </div>
  );
}
