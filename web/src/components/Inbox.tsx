import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";

import type { ProjectEntry, Task } from "../lib/api";
import { asksForAttention, inboxOf } from "../lib/inbox";
import { Badge } from "./ui/badge";
import { STATUS_META } from "./TaskCard";
import { formatRelativeTime, formatTime } from "../lib/utils";

/** 稍后的本地存储键：记住用户手动压下去、暂不想处理的卡 id。 */
export const SNOOZE_KEY = "bitlink.snoozed";

function readSnoozed(): string[] {
  try {
    const raw = window.localStorage.getItem(SNOOZE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** 供顶栏角标等处读取「已压下去」的卡，避免把稍后的卡算进未读。 */
export function readSnoozedIds(): string[] {
  return readSnoozed();
}

function writeSnoozed(ids: string[]) {
  try {
    window.localStorage.setItem(SNOOZE_KEY, JSON.stringify(ids));
  } catch {
    // 隐私模式下会抛，忽略即可
  }
  try {
    window.dispatchEvent(new Event("bitlink:snoozed"));
  } catch {
    /* ignore */
  }
}

type InboxTab = "inbox" | "snoozed" | "cleared";

const TAB_LABELS: Record<InboxTab, string> = {
  inbox: "收件箱",
  snoozed: "稍后",
  cleared: "已结束",
};

function TaskRow({
  task,
  active,
  onOpen,
  trailing,
}: {
  task: Task;
  active: boolean;
  onOpen: (task: Task) => void;
  trailing?: React.ReactNode;
}) {
  const meta = STATUS_META[task.status];
  const reduce = useReducedMotion();
  return (
    <motion.li
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      className={[
        "flex items-center gap-2 rounded-[10px] border px-3 py-2",
        active
          ? "border-[color:var(--color-accent)]/55 bg-[color:var(--color-accent-tint)]"
          : "border-[color:var(--color-edge)] bg-[color:var(--color-panel)]",
      ].join(" ")}
    >
      <button type="button" onClick={() => onOpen(task)} className="min-w-0 flex-1 text-left">
        <div className="flex items-center gap-1.5">
          <Badge tone={meta?.tone ?? "neutral"}>{meta?.label ?? task.status}</Badge>
          <span className="truncate text-title font-medium text-[color:var(--color-ink)]">
            {task.title}
          </span>
        </div>
        <p className="mt-1 line-clamp-2 text-ui text-[color:var(--color-muted)]">
          {asksForAttention(task)}
          {task.last_summary ? ` · ${task.last_summary}` : ""}
        </p>
      </button>
      <div className="flex shrink-0 items-center gap-2">
        <span
          title={formatTime(task.updated_at)}
          className="text-meta text-[color:var(--color-faint)]"
        >
          {formatRelativeTime(task.updated_at)}
        </span>
        {trailing}
      </div>
    </motion.li>
  );
}

/**
 * 收件箱整页：把「要人拍板的」「我先压下去的」「已经了结的」分成三个 tab。
 *
 * 数据仍来自 project.tasks（SSE 快照），本组件只做视图切分；「稍后」的压制状态
 * 存在 localStorage，属于这台机器上这个人的选择，不写回后端。
 */
export function Inbox({
  project,
  selectedId,
  onOpen,
}: {
  project: ProjectEntry;
  selectedId: string | null;
  onOpen: (task: Task) => void;
}) {
  const [tab, setTab] = useState<InboxTab>("inbox");
  const [snoozed, setSnoozed] = useState<string[]>(() => readSnoozed());

  const snoozedSet = useMemo(() => new Set(snoozed), [snoozed]);

  const inbox = useMemo(
    () => inboxOf(project.tasks ?? []).filter((task) => !snoozedSet.has(task.id)),
    [project.tasks, snoozedSet],
  );

  const snoozedTasks = useMemo(
    () => (project.tasks ?? []).filter((task) => snoozedSet.has(task.id)),
    [project.tasks, snoozedSet],
  );

  const cleared = useMemo(
    () =>
      (project.tasks ?? [])
        .filter((task) => task.status === "cancelled" || task.status === "done")
        .sort((left, right) => updatedAt(right) - updatedAt(left)),
    [project.tasks],
  );

  const snooze = (id: string) => {
    setSnoozed((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      writeSnoozed(next);
      return next;
    });
  };

  const unsnooze = (id: string) => {
    setSnoozed((prev) => {
      const next = prev.filter((item) => item !== id);
      writeSnoozed(next);
      return next;
    });
  };

  const counts: Record<InboxTab, number> = {
    inbox: inbox.length,
    snoozed: snoozedTasks.length,
    cleared: cleared.length,
  };

  const shown = tab === "inbox" ? inbox : tab === "snoozed" ? snoozedTasks : cleared;

  return (
    <section className="flex h-full flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-1 border-b border-[color:var(--color-edge)] px-4">
        {(Object.keys(TAB_LABELS) as InboxTab[]).map((key) => {
          const active = tab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={[
                "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-body font-medium transition-colors",
                active
                  ? "border-[color:var(--color-accent)] text-[color:var(--color-ink)]"
                  : "border-transparent text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]",
              ].join(" ")}
            >
              {TAB_LABELS[key]}
              {counts[key] > 0 && <Badge tone={active ? "accent" : "neutral"} size="sm">{counts[key]}</Badge>}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {shown.length === 0 ? (
          <p className="py-10 text-center text-ui text-[color:var(--color-muted)]">这里没有内容</p>
        ) : (
          <ul className="space-y-2">
            {shown.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                active={selectedId === task.id}
                onOpen={onOpen}
                trailing={
                  tab === "inbox" ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        snooze(task.id);
                      }}
                      className="rounded-[6px] px-1.5 py-0.5 text-meta text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
                      title="稍后再说"
                    >
                      稍后
                    </button>
                  ) : tab === "snoozed" ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        unsnooze(task.id);
                      }}
                      className="rounded-[6px] px-1.5 py-0.5 text-meta text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
                      title="移回收件箱"
                    >
                      移回
                    </button>
                  ) : null
                }
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function updatedAt(task: Task): number {
  const at = task.updated_at ? new Date(task.updated_at).getTime() : 0;
  return Number.isNaN(at) ? 0 : at;
}
