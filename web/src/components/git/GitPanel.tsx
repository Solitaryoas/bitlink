import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import type { ProjectEntry } from "../../lib/api";
import {
  runGitAction,
  useGitDiff,
  useGitStatus,
  type GitChange,
  type GitRemote,
  type GitStatusPayload,
} from "../../lib/git";
import { cn } from "../../lib/utils";
import { ConfirmDialog, OutputDialog, PromptDialog } from "./dialogs";
import { DiffText } from "./DiffText";
import { GraphOverlay, LaneCell, layoutGraph } from "./GraphView";
import { GitIcon, type GitIconName } from "./icons";
import {
  ContextMenu,
  menuAnchor,
  menuItem,
  menuSeparator,
  type MenuAnchor,
  type MenuEntry,
} from "./Menu";

type OpenFile = { path: string; staged: boolean | null } | null;

interface PromptState {
  title: string;
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  submitLabel?: string;
  onSubmit: (value: string) => void;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
}

interface ChangeState {
  indexCode: string;
  worktreeCode: string;
  conflict: boolean;
  untracked: boolean;
  staged: boolean;
  unstaged: boolean;
}

function changeState(change: GitChange): ChangeState {
  const indexCode = change.index_code ?? change.code?.[0] ?? " ";
  const worktreeCode = change.worktree_code ?? change.code?.[1] ?? " ";
  const conflict = change.conflict ?? false;
  const untracked = change.untracked;
  return {
    indexCode,
    worktreeCode,
    conflict,
    untracked,
    staged:
      change.staged ??
      (!conflict && !untracked && indexCode !== " " && indexCode !== "?"),
    unstaged:
      change.unstaged ??
      (!conflict && !untracked && worktreeCode !== " " && worktreeCode !== "?"),
  };
}

function statusLetter(change: GitChange) {
  if (change.conflict) return "!";
  if (change.untracked) return "U";
  const indexCode = change.index_code ?? change.code?.[0] ?? " ";
  if (indexCode !== " " && indexCode !== "?") return indexCode;
  const worktreeCode = change.worktree_code ?? change.code?.[1] ?? "M";
  return worktreeCode === " " || worktreeCode === "?" ? "M" : worktreeCode;
}

function statusTone(change: GitChange) {
  if (change.conflict) return "bg-rose-500/10 text-rose-600 dark:text-rose-300";
  if (change.untracked) return "bg-[color:var(--color-hover)] text-[color:var(--color-muted)]";
  const code = statusLetter(change);
  if (code === "A") return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  if (code === "D") return "bg-rose-500/10 text-rose-600 dark:text-rose-300";
  if (code === "R") return "bg-violet-500/10 text-violet-600 dark:text-violet-300";
  return "bg-amber-500/12 text-amber-700 dark:text-amber-300";
}

function fileIconTone(path: string) {
  if (path.endsWith(".ts") || path.endsWith(".tsx")) return "text-[#3d7dc4] dark:text-[#7fb3f0]";
  if (path.endsWith(".py")) return "text-[#b9912c] dark:text-[#d9b463]";
  if (path.endsWith(".css")) return "text-[#9663c9] dark:text-[#c1a0f0]";
  if (path.endsWith(".html")) return "text-[color:var(--color-accent)]";
  if (path.endsWith(".json")) return "text-[#a99b32] dark:text-[#c9bd58]";
  return "text-[color:var(--color-faint)]";
}

function splitPath(change: GitChange) {
  const path = change.path;
  const index = path.lastIndexOf("/");
  return {
    name: index >= 0 ? path.slice(index + 1) : path,
    dir: index >= 0 ? path.slice(0, index) : "",
  };
}

function fileCounts(change: GitChange, staged: boolean) {
  if (change.untracked) return null;
  const added = staged
    ? change.staged_additions ?? change.additions
    : change.worktree_additions ?? change.additions;
  const deleted = staged
    ? change.staged_deletions ?? change.deletions
    : change.worktree_deletions ?? change.deletions;
  return { added, deleted };
}

function commitWebUrl(remotes: GitRemote[] | undefined, sha: string) {
  if (!remotes || remotes.length === 0) return null;
  const remote = remotes.find((item) => item.name === "origin") ?? remotes[0];
  let url = remote.url;
  if (!url) return null;
  if (url.startsWith("git@")) {
    url = `https://${url.slice(4).replace(":", "/")}`;
  }
  url = url.replace(/\.git$/, "").replace(/\/$/, "");
  if (url.includes("gitlab")) return `${url}/-/commit/${sha}`;
  if (url.includes("github") || url.includes("gitee") || url.includes("bitbucket")) {
    return `${url}/commit/${sha}`;
  }
  return null;
}

