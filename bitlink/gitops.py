"""git 写操作：暂存、提交、分支、远端同步、存储、标记与冲突处理。

所有动作都走参数化 `git` 子命令，不接受任意 shell；工作区限定由 server 的
`_git_target` 先做一次校验，这里再做路径与引用名校验。同一工作区的写操作
串行执行，避免并发抢 index.lock。
"""

import os
import re
import subprocess
import threading

from bitlink import gitinfo as gitinfo_module

COMMAND_TIMEOUT = 30
NETWORK_TIMEOUT = 120
MAX_OUTPUT = 64 * 1024
SHA_RE = re.compile(r"^[0-9a-fA-F]{4,40}$")
_EDITOR = "cmd /c exit 0" if os.name == "nt" else "true"

_LOCKS = {}
_LOCKS_GUARD = threading.Lock()


class GitActionError(Exception):
    """动作失败；reason 给前端稳定判断，code 用于 HTTP 状态码。"""

    def __init__(self, message, reason="git_action_failed", code=400):
        super().__init__(message)
        self.reason = reason
        self.code = code


def _lock_for(root):
    with _LOCKS_GUARD:
        return _LOCKS.setdefault(root, threading.Lock())


def _run(root, args, timeout=COMMAND_TIMEOUT):
    try:
        completed = subprocess.run(
            ["git", *args],
            cwd=root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            env={
                **os.environ,
                "GIT_TERMINAL_PROMPT": "0",
                "GIT_EDITOR": _EDITOR,
                "GIT_SEQUENCE_EDITOR": _EDITOR,
            },
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise GitActionError(f"无法执行 git：{exc}") from exc
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()
        raise GitActionError(detail or f"git {args[0]} 失败")
    return completed


def _output(completed):
    return {
        "argv": list(completed.args),
        "stdout": (completed.stdout or "")[-MAX_OUTPUT:],
        "stderr": (completed.stderr or "")[-MAX_OUTPUT:],
    }


def _text(payload, key):
    value = payload.get(key)
    if value is None:
        return ""
    if not isinstance(value, str):
        raise GitActionError(f"{key} 必须是字符串", "payload.invalid")
    return value.strip()


def _flag(payload, key):
    return payload.get(key) is True


def _safe_token(value, label):
    if not value:
        return ""
    if value.startswith("-") or "\x00" in value or "\n" in value:
        raise GitActionError(f"{label} 不合法", "ref.invalid")
    return value


def _check_branch_name(root, name):
    name = _safe_token(name, "分支名")
    if not name:
        raise GitActionError("缺少分支名", "branch.required")
    completed = subprocess.run(
        ["git", "check-ref-format", "--branch", name],
        cwd=root,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=COMMAND_TIMEOUT,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
    )
    if completed.returncode != 0:
        raise GitActionError("分支名不合法", "branch.invalid")
    return name


def _check_tag_name(root, name):
    name = _safe_token(name, "标记名")
    if not name:
        raise GitActionError("缺少标记名", "tag.required")
    completed = subprocess.run(
        ["git", "check-ref-format", f"refs/tags/{name}"],
        cwd=root,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=COMMAND_TIMEOUT,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
    )
    if completed.returncode != 0:
        raise GitActionError("标记名不合法", "tag.invalid")
    return name


def _file_paths(root, payload):
    raw = payload.get("paths")
    if raw is None:
        single = payload.get("path")
        raw = [single] if single else []
    if not isinstance(raw, list) or not raw:
        raise GitActionError("缺少文件路径", "paths.required")
    paths = []
    for item in raw:
        if not isinstance(item, str) or not item.strip():
            raise GitActionError("文件路径不合法", "paths.invalid")
        normalized, _ = gitinfo_module._safe_file(root, item)
        paths.append(normalized)
    return paths


def _remote(root, payload):
    remote = _safe_token(_text(payload, "remote"), "远端名")
    if not remote:
        return ""
    listed = _run(root, ["remote"]).stdout.split()
    if remote not in listed:
        raise GitActionError("远端不存在", "remote.not_found")
    return remote


def _sha(payload, key="sha"):
    value = _text(payload, key)
    if not SHA_RE.match(value):
        raise GitActionError("提交 ID 不合法", "sha.invalid")
    return value


def _stash_ref(payload):
    raw = payload.get("index", 0)
    if raw is None:
        raw = 0
    try:
        index = int(raw)
    except (TypeError, ValueError):
        raise GitActionError("stash 序号必须是整数", "stash.invalid")
    if index < 0:
        raise GitActionError("stash 序号不能为负", "stash.invalid")
    return f"stash@{{{index}}}"


# --- 动作 -------------------------------------------------------------


def _stage(root, payload):
    if _flag(payload, "all"):
        return _run(root, ["add", "-A"])
    return _run(root, ["add", "--", *_file_paths(root, payload)])


def _unstage(root, payload):
    paths = [] if _flag(payload, "all") else _file_paths(root, payload)
    if not gitinfo_module._has_head(root):
        args = ["rm", "--cached", "-r", "-q", "--", *(paths or ["."])]
        return _run(root, args)
    return _run(root, ["reset", "-q", "HEAD", "--", *(paths or ["."])])


def _discard(root, payload):
    if not _flag(payload, "confirm"):
        raise GitActionError("丢弃更改需要确认", "confirm.required")
    paths = _file_paths(root, payload)
    snapshot = gitinfo_module.status(root)
    untracked = {item["path"] for item in snapshot["changes"] if item["untracked"]}
    completed = None
    for path in paths:
        if path in untracked:
            completed = _run(root, ["clean", "-f", "-q", "--", path])
        else:
            completed = _run(root, ["restore", "--worktree", "--", path])
    return completed


def _commit(root, payload):
    message = _text(payload, "message")
    if not message:
        raise GitActionError("提交信息不能为空", "message.required")
    if _flag(payload, "stage_all"):
        _run(root, ["add", "-A"])
    args = ["commit", "-m", message]
    if _flag(payload, "amend"):
        args.append("--amend")
    return _run(root, args, timeout=60)


def _branch_create(root, payload):
    name = _check_branch_name(root, _text(payload, "name"))
    start = _safe_token(_text(payload, "start"), "起点")
    checkout = payload.get("checkout", True) is not False
    if checkout:
        return _run(root, ["checkout", "-b", name, *([start] if start else [])])
    return _run(root, ["branch", name, *([start] if start else [])])


def _branch_checkout(root, payload):
    name = _safe_token(_text(payload, "name"), "分支名")
    if not name:
        raise GitActionError("缺少分支名", "branch.required")
    return _run(root, ["checkout", name], timeout=60)


def _branch_checkout_detached(root, payload):
    return _run(root, ["checkout", "--detach", _sha(payload)], timeout=60)


def _branch_delete(root, payload):
    name = _safe_token(_text(payload, "name"), "分支名")
    if not name:
        raise GitActionError("缺少分支名", "branch.required")
    flag = "-D" if _flag(payload, "force") else "-d"
    return _run(root, ["branch", flag, name])


def _branch_rename(root, payload):
    old = _safe_token(_text(payload, "old"), "原分支名")
    new = _check_branch_name(root, _text(payload, "name"))
    if not old:
        raise GitActionError("缺少原分支名", "branch.required")
    return _run(root, ["branch", "-m", old, new])


def _fetch(root, payload):
    remote = _remote(root, payload)
    args = ["fetch", "--prune"] if _flag(payload, "prune") else ["fetch"]
    args.append(remote or "--all")
    return _run(root, args, timeout=NETWORK_TIMEOUT)


def _pull(root, payload):
    remote = _remote(root, payload)
    branch = _safe_token(_text(payload, "branch"), "分支名")
    args = ["pull", "--ff-only"]
    if remote:
        args.append(remote)
        if branch:
            args.append(branch)
    return _run(root, args, timeout=NETWORK_TIMEOUT)


def _push(root, payload):
    remote = _remote(root, payload)
    branch = _safe_token(_text(payload, "branch"), "分支名")
    args = ["push"]
    if _flag(payload, "force"):
        if not _flag(payload, "confirm"):
            raise GitActionError("强制推送需要确认", "confirm.required")
        args.append("--force-with-lease")
    if _flag(payload, "set_upstream"):
        args.append("-u")
    if remote:
        args.append(remote)
        if branch:
            args.append(branch)
    return _run(root, args, timeout=NETWORK_TIMEOUT)


def _stash_push(root, payload):
    message = _text(payload, "message")
    args = ["stash", "push", "-u"]
    if message:
        args.extend(["-m", message])
    return _run(root, args, timeout=60)


def _stash_list(root, payload):
    return _run(root, ["stash", "list"])


def _stash_pop(root, payload):
    return _run(root, ["stash", "pop", _stash_ref(payload)], timeout=60)


def _stash_apply(root, payload):
    return _run(root, ["stash", "apply", _stash_ref(payload)], timeout=60)


def _stash_drop(root, payload):
    return _run(root, ["stash", "drop", _stash_ref(payload)])


def _tag_create(root, payload):
    name = _check_tag_name(root, _text(payload, "name"))
    target = _safe_token(_text(payload, "sha"), "提交 ID")
    return _run(root, ["tag", name, *([target] if target else [])])


def _tag_delete(root, payload):
    name = _safe_token(_text(payload, "name"), "标记名")
    if not name:
        raise GitActionError("缺少标记名", "tag.required")
    return _run(root, ["tag", "-d", name])


def _compare(root, payload):
    base = _safe_token(_text(payload, "base"), "比较基准")
    target = _safe_token(_text(payload, "target") or "HEAD", "比较目标")
    if not base:
        raise GitActionError("缺少比较基准", "base.required")
    separator = ".." if payload.get("mode") == "two" else "..."
    return _run(root, ["diff", "--stat", f"{base}{separator}{target}"])


def _cherry_pick(root, payload):
    return _run(root, ["cherry-pick", _sha(payload)], timeout=60)


def _merge(root, payload):
    ref = _safe_token(_text(payload, "ref"), "目标分支")
    if not ref:
        raise GitActionError("缺少目标分支", "ref.required")
    return _run(root, ["merge", "--no-edit", ref], timeout=60)


def _merge_abort(root, payload):
    return _run(root, ["merge", "--abort"])


def _merge_continue(root, payload):
    return _run(root, ["merge", "--continue"], timeout=60)


def _rebase_abort(root, payload):
    return _run(root, ["rebase", "--abort"])


def _rebase_continue(root, payload):
    return _run(root, ["rebase", "--continue"], timeout=60)


def _rebase_skip(root, payload):
    return _run(root, ["rebase", "--skip"], timeout=60)


def _cherry_pick_abort(root, payload):
    return _run(root, ["cherry-pick", "--abort"])


def _cherry_pick_continue(root, payload):
    return _run(root, ["cherry-pick", "--continue"], timeout=60)


def _revert_abort(root, payload):
    return _run(root, ["revert", "--abort"])


def _resolve(root, payload, side):
    paths = _file_paths(root, payload)
    completed = None
    for path in paths:
        completed = _run(root, ["checkout", f"--{side}", "--", path])
        _run(root, ["add", "--", path])
    return completed


def _resolve_ours(root, payload):
    return _resolve(root, payload, "ours")


def _resolve_theirs(root, payload):
    return _resolve(root, payload, "theirs")


def _resolve_mark(root, payload):
    return _run(root, ["add", "--", *_file_paths(root, payload)])


_HANDLERS = {
    "stage": _stage,
    "unstage": _unstage,
    "discard": _discard,
    "commit": _commit,
    "branch_create": _branch_create,
    "branch_checkout": _branch_checkout,
    "branch_checkout_detached": _branch_checkout_detached,
    "branch_delete": _branch_delete,
    "branch_rename": _branch_rename,
    "fetch": _fetch,
    "pull": _pull,
    "push": _push,
    "stash_push": _stash_push,
    "stash_list": _stash_list,
    "stash_pop": _stash_pop,
    "stash_apply": _stash_apply,
    "stash_drop": _stash_drop,
    "tag_create": _tag_create,
    "tag_delete": _tag_delete,
    "compare": _compare,
    "cherry_pick": _cherry_pick,
    "merge": _merge,
    "merge_abort": _merge_abort,
    "merge_continue": _merge_continue,
    "rebase_abort": _rebase_abort,
    "rebase_continue": _rebase_continue,
    "rebase_skip": _rebase_skip,
    "cherry_pick_abort": _cherry_pick_abort,
    "cherry_pick_continue": _cherry_pick_continue,
    "revert_abort": _revert_abort,
    "resolve_ours": _resolve_ours,
    "resolve_theirs": _resolve_theirs,
    "resolve_mark": _resolve_mark,
}


def run_action(path, action, payload=None):
    """在指定工作区执行一个写操作，返回输出与刷新后的状态。"""
    if not isinstance(action, str) or not action:
        raise GitActionError("action 必须是非空字符串", "action.required")
    handler = _HANDLERS.get(action)
    if handler is None:
        raise GitActionError("不支持的 git 操作", "action.invalid")
    if payload is None:
        payload = {}
    if not isinstance(payload, dict):
        raise GitActionError("payload 必须是对象", "payload.invalid")

    try:
        root = gitinfo_module._require_repo(path)
    except gitinfo_module.GitInfoError as exc:
        raise GitActionError(str(exc), exc.reason) from exc
    lock = _lock_for(root)
    if not lock.acquire(timeout=10):
        raise GitActionError("同一工作区正在执行另一个 git 操作", "git.busy", code=409)
    try:
        try:
            completed = handler(root, payload)
        except gitinfo_module.GitInfoError as exc:
            raise GitActionError(str(exc), exc.reason) from exc
    finally:
        lock.release()

    try:
        # 写操作自己改了工作区，监听要等去抖才转发，这里先主动失效缓存。
        gitinfo_module.invalidate(root)
        snapshot = gitinfo_module.status(root)
    except gitinfo_module.GitInfoError:
        snapshot = None
    return {
        "action": action,
        "output": _output(completed) if completed is not None else None,
        "status": snapshot,
        "generated_at": gitinfo_module._now(),
    }
