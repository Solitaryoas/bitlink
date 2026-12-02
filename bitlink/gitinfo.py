"""git 信息与操作：分支、改动、提交、worktree、diff 与写操作。

右侧栏的 Changes / Git 面板共用这里。读操作只走 `git` 只读子命令，
写操作集中在 `gitops.py`，本模块不直接改工作区。
"""

import os
import re
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from bitlink import gitwatch

LOG_LIMIT = 15
MAX_LOG_LIMIT = 200
MAX_DIFF_BYTES = 256 * 1024
MAX_UNTRACKED_BYTES = 512 * 1024
COMMAND_TIMEOUT = 10

CONFLICT_CODES = {"DD", "AU", "UD", "UA", "DU", "AA", "UU"}
SHA_RE = re.compile(r"^[0-9a-fA-F]{4,40}$")

# 快照缓存：key = (仓库根, lite)，value = (监听版本号, 快照)。
# 只有该工作区已被文件监听覆盖时才写缓存，没监听就走实时计算，不会返回旧数据。
_CACHE = {}
_CACHE_LOCK = threading.Lock()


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
            # 只读命令不要顺手刷新 .git/index：否则会触发文件监听事件，
            # 变成「读状态 → 写索引 → 事件 → 再读状态」的循环。
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0"},
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise GitInfoError(f"无法执行 git：{exc}") from exc


def _resolve_repo(path):
    """一次 rev-parse 同时拿到工作区根与 git 目录，省一次进程启动。"""
    if not path or not os.path.isdir(path):
        raise GitInfoError("工作区目录不存在", "path_missing")
    completed = _run(["rev-parse", "--is-inside-work-tree", "--absolute-git-dir"], path)
    lines = [line.strip() for line in completed.stdout.splitlines() if line.strip()]
    if completed.returncode != 0 or not lines or lines[0] != "true":
        raise GitInfoError("不是 git 工作区", "not_git_repo")
    root = os.path.realpath(path)
    git_dir = lines[1] if len(lines) > 1 else os.path.join(root, ".git")
    return root, git_dir


def _require_repo(path):
    return _resolve_repo(path)[0]


def _has_head(root):
    return _run(["rev-parse", "--verify", "-q", "HEAD"], root).returncode == 0


def _branch_name(root):
    """轻量取当前分支名：图形接口只需要分支名，不必跑整份 status。"""
    completed = _run(["symbolic-ref", "--short", "-q", "HEAD"], root)
    if completed.returncode == 0 and completed.stdout.strip():
        return completed.stdout.strip()
    head = _run(["rev-parse", "--short", "HEAD"], root)
    return head.stdout.strip() or "未知"


def _status_v2(root):
    """一次 status 拿到分支、上游、ahead/behind 与全部改动项。

    porcelain v2 的表头（# branch.*）与条目都是 NUL 分隔，比 v1 多跑
    symbolic-ref / rev-parse / rev-list 三次进程省得多。
    """
    completed = _run(["status", "--porcelain=v2", "--branch", "-z"], root)
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()
        raise GitInfoError(detail or "读取 git 状态失败")
    tokens = completed.stdout.split("\0")
    branch = ""
    oid = ""
    upstream = None
    ahead = 0
    behind = 0
    detached = False
    entries = []
    index = 0
    while index < len(tokens):
        token = tokens[index]
        index += 1
        if not token:
            continue
        if token.startswith("# "):
            key, _, value = token[2:].partition(" ")
            if key == "branch.oid":
                oid = "" if value == "(initial)" else value.strip()
            elif key == "branch.head":
                if value == "(detached)":
                    detached = True
                else:
                    branch = value.strip()
            elif key == "branch.upstream":
                upstream = value.strip() or None
            elif key == "branch.ab":
                for part in value.split():
                    if part.startswith("+"):
                        ahead = int(part[1:]) if part[1:].isdigit() else 0
                    elif part.startswith("-"):
                        behind = int(part[1:]) if part[1:].isdigit() else 0
            continue
        kind = token[0]
        if kind == "1":
            parts = token.split(" ", 8)
            if len(parts) >= 9:
                entries.append((parts[1], parts[8], None))
        elif kind == "2":
            parts = token.split(" ", 9)
            original = tokens[index] if index < len(tokens) else None
            index += 1
            if len(parts) >= 10:
                entries.append((parts[1], parts[9], original))
        elif kind == "u":
            parts = token.split(" ", 10)
            if len(parts) >= 11:
                entries.append((parts[1], parts[10], None))
        elif kind == "?":
            entries.append(("??", token[2:], None))
        elif kind == "!":
            entries.append(("!!", token[2:], None))

    if detached and not branch:
        branch = oid[:7] or "未知"
    if not branch:
        fallback = _run(["symbolic-ref", "--short", "-q", "HEAD"], root)
        branch = fallback.stdout.strip() or "未知"
    return {
        "branch": branch,
        "head": oid[:7],
        "detached": detached,
        "upstream": upstream,
        "ahead": ahead,
        "behind": behind,
        "entries": entries,
    }


