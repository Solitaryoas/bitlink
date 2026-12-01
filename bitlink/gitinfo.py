"""git 信息与操作：分支、改动、提交、worktree、diff 与写操作。

右侧栏的 Changes / Git 面板共用这里。读操作只走 `git` 只读子命令，
写操作集中在 `gitops.py`，本模块不直接改工作区。
"""

import os
import re
import subprocess
from datetime import datetime, timezone

LOG_LIMIT = 15
MAX_LOG_LIMIT = 200
MAX_DIFF_BYTES = 256 * 1024
MAX_UNTRACKED_BYTES = 512 * 1024
COMMAND_TIMEOUT = 10

CONFLICT_CODES = {"DD", "AU", "UD", "UA", "DU", "AA", "UU"}
SHA_RE = re.compile(r"^[0-9a-fA-F]{4,40}$")


class GitInfoError(Exception):
    """git 不可用、目录不是仓库或参数不合法；reason 给前端做稳定判断。"""

    def __init__(self, message, reason="git_failed"):
        super().__init__(message)
        self.reason = reason


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _run(args, cwd):
    try:
        return subprocess.run(
            ["git", *args],
            cwd=cwd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=COMMAND_TIMEOUT,
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise GitInfoError(f"无法执行 git：{exc}") from exc


def _require_repo(path):
    if not path or not os.path.isdir(path):
        raise GitInfoError("工作区目录不存在", "path_missing")
    completed = _run(["rev-parse", "--is-inside-work-tree"], path)
    if completed.returncode != 0 or completed.stdout.strip() != "true":
        raise GitInfoError("不是 git 工作区", "not_git_repo")
    return os.path.realpath(path)


def _git_dir(root):
    completed = _run(["rev-parse", "--git-dir"], root)
    if completed.returncode != 0:
        return os.path.join(root, ".git")
    value = completed.stdout.strip()
    if not os.path.isabs(value):
        value = os.path.join(root, value)
    return os.path.realpath(value)


def _branch(root):
    completed = _run(["symbolic-ref", "--short", "-q", "HEAD"], root)
    if completed.returncode == 0 and completed.stdout.strip():
        return completed.stdout.strip()
    head = _run(["rev-parse", "--short", "HEAD"], root)
    return head.stdout.strip() or "未知"


def _head(root):
    completed = _run(["rev-parse", "--short", "HEAD"], root)
    return completed.stdout.strip() or ""


def _has_head(root):
    return _run(["rev-parse", "--verify", "-q", "HEAD"], root).returncode == 0


def _branch_state(root):
    """分支、分离头、上游与提前/落后数量。"""
    branch = _branch(root)
    head = _head(root)
    detached = False
    upstream = ""
    ahead = 0
    behind = 0
    if head:
        detached = _run(["symbolic-ref", "-q", "HEAD"], root).returncode != 0
        tracked = _run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], root)
        if tracked.returncode == 0 and tracked.stdout.strip():
            upstream = tracked.stdout.strip()
            counts = _run(["rev-list", "--left-right", "--count", f"{upstream}...HEAD"], root)
            if counts.returncode == 0:
                parts = counts.stdout.split()
                if len(parts) >= 2:
                    behind = int(parts[0]) if parts[0].isdigit() else 0
                    ahead = int(parts[1]) if parts[1].isdigit() else 0
    return {
        "branch": branch,
        "head": head,
        "detached": detached,
        "upstream": upstream or None,
        "ahead": ahead,
        "behind": behind,
    }


def _operation(root):
    """合并 / 变基 / 挑拣 / 回滚进行中的标记，供面板切换动作。"""
    git_dir = _git_dir(root)
    if os.path.exists(os.path.join(git_dir, "MERGE_HEAD")):
        return {"kind": "merge", "label": "合并", "step": None, "total": None}
    rebase_dir = os.path.join(git_dir, "rebase-merge")
    if os.path.isdir(rebase_dir):
        step = None
        total = None
        try:
            with open(os.path.join(rebase_dir, "msgnum"), encoding="utf-8") as handle:
                step = int(handle.read().strip())
            with open(os.path.join(rebase_dir, "end"), encoding="utf-8") as handle:
                total = int(handle.read().strip())
        except (OSError, ValueError):
            pass
        return {"kind": "rebase", "label": "变基", "step": step, "total": total}
    if os.path.isdir(os.path.join(git_dir, "rebase-apply")):
        return {"kind": "rebase", "label": "变基", "step": None, "total": None}
    if os.path.exists(os.path.join(git_dir, "CHERRY_PICK_HEAD")):
        return {"kind": "cherry-pick", "label": "挑拣", "step": None, "total": None}
    if os.path.exists(os.path.join(git_dir, "REVERT_HEAD")):
        return {"kind": "revert", "label": "回滚", "step": None, "total": None}
    return None


