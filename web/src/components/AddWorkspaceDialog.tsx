import { useEffect, useState } from "react";
import { ChevronLeft, FolderGit2, Loader2 } from "lucide-react";

import { Button } from "./ui/button";
import { FolderIcon } from "./FileIcon";
import { cn } from "../lib/utils";

/**
 * 添加工作区：先在本机目录树里选仓库，再调用 /api/projects 完成初始化。
 * 目录浏览只在本机可用（后端限制 loopback），避免把文件系统暴露给局域网。
 */

interface DirEntry {
  name: string;
  path: string;
  is_git: boolean;
}

interface DirListing {
  path: string;
  parent: string | null;
  is_git?: boolean;
  entries: DirEntry[];
}

export interface AddedProject {
  path: string;
  name: string;
  data_dir: string;
  created?: boolean;
}

export function AddWorkspaceDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (project: AddedProject) => void;
}) {
  const [path, setPath] = useState("");
  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browse = async (next: string) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/fs?path=${encodeURIComponent(next)}`);
      const payload = (await response.json()) as DirListing & { detail?: string; error?: string };
      if (!response.ok) {
        throw new Error(payload.detail || payload.error || "无法读取目录");
      }
      setListing(payload);
      setPath(payload.path ?? next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void browse("");
  }, []);

  const submit = async () => {
    const target = (listing?.path || path).trim();
    if (!target) {
      setError("请选择仓库目录");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: target }),
      });
      const payload = (await response.json()) as {
        project?: AddedProject;
        detail?: string;
        error?: string;
      };
      if (!response.ok || !payload.project) {
        throw new Error(payload.detail || payload.error || "添加工作区失败");
      }
      onAdded(payload.project);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/35 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="添加工作区"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="bl-popover flex w-full max-w-[560px] flex-col p-4">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-title font-semibold text-[color:var(--color-ink)]">添加工作区</h2>
            <p className="mt-0.5 text-meta text-[color:var(--color-muted)]">
              选择一个本地 Git 仓库，BitLink 会为它创建独立的数据目录。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="grid size-7 shrink-0 place-items-center rounded-[6px] text-lg leading-none text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
          >
            ×
          </button>
        </div>

        <div className="mt-3 flex items-center gap-1.5">
          <button
            type="button"
            aria-label="上一级"
            disabled={!listing?.parent}
            onClick={() => listing?.parent && void browse(listing.parent)}
            className="grid size-7 shrink-0 place-items-center rounded-[6px] text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)] disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronLeft className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
          <input
            value={path}
            onChange={(event) => setPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void browse(path);
            }}
            placeholder="D:\path\to\repo"
            aria-label="仓库路径"
            className="h-8 min-w-0 flex-1 rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-surface)] px-2 font-mono text-meta text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)] focus:border-[color:var(--color-accent)]"
          />
          <Button variant="default" onClick={() => void browse(path)} disabled={loading}>
            前往
          </Button>
        </div>

        <div className="mt-2 flex min-h-[220px] flex-col overflow-hidden rounded-[10px] border border-[color:var(--color-edge)]">
          <div className="flex h-7 shrink-0 items-center gap-2 border-b border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-2 text-micro text-[color:var(--color-faint)]">
            <span className="truncate">{listing?.path || "选择磁盘"}</span>
            {listing?.is_git && (
              <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full bg-[color:var(--color-success-tint)] px-1.5 text-micro text-[color:var(--color-success)]">
                <FolderGit2 className="size-3" strokeWidth={2} aria-hidden />
                Git 仓库
              </span>
            )}
            {loading && <Loader2 className="ml-auto size-3.5 shrink-0 animate-spin" aria-label="加载中" />}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {(listing?.entries ?? []).map((entry) => (
              <button
                key={entry.path}
                type="button"
                onClick={() => void browse(entry.path)}
                title={entry.path}
                className={cn(
                  "flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-ui text-[color:var(--color-muted)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
                )}
              >
                {entry.is_git ? (
                  <FolderGit2 className="size-4 shrink-0 text-[color:var(--color-accent)]" strokeWidth={1.8} aria-hidden />
                ) : (
                  <FolderIcon size={16} />
                )}
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entry.is_git && <span className="shrink-0 text-micro text-[color:var(--color-faint)]">Git</span>}
              </button>
            ))}
            {!loading && listing && listing.entries.length === 0 && (
              <p className="px-2 py-6 text-center text-meta text-[color:var(--color-faint)]">这个目录下没有子目录</p>
            )}
          </div>
        </div>

        {error && (
          <p className="mt-2 rounded-[8px] bg-[color:var(--color-danger-tint)] px-2.5 py-1.5 text-meta text-[color:var(--color-danger)]">
            {error}
          </p>
        )}

        <div className="mt-3 flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={submitting || loading}>
            {submitting ? "添加中…" : "添加工作区"}
          </Button>
        </div>
      </div>
    </div>
  );
}