def _operation(git_dir):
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
    """cached=True 读索引（已暂存），否则读工作区相对索引的改动。"""
    args = ["diff", "--numstat", "--cached"] if cached else ["diff", "--numstat"]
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


def _refs(root):
    """分支与标记一次 for-each-ref 拿完。"""
    completed = _run(["for-each-ref", "--format=%(refname)", "refs/heads", "refs/tags"], root)
    if completed.returncode != 0:
        return [], []
    branches = []
    tags = []
    for line in completed.stdout.splitlines():
        ref = line.strip()
        if ref.startswith("refs/heads/"):
            branches.append(ref[len("refs/heads/") :])
        elif ref.startswith("refs/tags/"):
            tags.append(ref[len("refs/tags/") :])
    return branches, tags


def _merged_counts(staged, worktree, name, original):
    """暂存 + 未暂存的行数之和；两边都拿不到时保持 None（大文件/二进制）。"""
    staged_pair = _numstat_lookup(staged, name, original)
    worktree_pair = _numstat_lookup(worktree, name, original)
    if staged_pair == (None, None) and worktree_pair == (None, None):
        return None, None
    added = (staged_pair[0] or 0) + (worktree_pair[0] or 0)
    deleted = (staged_pair[1] or 0) + (worktree_pair[1] or 0)
    return added, deleted


def invalidate(root):
    """主动丢缓存：写操作完成后立刻调用，避免读到监听还没转发的旧快照。"""
    root = os.path.realpath(root)
    with _CACHE_LOCK:
        for key in [item for item in _CACHE if item[0] == root]:
            _CACHE.pop(key, None)


def status(path, lite=False):
    """工作区状态：分支、改动（暂存/未暂存/冲突）、提交与 worktree 列表。

    工作区被文件监听覆盖时走缓存：监听每批事件把版本号 +1，版本没变就直接
    返回上一次的快照，不再跑 git。没被监听（watchdog 缺失或测试）时实时计算。
    """
    # 缓存命中时连 rev-parse 都不用跑：调用方传的就是工作区根，
    # 与缓存 key 一致，直接返回上一份快照（<1ms）。
    key = os.path.realpath(path) if path else ""
    if key and gitwatch.watching(key):
        version = gitwatch.version(key)
        with _CACHE_LOCK:
            cached = _CACHE.get((key, lite))
        if cached is not None and cached[0] == version:
            return cached[1]

    root, git_dir = _resolve_repo(path)
    return _status_cached(root, git_dir, lite)


def _status_cached(root, git_dir, lite):
    watched = gitwatch.watching(root)
    version = gitwatch.version(root) if watched else None
    if version is not None:
        with _CACHE_LOCK:
            cached = _CACHE.get((root, lite))
        if cached is not None and cached[0] == version:
            return cached[1]

    payload = _build_status(root, git_dir, lite)

    if version is not None and gitwatch.version(root) == version:
        # 版本一致才落缓存：计算期间又产生了改动时宁可不缓存，下一次重算。
        with _CACHE_LOCK:
            _CACHE[(root, lite)] = (version, payload)
    return payload


def _build_status(root, git_dir, lite):
    with ThreadPoolExecutor(max_workers=6) as pool:
        state_future = pool.submit(_status_v2, root)
        staged_future = pool.submit(_numstat, root, True)
        worktree_future = pool.submit(_numstat, root, False)
        refs_future = None if lite else pool.submit(_refs, root)
        commits_future = None if lite else pool.submit(_commits, root)
        worktrees_future = None if lite else pool.submit(_worktrees, root)
        remotes_future = None if lite else pool.submit(_remotes, root)

        state = state_future.result()
        staged_numstat = staged_future.result()
        worktree_numstat = worktree_future.result()
        branches, tags = refs_future.result() if refs_future else ([], [])
        commits = commits_future.result() if commits_future else []
        worktrees = worktrees_future.result() if worktrees_future else []
        remotes = remotes_future.result() if remotes_future else []

    changes = []
    for code, name, original in state["entries"]:
        # porcelain v2 用 "." 表示该侧无改动，v1 是空格，这里统一成空格。
        index_code = code[0] if code[0] != "." else " "
        worktree_code = code[1] if code[1] != "." else " "
        untracked = code == "??"
        conflict = code in CONFLICT_CODES
        staged = not conflict and index_code not in (" ", "?", "!")
        unstaged = not conflict and worktree_code not in (" ", "?", "!")
        if untracked:
            staged = False
            unstaged = False
        total_added, total_deleted = _merged_counts(staged_numstat, worktree_numstat, name, original)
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
    return {
        "path": root,
        "branch": state["branch"],
        "head": state["head"],
        "detached": state["detached"],
        "upstream": state["upstream"],
        "ahead": state["ahead"],
        "behind": state["behind"],
        "operation": _operation(git_dir),
        "remotes": remotes,
        "branches": branches,
        "tags": tags,
        "dirty": bool(changes),
        "changes": changes,
        "conflicts": [item["path"] for item in changes if item["conflict"]],
        "commits": commits,
        "worktrees": worktrees,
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
        "branch": _branch_name(root),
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