const ACTION_NOTICE: Record<string, string> = {
  stage: "已暂存",
  unstage: "已取消暂存",
  discard: "已丢弃更改",
  commit: "已提交",
  branch_create: "已创建分支",
  branch_checkout: "已签出",
  branch_checkout_detached: "已签出（分离）",
  branch_delete: "已删除分支",
  branch_rename: "已重命名分支",
  fetch: "已抓取",
  pull: "已拉取",
  push: "已推送",
  stash_push: "已存储",
  stash_pop: "已弹出存储",
  stash_apply: "已应用存储",
  stash_drop: "已删除存储",
  tag_create: "已创建标记",
  tag_delete: "已删除标记",
  cherry_pick: "已挑拣",
  resolve_ours: "已保留当前版本",
  resolve_theirs: "已保留传入版本",
  resolve_mark: "已标记解决",
  merge_continue: "已继续合并",
  merge_abort: "已中止合并",
  rebase_continue: "已继续变基",
  rebase_skip: "已跳过当前提交",
  rebase_abort: "已中止变基",
  cherry_pick_continue: "已继续挑拣",
  cherry_pick_abort: "已中止挑拣",
  revert_abort: "已中止回滚",
};

export function GitPanel({ project, target }: { project: ProjectEntry; target: string }) {
  const { data, loading, error, refresh } = useGitStatus(project, target);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [openFile, setOpenFile] = useState<OpenFile>(null);
  const diff = useGitDiff(
    project,
    target,
    openFile?.path ?? null,
    openFile !== null,
    openFile?.staged ?? null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [outputOpen, setOutputOpen] = useState(false);
  const [lastOutput, setLastOutput] = useState<{
    argv: string[];
    stdout: string;
    stderr: string;
  } | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [graphOpen, setGraphOpen] = useState(false);
  const [graphSha, setGraphSha] = useState<string | null>(null);

  const commitRef = useRef<HTMLTextAreaElement>(null);
  const noticeTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimer.current != null) window.clearTimeout(noticeTimer.current);
    };
  }, []);

  const showNotice = (text: string) => {
    setNotice(text);
    if (noticeTimer.current != null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 2800);
  };

  const run = async (action: string, payload: Record<string, unknown> = {}) => {
    setBusy(action);
    setActionError(null);
    setLastError(null);
    try {
      const result = await runGitAction(project, target, action, payload);
      setLastOutput(result.output);
      refresh();
      const text = ACTION_NOTICE[action];
      if (text) showNotice(text);
      return result;
    } catch (exc) {
      const text = exc instanceof Error ? exc.message : String(exc);
      setActionError(text);
      setLastError(text);
      setLastOutput(null);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const copy = async (text: string, label: string) => {
    if (!text) return;
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      showNotice(label);
    } catch {
      showNotice("当前环境不支持剪贴板");
    }
  };

  const changes = data?.changes ?? [];
  const conflicts = useMemo(() => changes.filter((item) => changeState(item).conflict), [changes]);
  const staged = useMemo(
    () => changes.filter((item) => changeState(item).staged && !changeState(item).conflict),
    [changes],
  );
  const unstaged = useMemo(
    () => changes.filter((item) => changeState(item).unstaged && !changeState(item).conflict),
    [changes],
  );
  const untracked = useMemo(() => changes.filter((item) => item.untracked), [changes]);

  const graphRows = useMemo(() => {
    const commits = (data?.commits ?? []).map((commit) => ({
      sha: commit.sha,
      short: commit.sha,
      parents: commit.parents ?? [],
      author: commit.author,
      iso: "",
      relative: commit.when,
      refs: commit.refs ?? [],
      subject: commit.subject,
    }));
    return layoutGraph(commits).slice(0, 4);
  }, [data?.commits]);

  const toggleGroup = (key: string) => {
    setCollapsed((current) => ({ ...current, [key]: !current[key] }));
  };

  const promptBranch = (start?: string) => {
    setPrompt({
      title: "创建分支",
      label: start ? `从 ${start.slice(0, 7)} 创建并签出` : "从当前 HEAD 创建并签出",
      placeholder: "feat/my-branch",
      submitLabel: "创建",
      onSubmit: (name) => {
        void run("branch_create", { name, start: start ?? undefined });
      },
    });
  };

  const promptTag = (sha?: string) => {
    setPrompt({
      title: "创建标记",
      label: sha ? `标记提交 ${sha.slice(0, 7)}` : "标记当前 HEAD",
      placeholder: "v0.4.0",
      submitLabel: "创建",
      onSubmit: (name) => {
        void run("tag_create", { name, sha: sha ?? undefined });
      },
    });
  };

  const promptRenameBranch = () => {
    if (!data?.branch) return;
    setPrompt({
      title: "重命名当前分支",
      label: `原分支 ${data.branch}`,
      defaultValue: data.branch,
      submitLabel: "重命名",
      onSubmit: (name) => {
        void run("branch_rename", { old: data.branch, name });
      },
    });
  };

  const promptCompare = (targetRef: string) => {
    setPrompt({
      title: "相较于…",
      label: `比较基准与 ${targetRef.slice(0, 7)} 的差异（merge-base）`,
      placeholder: "main 或提交 ID",
      submitLabel: "比较",
      onSubmit: (base) => {
        void run("compare", { base, target: targetRef, mode: "three" }).then((result) => {
          if (result) setOutputOpen(true);
        });
      },
    });
  };

  const discardPaths = (paths: string[], label: string) => {
    if (paths.length === 0) return;
    setConfirm({
      title: "丢弃更改",
      message: `将丢弃 ${label} 的未暂存内容；未跟踪文件会被删除。此操作不可撤销。`,
      confirmLabel: "丢弃",
      danger: true,
      onConfirm: () => {
        void run("discard", { paths, confirm: true });
      },
    });
  };

  const confirmCherryPick = (sha: string) => {
    setConfirm({
      title: "挑拣提交",
      message: `把 ${sha.slice(0, 7)} 应用到当前分支。若产生冲突，面板会进入冲突状态。`,
      confirmLabel: "挑拣",
      onConfirm: () => {
        void run("cherry_pick", { sha });
      },
    });
  };

  const confirmForcePush = () => {
    setConfirm({
      title: "强制推送",
      message: "将使用 --force-with-lease 覆盖远端分支。确认远端没有被其他人更新。",
      confirmLabel: "强制推送",
      danger: true,
      onConfirm: () => {
        void run("push", { force: true, confirm: true, set_upstream: !data?.upstream });
      },
    });
  };

  const checkoutBranches = (): MenuEntry[] => {
    const branches = (data?.branches ?? []).filter((name) => name !== data?.branch);
    if (branches.length === 0) {
      return [menuItem("no-branch", "（没有其他分支）", { disabled: true })];
    }
    return branches.map((name) =>
      menuItem(`checkout:${name}`, name, {
        icon: "branch",
        onSelect: () => {
          void run("branch_checkout", { name });
        },
      }),
    );
  };

  const deleteBranchItems = (): MenuEntry[] => {
    const branches = (data?.branches ?? []).filter((name) => name !== data?.branch);
    if (branches.length === 0) {
      return [menuItem("no-delete", "（没有可删除的分支）", { disabled: true })];
    }
    return branches.map((name) =>
      menuItem(`delete:${name}`, name, {
        icon: "x",
        danger: true,
        onSelect: () => {
          setConfirm({
            title: "删除分支",
            message: `删除本地分支 ${name}？未合并的提交会保留在 reflog 中，但分支入口会消失。`,
            confirmLabel: "删除",
            danger: true,
            onConfirm: () => {
              void run("branch_delete", { name });
            },
          });
        },
      }),
    );
  };

  const openBranchMenu = (event: ReactMouseEvent) => {
    const items: MenuEntry[] = [
      menuItem("pull", "拉取", {
        icon: "arrow-down",
        onSelect: () => {
          void run("pull");
        },
      }),
      menuItem("push", "推送", {
        icon: "arrow-up",
        onSelect: () => {
          void run("push", { set_upstream: !data?.upstream });
        },
      }),
      menuItem("clone", "复制仓库地址", {
        icon: "external",
        disabled: !data?.remotes?.length,
        onSelect: () => {
          const url = data?.remotes?.[0]?.url;
          if (url) void copy(url, "已复制仓库地址");
        },
      }),
      menuItem("checkout", "签出到…", { icon: "branch", children: checkoutBranches() }),
      menuItem("fetch", "抓取", {
        icon: "cloud",
        onSelect: () => {
          void run("fetch");
        },
      }),
      menuSeparator(),
      menuItem("commit-group", "提交", {
        icon: "commit",
        children: [
          menuItem("commit-focus", "写提交信息", { icon: "commit", onSelect: () => commitRef.current?.focus() }),
          menuItem("commit-amend", "修正上次提交", { icon: "check", onSelect: () => setAmend(true) }),
        ],
      }),
      menuItem("changes-group", "更改", {
        icon: "file",
        children: [
          menuItem("stage-all", "暂存全部", { icon: "plus", onSelect: () => void run("stage", { all: true }) }),
          menuItem("unstage-all", "取消暂存全部", {
            icon: "minus",
            onSelect: () => void run("unstage", { all: true }),
          }),
          menuItem("discard-all", "丢弃未暂存更改…", {
            icon: "undo",
            danger: true,
            disabled: unstaged.length + untracked.length === 0,
            onSelect: () =>
              discardPaths(
                [...unstaged, ...untracked].map((item) => item.path),
                "所有未暂存文件",
              ),
          }),
        ],
      }),
      menuItem("sync-group", "拉取，推送", {
        icon: "refresh",
        children: [
          menuItem("sync-pull", "拉取", { icon: "arrow-down", onSelect: () => void run("pull") }),
          menuItem("sync-push", "推送", { icon: "arrow-up", onSelect: () => void run("push", { set_upstream: !data?.upstream }) }),
          menuItem("sync-both", "拉取后推送", {
            icon: "refresh",
            onSelect: () => {
              void run("pull").then((result) => {
                if (result) void run("push", { set_upstream: !result.status?.upstream });
              });
            },
          }),
        ],
      }),
      menuItem("branch-group", "分支", {
        icon: "branch",
        children: [
          menuItem("branch-create", "创建分支…", { icon: "plus", onSelect: () => promptBranch() }),
          menuItem("branch-rename", "重命名当前分支…", { icon: "split", onSelect: promptRenameBranch }),
          menuItem("branch-delete", "删除分支", { icon: "x", children: deleteBranchItems() }),
        ],
      }),
      menuItem("remote-group", "远程", {
        icon: "cloud",
        children: [
          menuItem("remote-fetch", "抓取全部", { icon: "cloud", onSelect: () => void run("fetch") }),
          menuItem("remote-copy", "复制仓库地址", {
            icon: "copy",
            disabled: !data?.remotes?.length,
            onSelect: () => {
              const url = data?.remotes?.[0]?.url;
              if (url) void copy(url, "已复制仓库地址");
            },
          }),
          menuItem("remote-force-push", "强制推送…", { icon: "warning", danger: true, onSelect: confirmForcePush }),
        ],
      }),
      menuItem("stash-group", "存储", {
        icon: "stash",
        children: [
          menuItem("stash-push", "存储更改…", {
            icon: "stash",
            onSelect: () =>
              setPrompt({
                title: "存储更改",
                label: "包含未跟踪文件；恢复时用「弹出最近存储」",
                placeholder: "临时说明（可留空）",
                submitLabel: "存储",
                onSubmit: (text) => {
                  void run("stash_push", { message: text });
                },
              }),
          }),
          menuItem("stash-pop", "弹出最近存储", {
            icon: "arrow-down",
            onSelect: () => void run("stash_pop", { index: 0 }),
          }),
          menuItem("stash-apply", "应用最近存储", {
            icon: "check",
            onSelect: () => void run("stash_apply", { index: 0 }),
          }),
          menuItem("stash-drop", "删除最近存储", {
            icon: "x",
            danger: true,
            onSelect: () => void run("stash_drop", { index: 0 }),
          }),
          menuItem("stash-list", "查看存储列表", {
            icon: "file",
            onSelect: () => {
              void run("stash_list").then((result) => {
                if (result) setOutputOpen(true);
              });
            },
          }),
        ],
      }),
      menuItem("tag-group", "标记", {
        icon: "tag",
        children: [
          menuItem("tag-create", "创建标记…", { icon: "plus", onSelect: () => promptTag() }),
          menuItem(
            "tag-delete",
            "删除标记",
            {
              icon: "x",
              children:
                (data?.tags ?? []).length > 0
                  ? (data?.tags ?? []).map((name) =>
                      menuItem(`tag-del:${name}`, name, {
                        icon: "tag",
                        danger: true,
                        onSelect: () => {
                          void run("tag_delete", { name });
                        },
                      }),
                    )
                  : [menuItem("no-tag", "（没有标记）", { disabled: true })],
            },
          ),
        ],
      }),
      menuSeparator(),
      menuItem("output", "显示 Git 输出", {
        icon: "terminal",
        onSelect: () => setOutputOpen(true),
      }),
    ];
    setMenu(menuAnchor(event, items));
  };

  const openCommitMenu = (event: ReactMouseEvent, sha: string, subject: string) => {
    const remoteUrl = commitWebUrl(data?.remotes, sha);
    const upstream = data?.upstream ?? "";
    const items: MenuEntry[] = [
      menuItem("open", "打开更改", {
        icon: "file",
        onSelect: () => {
          setGraphSha(sha);
          setGraphOpen(true);
        },
      }),
      menuItem("github", "在 GitHub 上打开", {
        icon: "external",
        disabled: !remoteUrl,
        onSelect: () => {
          if (remoteUrl) window.open(remoteUrl, "_blank", "noopener");
        },
      }),
      menuSeparator(),
      menuItem("checkout", "签出", {
        icon: "check",
        onSelect: () => void run("branch_checkout_detached", { sha }),
      }),
      menuItem("checkout-detached", "签出（已分离）", {
        icon: "commit",
        onSelect: () => void run("branch_checkout_detached", { sha }),
      }),
      menuSeparator(),
      menuItem("branch", "创建分支…", { icon: "branch", onSelect: () => promptBranch(sha) }),
      menuItem("branch-delete", "删除分支", { icon: "x", children: deleteBranchItems() }),
      menuItem("tag", "创建标记…", { icon: "tag", onSelect: () => promptTag(sha) }),
      menuSeparator(),
      menuItem("cherry-pick", "挑拣", { icon: "copy", onSelect: () => confirmCherryPick(sha) }),
      menuItem("compare-remote", "与远程比较", {
        icon: "cloud",
        disabled: !upstream,
        onSelect: () => {
          void run("compare", { base: upstream, target: sha, mode: "two" }).then((result) => {
            if (result) setOutputOpen(true);
          });
        },
      }),
      menuItem("compare-base", "与合并基础比较", {
        icon: "merge",
        disabled: !upstream,
        onSelect: () => {
          void run("compare", { base: upstream, target: sha, mode: "three" }).then((result) => {
            if (result) setOutputOpen(true);
          });
        },
      }),
      menuItem("compare-since", "相较于…", { icon: "split", onSelect: () => promptCompare(sha) }),
      menuSeparator(),
      menuItem("copy-id", "复制提交 ID", {
        icon: "copy",
        hint: sha.slice(0, 7),
        onSelect: () => void copy(sha, "已复制提交 ID"),
      }),
      menuItem("copy-message", "复制提交消息", {
        icon: "copy",
        onSelect: () => void copy(subject, "已复制提交消息"),
      }),
    ];
    setMenu(menuAnchor(event, items));
  };

  const submitCommit = async () => {
    if (!data || !message.trim() || changes.length === 0 || data.operation || data.detached) return;
    const result = await run("commit", {
      message,
      amend,
      stage_all: staged.length === 0,
    });
    if (result) {
      setMessage("");
      setAmend(false);
    }
  };

  const commitDisabled =
    !data ||
    !message.trim() ||
    changes.length === 0 ||
    Boolean(data.operation) ||
    Boolean(data.detached) ||
    busy !== null;

  const renderFile = (change: GitChange, groupKey: "conflict" | "staged" | "changes" | "untracked") => {
    const state = changeState(change);
    const { name, dir } = splitPath(change);
    const stagedFlag = groupKey === "staged" ? true : groupKey === "changes" ? false : null;
    const expanded = openFile?.path === change.path && openFile.staged === stagedFlag;
    const counts = fileCounts(change, groupKey === "staged");
    const toggle = () => {
      setOpenFile(expanded ? null : { path: change.path, staged: stagedFlag });
    };

    const conflictMenu = (event: ReactMouseEvent) => {
      setMenu(
        menuAnchor(event, [
          menuItem("ours", "保留当前版本", {
            icon: "check",
            onSelect: () => void run("resolve_ours", { paths: [change.path] }),
          }),
          menuItem("theirs", "保留传入版本", {
            icon: "arrow-down",
            onSelect: () => void run("resolve_theirs", { paths: [change.path] }),
          }),
          menuItem("mark", "标记已解决", {
            icon: "check",
            onSelect: () => void run("resolve_mark", { paths: [change.path] }),
          }),
          menuSeparator(),
          menuItem("diff", "查看冲突 diff", { icon: "file", onSelect: toggle }),
        ]),
      );
    };

    return (
      <div key={`${groupKey}:${change.path}`} className="border-t border-[color:var(--color-edge)] first:border-t-0">
        <div
          className={cn(
            "group flex h-7 items-center gap-1.5 px-1.5 transition-colors hover:bg-[color:var(--color-hover)]",
            state.conflict && "bg-amber-500/[0.07]",
          )}
        >
          <button type="button" onClick={toggle} className="flex min-w-0 flex-1 items-center gap-1.5 text-left" title={change.display_path ?? change.path}>
            <span
              className={cn(
                "grid size-[15px] shrink-0 place-items-center rounded-[3px] font-mono text-[9px] font-bold",
                statusTone(change),
              )}
            >
              {statusLetter(change)}
            </span>
            <GitIcon name="file" className={cn("size-3.5", fileIconTone(change.path))} />
            <span className="min-w-0 truncate text-[11px] text-[color:var(--color-ink)]">{name}</span>
            {dir && (
              <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-[color:var(--color-faint)]">
                {dir}
              </span>
            )}
          </button>

          {counts ? (
            <span className="flex shrink-0 items-center gap-1 group-hover:hidden">
              <span className="font-mono text-[9.5px] tabular-nums text-emerald-600 dark:text-emerald-400">
                +{counts.added ?? "?"}
              </span>
              <span className="font-mono text-[9.5px] tabular-nums text-rose-600 dark:text-rose-400">
                −{counts.deleted ?? "?"}
              </span>
            </span>
          ) : (
            <span className="shrink-0 text-[9.5px] text-[color:var(--color-faint)] group-hover:hidden">新文件</span>
          )}

          <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
            {groupKey === "conflict" ? (
              <IconButton label="冲突处理" onClick={conflictMenu} icon="more" />
            ) : null}
            {groupKey === "conflict" ? null : (
              <>
                <IconButton
                  label="查看 diff"
                  onClick={toggle}
                  icon="eye"
                />
                {groupKey === "staged" ? (
                  <IconButton
                    label="取消暂存"
                    onClick={() => void run("unstage", { paths: [change.path] })}
                    icon="minus"
                  />
                ) : (
                  <IconButton
                    label="暂存"
                    onClick={() => void run("stage", { paths: [change.path] })}
                    icon="plus"
                  />
                )}
                {(groupKey === "changes" || groupKey === "untracked") && (
                  <IconButton
                    label="丢弃更改"
                    onClick={() => discardPaths([change.path], change.path)}
                    icon="undo"
                    danger
                  />
                )}
              </>
            )}
          </span>
        </div>

        {expanded && (
          <div className="border-t border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] p-2">
            {diff.loading && (
              <p className="text-[11px] text-[color:var(--color-muted)]">读取 diff…</p>
            )}
            {diff.error && (
              <p className="text-[11px] text-rose-600 dark:text-rose-300">{diff.error}</p>
            )}
            {!diff.loading && !diff.error && diff.data && (
              <DiffText diff={diff.data.diff} maxHeight={320} />
            )}
            {!diff.loading && !diff.error && !diff.data && (
              <p className="text-[11px] text-[color:var(--color-faint)]">没有可展示的 diff。</p>
            )}
            {diff.data?.truncated && (
              <p className="mt-1 text-[10px] text-[color:var(--color-faint)]">diff 已截断。</p>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderGroup = (
    key: "conflict" | "staged" | "changes" | "untracked",
    label: string,
    items: GitChange[],
    action?: ReactNode,
  ) => {
    if (items.length === 0) return null;
    const isCollapsed = collapsed[key];
    return (
      <section key={key} className="shrink-0">
        <div className="flex h-6 items-center gap-1 text-[11px] font-semibold text-[color:var(--color-muted)]">
          <button
            type="button"
            onClick={() => toggleGroup(key)}
            aria-expanded={!isCollapsed}
            className="flex min-w-0 items-center gap-1 rounded-[4px] px-0.5 hover:text-[color:var(--color-ink)]"
          >
            <GitIcon name={isCollapsed ? "chevron-right" : "chevron-down"} className="size-3" />
            <span>{label}</span>
            <span className="font-medium tabular-nums text-[color:var(--color-faint)]">{items.length}</span>
          </button>
          <span className="flex-1" />
          {action}
        </div>
        {!isCollapsed && (
          <div className="overflow-hidden rounded-[8px] border border-[color:var(--color-edge)]">
            {items.map((change) => renderFile(change, key))}
          </div>
        )}
      </section>
    );
  };

  const detached = Boolean(data?.detached);
  const operation = data?.operation ?? null;
  const hasRemote = Boolean(data?.remotes && data.remotes.length > 0);
  const canPublish = Boolean(data && data.head && !detached && !data.upstream);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {(error || actionError) && (
          <p className="rounded-[8px] bg-rose-500/10 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-300">
            {actionError || error}
          </p>
        )}
        {notice && (
          <p className="rounded-[8px] bg-emerald-500/10 px-3 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
            {notice}
          </p>
        )}

        {loading && !data && (
          <div className="space-y-1.5">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="h-7 animate-pulse rounded-[6px] bg-[color:var(--color-panel-2)]" />
            ))}
          </div>
        )}

        {data && (
          <>
            {canPublish && (
              <button
                type="button"
                disabled={!hasRemote || busy !== null}
                onClick={() => void run("push", { set_upstream: true })}
                title={hasRemote ? "推送并设置 upstream" : "还没有配置远端"}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-[6px] bg-[color:var(--color-accent)] text-[12px] font-semibold text-[color:var(--color-accent-ink)] hover:bg-[color:var(--color-accent-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <GitIcon name="cloud-up" className="size-3.5" />
                发布分支
                <span className="font-mono text-[10px] font-medium opacity-85">{data.branch}</span>
              </button>
            )}

            <div className="flex h-7 items-center gap-1">
              <GitIcon name="branch" className="size-3.5 text-[color:var(--color-muted)]" />
              <span
                className="min-w-0 max-w-[150px] truncate font-mono text-[11px] font-medium text-[color:var(--color-ink)]"
                title={data.branch}
              >
                {data.branch}
              </span>
              {!detached && (data.ahead ?? 0) > 0 && (
                <span className="flex items-center gap-0.5 font-mono text-[10px] text-[color:var(--color-faint)]">
                  <GitIcon name="arrow-up" className="size-2.5" />
                  {data.ahead}
                </span>
              )}
              {!detached && (data.behind ?? 0) > 0 && (
                <span className="flex items-center gap-0.5 font-mono text-[10px] text-[color:var(--color-faint)]">
                  <GitIcon name="arrow-down" className="size-2.5" />
                  {data.behind}
                </span>
              )}
              {detached && <span className="rounded-full bg-violet-500/10 px-1.5 text-[9.5px] text-violet-600 dark:text-violet-300">已分离</span>}
              <span className="flex-1" />
              <IconButton
                label={data.upstream ? "推送" : "发布分支"}
                onClick={() => void run("push", { set_upstream: !data.upstream })}
                icon={data.upstream ? "cloud" : "cloud-up"}
              />
              <IconButton label="刷新" onClick={refresh} icon="refresh" className={loading ? "animate-spin" : undefined} />
              <IconButton label="提交" onClick={() => commitRef.current?.focus()} icon="check" />
              <IconButton label="更多分支操作" onClick={openBranchMenu} icon="more" />
            </div>

            {operation && (
              <div className="rounded-[8px] bg-amber-500/12 px-2.5 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                <div className="flex items-center gap-1.5">
                  <GitIcon name="split" className="size-3.5" />
                  正在{operation.label}
                  {operation.step && operation.total ? ` · ${operation.step}/${operation.total}` : ""}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {(operation.kind === "merge" || operation.kind === "rebase" || operation.kind === "cherry-pick") && (
                    <MiniButton
                      label="继续"
                      onClick={() =>
                        void run(
                          operation.kind === "merge"
                            ? "merge_continue"
                            : operation.kind === "rebase"
                              ? "rebase_continue"
                              : "cherry_pick_continue",
                        )
                      }
                    />
                  )}
                  {operation.kind === "rebase" && <MiniButton label="跳过" onClick={() => void run("rebase_skip")} />}
                  <MiniButton
                    label="中止"
                    danger
                    onClick={() =>
                      void run(
                        operation.kind === "merge"
                          ? "merge_abort"
                          : operation.kind === "rebase"
                            ? "rebase_abort"
                            : operation.kind === "cherry-pick"
                              ? "cherry_pick_abort"
                              : "revert_abort",
                      )
                    }
                  />
                </div>
              </div>
            )}

            {detached && (
              <div className="rounded-[8px] bg-violet-500/10 px-2.5 py-2 text-[10.5px] leading-4 text-violet-700 dark:text-violet-300">
                当前不在任何分支上，提交前请先签出或创建分支。
              </div>
            )}

            <div className={cn("space-y-1 rounded-[6px] border border-[color:var(--color-edge-2)] bg-[color:var(--color-panel)] px-2 pb-1 pt-1.5", detached && "opacity-70")}>
              <textarea
                ref={commitRef}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                    event.preventDefault();
                    void submitCommit();
                  }
                }}
                disabled={detached || Boolean(operation)}
                placeholder={
                  committedPlaceholder(data)
                }
                aria-label="提交信息"
                rows={3}
                className="block w-full resize-none bg-transparent text-[12px] leading-5 text-[color:var(--color-ink)] outline-none placeholder:text-[color:var(--color-faint)] disabled:cursor-not-allowed"
              />
              <div className="flex items-center justify-between text-[10px] text-[color:var(--color-faint)]">
                <label className="flex cursor-pointer items-center gap-1">
                  <input
                    type="checkbox"
                    checked={amend}
                    onChange={(event) => setAmend(event.target.checked)}
                    className="size-[11px] accent-[color:var(--color-accent-strong)]"
                  />
                  修正上次提交
                </label>
                <span>Ctrl+Enter</span>
              </div>
            </div>
            <button
              type="button"
              disabled={commitDisabled}
              onClick={() => void submitCommit()}
              aria-label="提交变更"
              className="flex h-[30px] w-full items-center justify-center gap-1.5 rounded-[6px] bg-[color:var(--color-accent-strong)] text-[12px] font-semibold text-[color:var(--color-accent-ink)] transition-colors hover:bg-[color:var(--color-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <GitIcon name="check" className="size-3.5" />
              {busy === "commit" ? "提交中…" : "提交"}
            </button>

            {changes.length === 0 && (
              <p className="rounded-[8px] border border-dashed border-[color:var(--color-edge)] px-3 py-5 text-center text-[12px] text-[color:var(--color-faint)]">
                {data.commits.length === 0
                  ? "还没有提交，暂存文件后创建第一次提交。"
                  : "工作区没有未提交的改动。"}
              </p>
            )}

            {renderGroup(
              "conflict",
              "冲突",
              conflicts,
            )}
            {renderGroup(
              "staged",
              "已暂存的更改",
              staged,
              <IconButton
                label="全部取消暂存"
                onClick={() => void run("unstage", { all: true })}
                icon="minus"
              />,
            )}
            {renderGroup(
              "changes",
              "更改",
              unstaged,
              <IconButton label="全部暂存" onClick={() => void run("stage", { all: true })} icon="plus" />,
            )}
            {renderGroup(
              "untracked",
              "未跟踪",
              untracked,
              <IconButton label="全部暂存" onClick={() => void run("stage", { all: true })} icon="plus" />,
            )}

            {data.commits.length > 0 && (
              <div className="pt-1">
                <div className="flex h-5 items-center gap-1 text-[11px] font-semibold text-[color:var(--color-muted)]">
                  <GitIcon name="commit" className="size-3.5" />
                  <span>图形</span>
                  <span className="rounded-full bg-[color:var(--color-hover)] px-1.5 text-[9.5px] font-medium text-[color:var(--color-muted)]">
                    当前分支
                  </span>
                  <span className="flex-1" />
                  <button
                    type="button"
                    onClick={() => {
                      setGraphSha(null);
                      setGraphOpen(true);
                    }}
                    className="text-[10px] font-medium text-[color:var(--color-accent-deep)] hover:underline"
                  >
                    展开
                  </button>
                </div>
                <div className="overflow-hidden rounded-[8px] border border-[color:var(--color-edge)]">
                  {graphRows.map((row) => (
                    <div
                      key={row.commit.sha}
                      className="flex h-8 items-center gap-1.5 border-t border-[color:var(--color-edge)] px-1.5 first:border-t-0 hover:bg-[color:var(--color-hover)]"
                    >
                      <LaneCell row={row} height={28} />
                      <button
                        type="button"
                        onClick={() => {
                          setGraphSha(row.commit.sha);
                          setGraphOpen(true);
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <span className="block truncate text-[11px] text-[color:var(--color-ink)]">
                          {row.commit.subject}
                        </span>
                        <span className="block truncate text-[9.5px] text-[color:var(--color-faint)]">
                          {row.commit.author} · {row.commit.relative}
                        </span>
                      </button>
                      <span className="shrink-0 font-mono text-[9.5px] text-[color:var(--color-faint)]">
                        {row.commit.short}
                      </span>
                      <IconButton
                        label="提交操作"
                        onClick={(event) => openCommitMenu(event, row.commit.sha, row.commit.subject)}
                        icon="more"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

          </>
        )}
      </div>

      {menu && <ContextMenu anchor={menu} onClose={() => setMenu(null)} />}
      {prompt && <PromptDialog {...prompt} onClose={() => setPrompt(null)} />}
      {confirm && <ConfirmDialog {...confirm} onClose={() => setConfirm(null)} />}
      {outputOpen && (
        <OutputDialog
          title="Git 输出"
          output={lastOutput}
          error={lastError}
          onClose={() => setOutputOpen(false)}
        />
      )}
      {graphOpen && (
        <GraphOverlay
          project={project}
          target={target}
          status={data}
          initialSha={graphSha}
          onClose={() => setGraphOpen(false)}
          onRun={(action, payload) => run(action, payload)}
          onMenu={(event, sha, commit) => openCommitMenu(event, sha, commit.subject)}
          onBranch={(sha) => {
            setGraphOpen(false);
            promptBranch(sha);
          }}
          onCopy={(text, label) => void copy(text, label)}
          onShowOutput={() => setOutputOpen(true)}
        />
      )}
    </div>
  );
}

function committedPlaceholder(data: GitStatusPayload | null) {
  if (!data) return "提交变更内容";
  if (data.operation) return `正在${data.operation.label}，完成后才能提交`;
  if (data.detached) return "分离 HEAD 状态下不能直接提交";
  return `提交变更内容（Ctrl+Enter 在 ${data.branch} 上提交）`;
}

function IconButton({
  label,
  onClick,
  icon,
  danger,
  className,
}: {
  label: string;
  onClick: (event: ReactMouseEvent) => void;
  icon: GitIconName;
  danger?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={cn(
        "grid size-[20px] place-items-center rounded-[4px] text-[color:var(--color-faint)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
        danger && "hover:text-rose-600 dark:hover:text-rose-300",
        className,
      )}
    >
      <GitIcon name={icon} className="size-3.5" />
    </button>
  );
}

function MiniButton({
  label,
  onClick,
  danger,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "h-5 rounded-[4px] border border-[color:var(--color-edge-2)] px-1.5 text-[10px] text-[color:var(--color-muted)] hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]",
        danger && "text-rose-600 hover:text-rose-700 dark:text-rose-300",
      )}
    >
      {label}
    </button>
  );
}