def _numstat(root, cached=False):
    args = ["diff", "--numstat"]
    if cached:
        args.append("--cached")
    else:
        args.append("HEAD")
    completed = _run(args, root)
    if completed.returncode != 0:
        return {}
    rows = {}
    for line in completed.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        added, deleted, name = parts[0], parts[1], "\t".join(parts[2:])
        rows[name] = (
            None if added == "-" else int(added),
            None if deleted == "-" else int(deleted),
        )
    return rows


def _numstat_lookup(rows, name, original):
    if name in rows:
        return rows[name]
    if original and original in rows:
        return rows[original]
    for key, value in rows.items():
        if key.endswith(name) or (original and key.endswith(original)):
            return value
    return (None, None)


def _status_entries(root):
    completed = _run(["status", "--porcelain=v1", "-z"], root)
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()
        raise GitInfoError(detail or "读取 git 状态失败")
    tokens = completed.stdout.split("\0")
    entries = []
    index = 0
    while index < len(tokens):
        token = tokens[index]
        index += 1
        if len(token) < 4:
            continue
        code = token[:2]
        name = token[3:]
        original = None
        # 重命名/复制在 -z 模式下再跟一个 token（原路径）
        if code[0] in ("R", "C") and index < len(tokens):
            original = tokens[index]
            index += 1
        entries.append((code, name, original))
    return entries


def _commits(root, limit=LOG_LIMIT):
    completed = _run(
        [
            "log",
            f"-n{limit}",
            "--pretty=format:%h%x1f%an%x1f%ar%x1f%s%x1f%P%x1f%D",
        ],
        root,
    )
    if completed.returncode != 0:
        return []
    commits = []
    for line in completed.stdout.splitlines():
        parts = line.split("\x1f")
        if len(parts) < 4:
            continue
        refs = [item.strip() for item in (parts[5] if len(parts) > 5 else "").split(",") if item.strip()]
        commits.append(
            {
                "sha": parts[0],
                "author": parts[1],
                "when": parts[2],
                "subject": parts[3],
                "parents": [
                    item[:7]
                    for item in (parts[4] if len(parts) > 4 else "").split()
                ],
                "refs": refs,
            }
        )
    return commits


def _worktrees(root):
    completed = _run(["worktree", "list", "--porcelain"], root)
    if completed.returncode != 0:
        return []
    blocks = []
    current = {}
    for line in completed.stdout.splitlines():
        if not line.strip():
            if current:
                blocks.append(current)
                current = {}
            continue
        key, _, value = line.partition(" ")
        current[key] = value
    if current:
        blocks.append(current)
    worktrees = []
    for block in blocks:
        branch = block.get("branch") or ""
        if branch.startswith("refs/heads/"):
            branch = branch[len("refs/heads/") :]
        worktrees.append(
            {
                "path": block.get("worktree") or "",
                "head": (block.get("HEAD") or "")[:8],
                "branch": branch,
                "detached": "detached" in block,
                "bare": "bare" in block,
            }
        )
    return worktrees


def _remotes(root):
    completed = _run(["remote", "-v"], root)
    if completed.returncode != 0:
        return []
    seen = {}
    for line in completed.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        name = parts[0].strip()
        url = parts[1].split()[0] if parts[1].split() else ""
        if name and name not in seen:
            seen[name] = url
    return [{"name": name, "url": url} for name, url in seen.items()]


def _names(root, ref):
    completed = _run(["for-each-ref", "--format=%(refname:short)", ref], root)
    if completed.returncode != 0:
        return []
    return [line.strip() for line in completed.stdout.splitlines() if line.strip()]


