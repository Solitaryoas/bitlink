import type { ReactNode } from "react";

import {
  EMPTY_MANAGER,
  useSessions,
  type ManagerEvent,
  type ManagerProject,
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

const MANAGER_STATE_LABEL: Record<string, string> = {
  running: "巡检中",
  starting: "启动中",
  error: "异常",
  external: "外部 daemon",
  failed: "已停止重启",
  stopped: "已停止",
};

const MANAGER_STATE_TONE: Record<string, Tone> = {
  running: "green",
  starting: "amber",
  error: "red",
  external: "violet",
  failed: "red",
  stopped: "neutral",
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
  hint: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="mb-6">
      <div className="mb-2 flex flex-wrap items-baseline gap-2 px-0.5">
        <h2 className="text-[13px] font-semibold text-[color:var(--color-ink)]">{title}</h2>
        <Badge tone="neutral">{count}</Badge>
        <span className="text-[12px] text-[color:var(--color-faint)]">{hint}</span>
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

function StatCard({ label, value, hint }: { label: string; value: number | string; hint: string }) {
  return (
    <div className="rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-4 py-3">
      <div className="text-[24px] font-semibold leading-tight tabular-nums text-[color:var(--color-ink)]">
        {value}
      </div>
      <div className="mt-1 text-[12px] text-[color:var(--color-muted)]">{label}</div>
      <div className="mt-0.5 truncate text-[12px] text-[color:var(--color-faint)]" title={hint}>
        {hint}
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
    <div className="flex flex-wrap items-center gap-3 border-t border-[color:var(--color-edge)] px-4 py-3 first:border-t-0">
      <StatusDot active={active} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">
            {conversation.label || conversation.project_name || "未命名会话"}
          </span>
          <Badge tone={sourceTone}>{sourceLabel}</Badge>
          {active && <Badge tone="green">进行中</Badge>}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[color:var(--color-faint)]">
          <span className="text-[color:var(--color-muted)]">{conversation.project_name || "未知项目"}</span>
          <span title={conversation.session_id || undefined}>
            session <code className="bl-inline-code">{shortId(conversation.session_id)}</code>
          </span>
          <span>最近使用 {relativeTime(conversation.last_used_at)}</span>
          {conversation.turn && (
            <>
              <span title={conversation.turn.turn_id}>
                turn <code className="bl-inline-code">{shortId(conversation.turn.turn_id, 8, 0)}</code>
              </span>
              {conversation.turn.model && <span>{conversation.turn.model}</span>}
              {conversation.turn.permission_mode && <span>{conversation.turn.permission_mode}</span>}
              <span>最后事件 {relativeTime(conversation.turn.last_event_at)}</span>
            </>
          )}
        </div>
      </div>
      {conversation.project_path && (
        <Button variant="default" onClick={() => open(conversation.project_path)}>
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
    <div className="flex flex-col rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold text-[color:var(--color-ink)]" title={execution.title}>
            {execution.title || execution.task_id}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[color:var(--color-faint)]">
            <span>{execution.project_name}</span>
            <span>·</span>
            <span>尝试 #{execution.attempt_no}</span>
            <span>·</span>
            <span>{PHASE_LABEL[execution.phase] ?? execution.phase ?? "未知阶段"}</span>
          </div>
        </div>
        <Badge tone={tone}>{label}</Badge>
      </div>

      {/* 这张卡此刻走到哪一步、在做什么 */}
      {execution.pipeline && (
        <div className="mt-3 rounded-[10px] bg-[color:var(--color-panel-2)] px-2 pt-2.5 pb-2" data-testid="execution-pipeline">
          <PipelineFlow pipeline={execution.pipeline} compact />
          {activity && (
            <p className="mt-1.5 truncate text-[12px] text-[color:var(--color-muted)]" title={activity}>
              {activity}
            </p>
          )}
        </div>
      )}

      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[12px]">
        <Metric label="已运行" value={formatElapsed(execution.elapsed_seconds)} />
        <Metric label="超时" value={formatElapsed(execution.timeout_seconds)} />
        <Metric
          label="执行会话"
          value={execution.exec_session_id ? shortId(execution.exec_session_id) : "等待上报"}
          title={execution.exec_session_id ?? "dsh 会话建立后会出现在这里"}
          mono={Boolean(execution.exec_session_id)}
        />
        <Metric
          label="复审会话"
          value={execution.review_session_id ? shortId(execution.review_session_id) : "—"}
          title={execution.review_session_id ?? undefined}
          mono={Boolean(execution.review_session_id)}
        />
        <Metric
          label="进程"
          value={
            execution.pid
              ? `PID ${execution.pid} · ${execution.pid_alive ? "存活" : "已退出"}`
              : "未登记"
          }
          tone={execution.pid && !execution.pid_alive ? "amber" : undefined}
        />
        <Metric
          label="最后事件"
          value={relativeTime(execution.last_event_at)}
          title={execution.last_event_at ?? undefined}
        />
      </div>

      {execution.worktree_path && (
        <div className="mt-3 truncate rounded-[8px] bg-[color:var(--color-panel-2)] px-2 py-1.5 text-[12px] text-[color:var(--color-muted)]" title={execution.worktree_path}>
          worktree · {execution.worktree_path}
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-[color:var(--color-edge)] pt-3">
        <span className="text-[12px] text-[color:var(--color-faint)]">
          开始 {relativeTime(execution.started_at)}
        </span>
        <Button variant="ghost" onClick={() => onOpen(execution.project_path, execution.task_id)}>
          查看任务
        </Button>
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  title,
  mono,
  tone,
}: {
  label: string;
  value: string;
  title?: string;
  mono?: boolean;
  tone?: "amber";
}) {
  return (
    <div className="min-w-0" title={title}>
      <div className="text-[color:var(--color-faint)]">{label}</div>
      <div
        className={cn(
          "mt-0.5 truncate text-[12px] text-[color:var(--color-ink)]",
          mono && "font-mono text-[12px]",
          tone === "amber" && "text-amber-700 dark:text-amber-300",
        )}
      >
        {value}
      </div>
    </div>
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
      className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-t border-[color:var(--color-edge)] px-4 py-3 text-left transition-colors first:border-t-0 hover:bg-[color:var(--color-hover)] sm:grid-cols-[minmax(0,1fr)_90px_90px_minmax(0,1.1fr)_minmax(0,1.1fr)]"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">
            {recent.title || recent.task_id}
          </span>
          <Badge tone={tone}>{TASK_LABEL[recent.status] ?? recent.status}</Badge>
        </div>
        <div className="mt-0.5 truncate text-[12px] text-[color:var(--color-faint)]">
          {recent.project_name} · 尝试 #{recent.attempt_no} · 结束 {relativeTime(recent.ended_at)}
        </div>
      </div>
      <span className="hidden text-[12px] tabular-nums text-[color:var(--color-muted)] sm:inline">
        {formatElapsed(recent.duration_seconds)}
      </span>
      <span className="hidden text-[12px] text-[color:var(--color-faint)] sm:inline">
        {recent.review_verdict ?? "—"}
      </span>
      <span className="hidden min-w-0 truncate font-mono text-[12px] text-[color:var(--color-muted)] sm:inline" title={recent.exec_session_id ?? undefined}>
        exec {shortId(recent.exec_session_id, 8, 4)}
      </span>
      <span className="hidden min-w-0 truncate font-mono text-[12px] text-[color:var(--color-muted)] sm:inline" title={recent.review_session_id ?? undefined}>
        review {shortId(recent.review_session_id, 8, 4)}
      </span>
    </button>
  );
}

function ManagerProjectRow({ project }: { project: ManagerProject }) {
  const byStatus = project.stats?.by_status ?? {};
  const used = project.slots?.used ?? 0;
  const total = project.slots?.total ?? project.concurrency;
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-[color:var(--color-edge)] px-4 py-2.5 first:border-t-0">
      <StatusDot active={Boolean(project.thread_alive)} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[12px] font-medium text-[color:var(--color-ink)]">
            {project.name || project.path}
          </span>
          <Badge tone={MANAGER_STATE_TONE[project.state] ?? "neutral"}>
            {MANAGER_STATE_LABEL[project.state] ?? project.state}
          </Badge>
          {project.restart_count > 0 && <Badge tone="amber">重启 {project.restart_count}</Badge>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[color:var(--color-faint)]">
          <span>槽位 {used}/{total || "—"}</span>
          <span>待派发 {project.stats?.ready ?? 0}</span>
          <span>执行 {byStatus.running ?? 0}</span>
          <span>复审 {byStatus.review ?? 0}</span>
          <span>阻塞 {byStatus.blocked ?? 0}</span>
          <span>失败 {byStatus.failed ?? 0}</span>
        </div>
        {project.error && (
          <div className="mt-1 truncate text-[12px] text-amber-700 dark:text-amber-300" title={project.error}>
            {project.error}
          </div>
        )}
      </div>
    </div>
  );
}

function ManagerEventRow({ event }: { event: ManagerEvent }) {
  return (
    <div className="flex items-start gap-2 border-t border-[color:var(--color-edge)] px-4 py-2 first:border-t-0">
      <span className="w-[62px] shrink-0 text-[12px] tabular-nums text-[color:var(--color-faint)]">
        {relativeTime(event.at)}
      </span>
      <span className="min-w-0 flex-1 text-[12px] leading-5 text-[color:var(--color-muted)]">
        {event.message}
        {event.project_name ? (
          <span className="text-[color:var(--color-faint)]"> · {event.project_name}</span>
        ) : null}
      </span>
    </div>
  );
}

function ManagerSection({ manager }: { manager: ManagerSnapshot }) {
  const projects = manager.projects ?? [];
  const events = (manager.events ?? []).slice(-8).reverse();
  const stateLabel = manager.stale
    ? "心跳过期"
    : manager.running
      ? "运行中"
      : "未启动";
  const stateTone: Tone = manager.stale ? "amber" : manager.running ? "green" : "neutral";
  return (
    <Section
      title="调度会话"
      hint="确定性 Manager 巡检：分发、并发上限、优先级与失败重试都由代码推进"
      count={projects.length}
    >
      <div className="overflow-hidden rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <Badge tone={stateTone}>{stateLabel}</Badge>
          {manager.running && manager.pid ? (
            <span className="text-[12px] text-[color:var(--color-muted)]">PID {manager.pid}</span>
          ) : null}
          <span className="text-[12px] text-[color:var(--color-faint)]">
            巡检间隔 {manager.interval_seconds}s · 心跳 {relativeTime(manager.last_heartbeat)}
          </span>
          <span className="text-[12px] text-[color:var(--color-muted)]">
            槽位 {manager.totals.active_slots}/{manager.totals.concurrency || "—"} · 待派发{" "}
            {manager.totals.ready_tasks} · 执行 {manager.totals.running_tasks} · 复审{" "}
            {manager.totals.review_tasks} · 失败 {manager.totals.failed_tasks}
          </span>
        </div>
        {projects.length === 0 ? (
          <EmptyRow>
            调度 Manager 未启动。运行 <code className="bl-inline-code">bitlink manager</code>{" "}
            后，它会常驻巡检并自动守护任务分发；对话页和中枢只负责提需求。
          </EmptyRow>
        ) : (
          projects.map((project) => (
            <ManagerProjectRow key={project.path} project={project} />
          ))
        )}
        {events.length > 0 && (
          <>
            <div className="border-t border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-4 py-2 text-[12px] font-medium text-[color:var(--color-muted)]">
              最近巡检事件
            </div>
            {events.map((event, index) => (
              <ManagerEventRow key={`${event.at}:${event.kind}:${index}`} event={event} />
            ))}
          </>
        )}
      </div>
    </Section>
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
  const { snapshot, state } = useSessions();
  const manager = snapshot.manager ?? EMPTY_MANAGER;
  const activeConversations = snapshot.conversations.filter((item) => item.status === "active").length;
  const hubConversations = snapshot.conversations.filter((item) => item.source !== "chat").length;
  const chatConversations = snapshot.conversations.filter((item) => item.source === "chat").length;
  const pendingMessages = (snapshot.queue.pending ?? 0) + (snapshot.queue.classifying ?? 0);
  const reviewing = snapshot.executions.filter((item) => item.status === "review").length;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-1">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-[15px] font-semibold text-[color:var(--color-ink)]">会话</h1>
          <p className="mt-0.5 text-[12px] text-[color:var(--color-muted)]">
            常驻对话与任务执行会话，一屏看到谁在持续接活、谁在跑代码。
          </p>
        </div>
        <div className="flex items-center gap-2 text-[12px] text-[color:var(--color-faint)]">
          <span>快照 {snapshot.generated_at ? formatTime(snapshot.generated_at) : "—"}</span>
          <Badge tone={state === "live" ? "green" : state === "offline" ? "red" : "amber"}>
            {state === "live" ? "实时" : state === "offline" ? "离线" : "连接中"}
          </Badge>
        </div>
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          label="常驻会话"
          value={snapshot.conversations.length}
          hint={`${activeConversations} 进行中 · ${hubConversations} 中枢 / ${chatConversations} 对话页`}
        />
        <StatCard
          label="正在执行"
          value={snapshot.executions.length}
          hint={reviewing > 0 ? `${reviewing} 个在复审` : "执行与复审都算"}
        />
        <StatCard
          label="待处理消息"
          value={pendingMessages}
          hint={`待处理 ${snapshot.queue.pending ?? 0} · 分类中 ${snapshot.queue.classifying ?? 0} · 执行中 ${snapshot.queue.executing ?? 0}`}
        />
        <StatCard
          label="最近执行会话"
          value={snapshot.recent.length}
          hint={snapshot.errors.length > 0 ? `${snapshot.errors.length} 个项目读库失败` : "exec + review 双会话"}
        />
      </div>

      {snapshot.errors.length > 0 && (
        <div className="mb-4 rounded-[12px] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
          {snapshot.errors.map((item) => `${item.project}: ${item.error}`).join(" · ")}
        </div>
      )}

      <ManagerSection manager={manager} />

      <Section
        title="常驻会话"
        hint="对话页按项目保活；status=active 表示这一轮正在生成"
        count={snapshot.conversations.length}
      >
        {snapshot.conversations.length === 0 ? (
          <EmptyRow>还没有常驻会话。在「对话」页发一条消息，这里就会出现对应会话。</EmptyRow>
        ) : (
          <div className="overflow-hidden rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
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
        title="当前执行会话"
        hint="每张卡一个 worktree；运行中的 dsh session 从 events.jsonl 实时解析"
        count={snapshot.executions.length}
      >
        {snapshot.executions.length === 0 ? (
          <EmptyRow>当前没有正在执行的任务。任务派发后，执行会话会出现在这里。</EmptyRow>
        ) : (
          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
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

      <Section
        title="最近执行会话"
        hint="exec 与 review 各自的 session id；点一行看任务详情"
        count={snapshot.recent.length}
      >
        {snapshot.recent.length === 0 ? (
          <EmptyRow>还没有已结束的执行会话。</EmptyRow>
        ) : (
          <div className="overflow-hidden rounded-[16px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
            {snapshot.recent.map((recent) => (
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
  );
}
