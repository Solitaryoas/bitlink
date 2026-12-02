import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";

import type { ProjectEntry } from "../../lib/api";
import {
  useCommitDetail,
  useCommitFileDiff,
  useGitLog,
  type GitGraphCommit,
  type GitStatusPayload,
} from "../../lib/git";
import { cn } from "../../lib/utils";
import { FileIcon } from "../FileIcon";
import { DiffText } from "./DiffText";
import { GitIcon } from "./icons";

const LANE_COLORS = [
  "var(--color-accent)",
  "color-mix(in srgb, var(--color-muted) 70%, transparent)",
  "var(--color-edge-2)",
  "color-mix(in srgb, var(--color-muted) 45%, transparent)",
];

export interface GraphRow {
  commit: GitGraphCommit;
  lane: number;
  active: (string | null)[];
}

/** 用父提交维护泳道：同一 SHA 复用原泳道，新提交取空位或追加一条。 */
export function layoutGraph(commits: GitGraphCommit[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  for (const commit of commits) {
    let lane = lanes.indexOf(commit.sha);
    if (lane === -1) {
      lane = lanes.findIndex((value) => value === null);
      if (lane === -1) {
        lane = lanes.length;
        lanes.push(null);
      }
    }
    const active = [...lanes];
    lanes[lane] = commit.parents[0] ?? null;
    for (const parent of commit.parents.slice(1)) {
      if (!lanes.includes(parent)) lanes.push(parent);
    }
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();
    rows.push({ commit, lane, active });
  }
  return rows;
}

export function LaneCell({ row, height = 32 }: { row: GraphRow; height?: number }) {
  const count = Math.max(row.active.length, row.lane + 1, 1);
  const width = Math.max(30, count * 14 + 8);
  return (
    <svg width={width} height={height} className="shrink-0" aria-hidden="true">
      {row.active.map((value, index) =>
        value || index === row.lane ? (
          <line
            key={index}
            x1={10 + index * 14}
            y1={0}
            x2={10 + index * 14}
            y2={height}
            stroke={LANE_COLORS[index % LANE_COLORS.length]}
            strokeWidth={1.4}
            opacity={0.4}
          />
        ) : null,
      )}
      <circle
        cx={10 + row.lane * 14}
        cy={height / 2}
        r={3.5}
        fill={LANE_COLORS[row.lane % LANE_COLORS.length]}
        stroke="var(--color-surface)"
        strokeWidth={1.5}
      />
    </svg>
  );
}

function refTone(ref: string) {
  if (ref.startsWith("tag:") || ref.startsWith("v")) return "tag";
  if (ref.startsWith("HEAD")) return "head";
  return "remote";
}

function commitStatusTone(status: string) {
  if (status === "A") return "bg-[color:var(--color-success-tint)] text-[color:var(--color-success)]";
  if (status === "D") return "bg-[color:var(--color-danger-tint)] text-[color:var(--color-danger)]";
  if (status === "R") return "bg-[color:var(--color-info-tint)] text-[color:var(--color-info)]";
  return "bg-[color:var(--color-warning-tint)] text-[color:var(--color-warning)]";
}

export function RefPill({ text }: { text: string }) {
  const tone = refTone(text);
  return (
    <span
      className={cn(
        "inline-flex h-4 max-w-[180px] shrink-0 items-center gap-1 truncate rounded-full px-1.5 text-micro font-medium",
        tone === "head"
          ? "bg-[color:var(--color-accent-tint)] text-[color:var(--color-accent-deep)]"
          : tone === "tag"
            ? "bg-[color:var(--color-warning-tint)] text-[color:var(--color-warning)]"
            : "border border-[color:var(--color-edge)] bg-[color:var(--color-hover)] text-[color:var(--color-muted)]",
      )}
      title={text}
    >
      {tone === "tag" && <GitIcon name="tag" className="size-2.5" />}
      {text}
    </span>
  );
}

export function GraphOverlay({
  project,
  target,
  status,
  initialSha,
  onClose,
  onRun,
  onMenu,
  onBranch,
  onCopy,
  onShowOutput,
}: {
  project: ProjectEntry;
  target: string;
  status: GitStatusPayload | null;
  initialSha?: string | null;
  onClose: () => void;
  onRun: (action: string, payload?: Record<string, unknown>) => Promise<unknown> | void;
  onMenu: (event: ReactMouseEvent, sha: string, commit: GitGraphCommit) => void;
  onBranch: (sha: string) => void;
  onCopy: (text: string, label: string) => void;
  onShowOutput: () => void;
}) {
  const [allBranches, setAllBranches] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(initialSha ?? null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const { data, loading, error, refresh } = useGitLog(project, target, true, allBranches, 120);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const rows = useMemo(() => layoutGraph(data?.commits ?? []), [data?.commits]);
  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return rows;
    return rows.filter((row) => {
      const { commit } = row;
      return (
        commit.subject.toLowerCase().includes(text) ||
        commit.author.toLowerCase().includes(text) ||
        commit.short.toLowerCase().includes(text)
      );
    });
  }, [rows, query]);
  const matches = (sha: string) =>
    Boolean(selected) && (sha === selected || sha.startsWith(selected as string));
  const current = filtered.find((row) => matches(row.commit.sha))?.commit
    ?? rows.find((row) => matches(row.commit.sha))?.commit
    ?? filtered[0]?.commit
    ?? null;

  const detail = useCommitDetail(project, target, current?.sha ?? null);
  const fileDiff = useCommitFileDiff(project, target, current?.sha ?? null, openFile);

  // 切换提交时收起已展开的文件 diff，避免显示上一个提交的内容。
  useEffect(() => {
    setOpenFile(null);
  }, [current?.sha]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[color:var(--color-surface)]">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[color:var(--color-edge)] px-3">
        <button
          type="button"
          onClick={onClose}
          aria-label="返回 Git 面板"
          className="grid size-7 place-items-center rounded-[6px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          <GitIcon name="arrow-left" />
        </button>
        <span className="text-ui font-medium text-[color:var(--color-ink)]">图形</span>
        <span className="inline-flex h-5 items-center gap-1 rounded-full bg-[color:var(--color-accent-tint)] px-2 font-mono text-micro text-[color:var(--color-accent-deep)]">
          <GitIcon name="branch" className="size-3" />
          {data?.branch || status?.branch || "—"}
        </span>
        <div className="flex items-center gap-0.5 rounded-full bg-[color:var(--color-panel-2)] p-0.5">
          {[
            { key: false, label: "当前分支" },
            { key: true, label: "全部分支" },
          ].map((item) => (
            <button
              key={String(item.key)}
              type="button"
              onClick={() => setAllBranches(item.key)}
              className={cn(
                "rounded-full px-2.5 py-0.5 text-ui transition-colors",
                allBranches === item.key
                  ? "bg-[color:var(--color-panel)] text-[color:var(--color-ink)] shadow-sm"
                  : "text-[color:var(--color-muted)] hover:text-[color:var(--color-ink)]",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <label className="hidden h-8 w-[240px] items-center gap-1.5 rounded-[8px] border border-[color:var(--color-edge-2)] bg-[color:var(--color-panel-2)] px-2 sm:flex">
          <GitIcon name="search" className="size-3.5 text-[color:var(--color-faint)]" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索提交、作者或 SHA"
            aria-label="搜索提交"
            className="min-w-0 flex-1 bg-transparent text-ui text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)]"
          />
        </label>
        <button
          type="button"
          onClick={refresh}
          aria-label="刷新图形"
          className="grid size-7 place-items-center rounded-[6px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          <GitIcon name="refresh" className={loading ? "animate-spin" : undefined} />
        </button>
        <button
          type="button"
          onClick={onShowOutput}
          className="h-8 rounded-[8px] border border-[color:var(--color-edge-2)] px-2.5 text-ui text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          Git 输出
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto">
          {error && (
            <p className="m-3 rounded-[10px] bg-[color:var(--color-danger-tint)] px-3 py-2 text-meta text-[color:var(--color-danger)]">
              {error}
            </p>
          )}
          {loading && !data && (
            <div className="space-y-1 p-3">
              {[0, 1, 2, 3, 4].map((item) => (
                <div key={item} className="bl-skeleton h-10" />
              ))}
            </div>
          )}
          {!loading && data && data.commits.length === 0 && (
            <p className="px-3 py-10 text-center text-meta text-[color:var(--color-muted)]">
              还没有提交。
            </p>
          )}
          {filtered.map((row) => {
            const active = current?.sha === row.commit.sha;
            return (
              <div
                key={row.commit.sha}
                role="button"
                tabIndex={0}
                onClick={() => setSelected(row.commit.sha)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelected(row.commit.sha);
                  }
                }}
                className={cn(
                  "flex h-12 w-full cursor-pointer items-center gap-2 border-b border-[color:var(--color-edge)] px-2 text-left transition-colors hover:bg-[color:var(--color-hover)]",
                  active && "bg-[color:var(--color-accent-tint)]",
                )}
              >
                <span className="grid w-[58px] shrink-0 place-items-center">
                  <LaneCell row={row} height={44} />
                </span>
                <span className="min-w-0 flex-1 truncate text-ui text-[color:var(--color-ink)]">
                  {row.commit.subject}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {row.commit.refs.slice(0, 3).map((ref) => (
                    <RefPill key={ref} text={ref} />
                  ))}
                </span>
                <span className="flex w-[130px] shrink-0 items-center gap-1 truncate text-micro text-[color:var(--color-faint)]">
                  <span className="grid size-4 shrink-0 place-items-center rounded-full bg-[color:var(--color-bubble)] text-micro font-medium text-[color:var(--color-muted)]">
                    {row.commit.author.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="truncate">{row.commit.author}</span>
                  <span>·</span>
                  <span className="shrink-0">{row.commit.relative}</span>
                </span>
                <span className="w-[58px] shrink-0 font-mono text-micro text-[color:var(--color-faint)]">
                  {row.commit.short}
                </span>
                <button
                  type="button"
                  aria-label="提交操作"
                  onClick={(event) => {
                    event.stopPropagation();
                    onMenu(event, row.commit.sha, row.commit);
                  }}
                  className="grid size-6 shrink-0 place-items-center rounded-[6px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
                >
                  <GitIcon name="more" className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        {current && (
          <aside className="hidden w-[304px] shrink-0 flex-col overflow-y-auto border-l border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-3.5 md:flex">
            <div className="text-micro font-medium uppercase tracking-wide text-[color:var(--color-faint)]">
              提交
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 font-mono text-meta text-[color:var(--color-ink)]">
              {current.short}
              <button
                type="button"
                onClick={() => onCopy(current.sha, "已复制提交 ID")}
                aria-label="复制提交 ID"
                className="grid size-5 place-items-center rounded-[6px] text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
              >
                <GitIcon name="copy" className="size-3" />
              </button>
            </div>
            <h3 className="mt-2 text-title font-medium leading-5 text-[color:var(--color-ink)]">
              {current.subject}
            </h3>
            <dl className="mt-3 grid grid-cols-[44px_1fr] gap-x-2 gap-y-1.5 text-ui">
              <dt className="text-[color:var(--color-faint)]">作者</dt>
              <dd className="m-0 flex items-center gap-1.5 text-[color:var(--color-ink)]">
                <span className="grid size-4 place-items-center rounded-full bg-[color:var(--color-bubble)] text-micro font-medium text-[color:var(--color-muted)]">
                  {current.author.slice(0, 1).toUpperCase()}
                </span>
                {current.author}
              </dd>
              <dt className="text-[color:var(--color-faint)]">时间</dt>
              <dd className="m-0 text-[color:var(--color-ink)]">{current.relative}</dd>
              <dt className="text-[color:var(--color-faint)]">父提交</dt>
              <dd className="m-0 truncate font-mono text-meta text-[color:var(--color-ink)]">
                {current.parents[0]?.slice(0, 7) || "—"}
              </dd>
              <dt className="text-[color:var(--color-faint)]">引用</dt>
              <dd className="m-0 flex flex-wrap gap-1">
                {current.refs.length > 0
                  ? current.refs.map((ref) => <RefPill key={ref} text={ref} />)
                  : <span className="text-[color:var(--color-faint)]">—</span>}
              </dd>
            </dl>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void Promise.resolve(onRun("branch_checkout_detached", { sha: current.sha })).then(refresh);
                }}
                className="h-8 rounded-[8px] bg-[color:var(--color-accent-strong)] px-3 text-ui font-medium text-[color:var(--color-accent-ink)] transition-colors hover:bg-[color:var(--color-accent-strong-hover)]"
              >
                签出
              </button>
              <button
                type="button"
                onClick={() => onBranch(current.sha)}
                className="h-8 rounded-[8px] border border-[color:var(--color-edge-2)] px-3 text-ui text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
              >
                创建分支
              </button>
              <button
                type="button"
                onClick={() => {
                  void Promise.resolve(onRun("cherry_pick", { sha: current.sha })).then(refresh);
                }}
                className="h-8 rounded-[8px] border border-[color:var(--color-edge-2)] px-3 text-ui text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
              >
                挑拣
              </button>
            </div>
            <div className="mt-3 border-t border-[color:var(--color-edge)] pt-2.5">
              <div className="flex items-center gap-1.5">
                <span className="text-micro font-medium uppercase tracking-wide text-[color:var(--color-faint)]">
                  更改的文件
                </span>
                {detail.data && (
                  <span className="font-mono text-micro text-[color:var(--color-faint)]">
                    {detail.data.files.length} · +{detail.data.total_additions} −
                    {detail.data.total_deletions}
                  </span>
                )}
              </div>

              {detail.loading && !detail.data && (
                <div className="mt-1.5 space-y-1">
                  {[0, 1, 2].map((item) => (
                    <div key={item} className="bl-skeleton h-7" />
                  ))}
                </div>
              )}
              {detail.error && (
                <p className="mt-1.5 text-meta text-[color:var(--color-danger)]">{detail.error}</p>
              )}
              {detail.data && detail.data.files.length === 0 && (
                <p className="mt-1.5 text-meta text-[color:var(--color-muted)]">
                  这个提交没有文件改动。
                </p>
              )}
              {detail.data && detail.data.files.length > 0 && (
                <div className="mt-1.5 overflow-hidden rounded-[10px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)]">
                  {detail.data.files.map((file) => {
                    const open = openFile === file.path;
                    const index = file.path.lastIndexOf("/");
                    const name = index >= 0 ? file.path.slice(index + 1) : file.path;
                    const dir = index >= 0 ? file.path.slice(0, index) : "";
                    return (
                      <div
                        key={file.path}
                        className="border-t border-[color:var(--color-edge)] first:border-t-0"
                      >
                        <button
                          type="button"
                          onClick={() => setOpenFile(open ? null : file.path)}
                          aria-expanded={open}
                          title={file.path}
                          className="flex h-8 w-full items-center gap-1.5 px-1.5 text-left transition-colors hover:bg-[color:var(--color-hover)]"
                        >
                          <span
                            className={cn(
                              "grid size-4 shrink-0 place-items-center rounded-[4px] font-mono text-micro font-semibold",
                              commitStatusTone(file.status),
                            )}
                          >
                            {file.status}
                          </span>
                          <FileIcon path={file.path} size={13} />
                          <span className="min-w-0 truncate text-ui text-[color:var(--color-ink)]">
                            {name}
                          </span>
                          {dir && (
                            <span className="min-w-0 flex-1 truncate font-mono text-meta text-[color:var(--color-faint)]">
                              {dir}
                            </span>
                          )}
                          <span className="ml-auto flex shrink-0 items-center gap-1">
                            {file.binary ? (
                              <span className="text-micro text-[color:var(--color-faint)]">二进制</span>
                            ) : (
                              <>
                                <span className="font-mono text-micro tabular-nums text-[color:var(--color-success)]">
                                  +{file.additions ?? 0}
                                </span>
                                <span className="font-mono text-micro tabular-nums text-[color:var(--color-danger)]">
                                  −{file.deletions ?? 0}
                                </span>
                              </>
                            )}
                          </span>
                        </button>
                        {open && (
                          <div className="border-t border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-2">
                            {fileDiff.loading && (
                              <div className="bl-skeleton h-12" />
                            )}
                            {fileDiff.error && (
                              <p className="text-meta text-[color:var(--color-danger)]">
                                {fileDiff.error}
                              </p>
                            )}
                            {!fileDiff.loading && !fileDiff.error && fileDiff.data && (
                              <>
                                <DiffText diff={fileDiff.data.diff} maxHeight={360} />
                                {fileDiff.data.truncated && (
                                  <p className="mt-1 text-micro text-[color:var(--color-faint)]">
                                    diff 已截断。
                                  </p>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