def status(path):
    """工作区状态：分支、改动（暂存/未暂存/冲突）、提交与 worktree 列表。"""
    root = _require_repo(path)
    total_numstat = _numstat(root)
    staged_numstat = _numstat(root, cached=True)
    worktree_numstat = _numstat(root, cached=False) if _has_head(root) else {}
    changes = []
    for code, name, original in _status_entries(root):
        index_code, worktree_code = code[0], code[1]
        untracked = code == "??"
        conflict = code in CONFLICT_CODES
        staged = not conflict and index_code not in (" ", "?", "!")
        unstaged = not conflict and worktree_code not in (" ", "?", "!")
        if untracked:
            staged = False
            unstaged = False
        total_added, total_deleted = _numstat_lookup(total_numstat, name, original)
        staged_added, staged_deleted = _numstat_lookup(staged_numstat, name, original)
        worktree_added, worktree_deleted = _numstat_lookup(worktree_numstat, name, original)
        changes.append(
            {
                "path": name,
                "orig_path": original,
                "display_path": f"{original} → {name}" if original else name,
                "code": code,
                "index_code": index_code,
                "worktree_code": worktree_code,
                "untracked": untracked,
                "staged": staged,
                "unstaged": unstaged,
                "conflict": conflict,
                "binary": total_added is None and total_deleted is None and not untracked,
                "additions": total_added,
                "deletions": total_deleted,
                "staged_additions": staged_added,
                "staged_deletions": staged_deleted,
                "worktree_additions": worktree_added,
                "worktree_deletions": worktree_deleted,
            }
        )
    changes.sort(key=lambda item: item["path"])
    state = _branch_state(root)
    return {
        "path": root,
        **state,
        "operation": _operation(root),
        "remotes": _remotes(root),
        "branches": _names(root, "refs/heads"),
        "tags": _names(root, "refs/tags"),
        "dirty": bool(changes),
        "changes": changes,
        "conflicts": [item["path"] for item in changes if item["conflict"]],
        "commits": _commits(root),
        "worktrees": _worktrees(root),
        "generated_at": _now(),
    }


def graph(path, limit=80, all_branches=False):
    """提交图形数据：父提交与引用，前端据此排泳道。"""
    root = _require_repo(path)
    try:
        limit = max(1, min(int(limit), MAX_LOG_LIMIT))
    except (TypeError, ValueError):
        raise GitInfoError("limit 必须是整数", "limit_invalid")
    args = ["log", f"-n{limit}", "--date=iso-strict"]
    if all_branches:
        args.append("--all")
    args.append("--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%ar%x1f%D%x1f%s%x1e")
    completed = _run(args, root)
    commits = []
    if completed.returncode == 0:
        for record in completed.stdout.split("\x1e"):
            record = record.strip("\n")
            if not record:
                continue
            parts = record.split("\x1f")
            if len(parts) < 8:
                continue
            commits.append(
                {
                    "sha": parts[0],
                    "short": parts[1],
                    "parents": parts[2].split(),
                    "author": parts[3],
                    "iso": parts[4],
                    "relative": parts[5],
                    "refs": [item.strip() for item in parts[6].split(",") if item.strip()],
                    "subject": parts[7],
                }
            )
    return {
        "path": root,
        "branch": _branch(root),
        "commits": commits,
        "generated_at": _now(),
    }


def _safe_file(root, name):
    normalized = str(name or "").replace("\\", "/")
    if not normalized or normalized.startswith("/") or ".." in normalized.split("/"):
        raise GitInfoError("文件路径不合法", "file_invalid")
    absolute = os.path.realpath(os.path.join(root, normalized))
    base = os.path.realpath(root)
    if absolute != base and not absolute.startswith(base + os.sep):
        raise GitInfoError("文件不在当前工作区内", "file_invalid")
    return normalized, absolute


def file_diff(path, name, staged=None):
    """单文件 diff：staged=True 看索引，False 看工作区，缺省看 HEAD。"""
    root = _require_repo(path)
    normalized, absolute = _safe_file(root, name)
    if staged is True:
        args = ["diff", "--cached", "--no-color", "--", normalized]
        mode = "staged"
    elif staged is False:
        args = ["diff", "--no-color", "--", normalized]
        mode = "worktree"
    else:
        args = ["diff", "HEAD", "--no-color", "--", normalized]
        mode = "head"
    completed = _run(args, root)
    diff = completed.stdout
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()
        raise GitInfoError(detail or "读取 diff 失败")
    if not diff.strip() and mode in ("worktree", "head") and os.path.isfile(absolute):
        try:
            if os.path.getsize(absolute) <= MAX_UNTRACKED_BYTES:
                with open(absolute, "r", encoding="utf-8", errors="replace") as handle:
                    content = handle.read()
                diff = (
                    f"diff --git a/{normalized} b/{normalized}\n"
                    "new file mode 100644\n"
                    "--- /dev/null\n"
                    f"+++ b/{normalized}\n"
                    + "".join(f"+{line}\n" for line in content.splitlines())
                )
        except OSError as exc:
            raise GitInfoError(f"读取文件失败：{exc}") from exc
    truncated = len(diff) > MAX_DIFF_BYTES
    return {
        "file": normalized,
        "mode": mode,
        "diff": diff[:MAX_DIFF_BYTES],
        "truncated": truncated,
        "generated_at": _now(),
    }


def _require_commit(root, sha):
    value = str(sha or "").strip()
    if not SHA_RE.match(value):
        raise GitInfoError("提交 ID 不合法", "sha_invalid")
    completed = _run(["rev-parse", "--verify", "--quiet", f"{value}^{{commit}}"], root)
    resolved = completed.stdout.strip()
    if completed.returncode != 0 or not resolved:
        raise GitInfoError("找不到该提交", "sha_not_found")
    return resolved


def _commit_parents(root, commit):
    completed = _run(["rev-list", "--parents", "-n1", commit], root)
    if completed.returncode != 0:
        return []
    parts = completed.stdout.split()
    return parts[1:]


def _commit_meta(root, commit):
    completed = _run(
        [
            "show",
            "-s",
            "--no-color",
            "--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%ar%x1f%D%x1f%s%x1f%b",
            commit,
        ],
        root,
    )
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()
        raise GitInfoError(detail or "读取提交失败")
    parts = completed.stdout.split("\x1f", 9)
    if len(parts) < 9:
        raise GitInfoError("读取提交失败")
    return {
        "sha": parts[0],
        "short": parts[1],
        "parents": parts[2].split(),
        "author": parts[3],
        "email": parts[4],
        "iso": parts[5],
        "relative": parts[6],
        "refs": [item.strip() for item in parts[7].split(",") if item.strip()],
        "subject": parts[8],
        "body": (parts[9] if len(parts) > 9 else "").strip(),
    }


def _diff_args(root, commit, parents, mode):
    """提交与「第一个父提交」的差异；根提交对空树比较。"""
    if parents:
        return ["diff", mode, "-M", parents[0], commit]
    return ["show", "--format=", "--root", mode, "-M", commit]


def _commit_files(root, commit, parents):
    numstat = _run(_diff_args(root, commit, parents, "--numstat"), root)
    name_status = _run(_diff_args(root, commit, parents, "--name-status"), root)
    if numstat.returncode != 0 or name_status.returncode != 0:
        return []
    stat_lines = [line for line in numstat.stdout.splitlines() if line.strip()]
    status_lines = [line for line in name_status.stdout.splitlines() if line.strip()]
    files = []
    for index, line in enumerate(stat_lines):
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        added, deleted, path = parts[0], parts[1], "\t".join(parts[2:])
        status = "M"
        original = None
        if index < len(status_lines):
            status_parts = status_lines[index].split("\t")
            if status_parts:
                status = (status_parts[0] or "M")[:1]
            if len(status_parts) >= 3:
                original = status_parts[1]
                path = status_parts[2]
        files.append(
            {
                "path": path,
                "orig_path": original,
                "status": status,
                "binary": added == "-" and deleted == "-",
                "additions": None if added == "-" else int(added),
                "deletions": None if deleted == "-" else int(deleted),
            }
        )
    return files


def commit_detail(path, sha):
    """单个提交：元信息 + 改动文件清单（含增删行数），供图形页右侧详情使用。"""
    root = _require_repo(path)
    commit = _require_commit(root, sha)
    parents = _commit_parents(root, commit)
    meta = _commit_meta(root, commit)
    files = _commit_files(root, commit, parents)
    return {
        "path": root,
        **meta,
        "is_merge": len(parents) > 1,
        "files": files,
        "total_additions": sum(item["additions"] or 0 for item in files),
        "total_deletions": sum(item["deletions"] or 0 for item in files),
        "generated_at": _now(),
    }


def commit_file_diff(path, sha, name):
    """提交内单文件 diff；合并提交对第一个父提交比较。"""
    root = _require_repo(path)
    commit = _require_commit(root, sha)
    normalized, _ = _safe_file(root, name)
    parents = _commit_parents(root, commit)
    completed = _run(
        _diff_args(root, commit, parents, "--no-color") + ["--", normalized], root
    )
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()
        raise GitInfoError(detail or "读取 diff 失败")
    diff = completed.stdout
    truncated = len(diff) > MAX_DIFF_BYTES
    return {
        "file": normalized,
        "sha": commit,
        "diff": diff[:MAX_DIFF_BYTES],
        "truncated": truncated,
        "generated_at": _now(),
    }
