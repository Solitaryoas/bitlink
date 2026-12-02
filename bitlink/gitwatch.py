"""git 快照的文件系统监听：用事件替代轮询。

监听目标工作区与它自己的 `.git` 目录，事件去抖后递增版本号：
- `gitinfo.status()` 拿版本号做缓存键，没变化直接返回上一次的快照；
- `/api/git/events` 通过 SSE 把版本号推给浏览器，前端据此决定何时重拉。

watchdog 不可用时整体降级：不缓存、不推送，前端自动回落到轮询。
"""

import os
import queue
import threading

try:  # pragma: no cover - 依赖缺失时的降级路径由测试覆盖
    from watchdog.events import FileSystemEventHandler
    from watchdog.observers import Observer
except Exception:  # noqa: BLE001 - 任何导入失败都按不可用处理
    FileSystemEventHandler = object  # type: ignore[assignment,misc]
    Observer = None  # type: ignore[assignment]

DEBOUNCE_SECONDS = 0.25
QUEUE_SIZE = 16

# 这些目录的改动与 git 状态无关，事件直接丢弃，避免构建产物刷爆去抖器。
IGNORED_DIRS = {
    "node_modules",
    "dist",
    "build",
    "out",
    "target",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".idea",
    ".vscode",
    "coverage",
    ".pnpm-store",
    ".tmp",
    ".turbo",
}


def _ignored(path):
    parts = path.replace("\\", "/").split("/")
    if any(part in IGNORED_DIRS for part in parts[:-1]):
        return True
    name = parts[-1]
    if name == ".git":
        return True
    if name.endswith((".pyc", ".pyo", ".swp", ".tmp", "~")):
        return True
    # .git 内部只看会影响状态的少量文件，objects/lfs 属于高频噪声。
    if ".git" in parts:
        index = parts.index(".git")
        inner = parts[index + 1 :]
        if inner and inner[0] in ("objects", "lfs"):
            return True
        # index / index.lock 会被任何一次 git status（含编辑器后台刷新）
        # 重写，读一次就产生一次事件；自己写索引时 gitops 会主动失效缓存，
        # 这里忽略掉，避免「读状态 → 索引被刷新 → 再读」的循环。
        if inner and inner[0] in ("index", "index.lock"):
            return True
    return False


class _Handler(FileSystemEventHandler):
    def __init__(self, watcher, root):
        self._watcher = watcher
        self._root = root

    def on_any_event(self, event):
        # 目录本身的 mtime 会被 index.lock 之类的高频文件反复刷新，只关心文件事件。
        if getattr(event, "is_directory", False):
            return
        path = getattr(event, "src_path", "") or ""
        if path and _ignored(path):
            return
        self._watcher.touch(self._root)


class GitWatcher:
    """每个工作区一个版本号；有事件就 +1 并通知订阅者。"""

    def __init__(self):
        self.enabled = Observer is not None
        self._lock = threading.Lock()
        self._observer = None
        self._versions = {}
        self._subscribers = {}
        self._timers = {}
        self._watched = set()

    # --- 版本与订阅 -------------------------------------------------

    def version(self, root):
        with self._lock:
            return self._versions.get(root, 0)

    def watching(self, root):
        with self._lock:
            return root in self._watched

    def touch(self, root):
        """事件到达：合并同一批写入，去抖后统一递增版本。"""
        with self._lock:
            timer = self._timers.get(root)
            if timer is not None:
                return
            timer = threading.Timer(DEBOUNCE_SECONDS, self._bump, args=(root,))
            timer.daemon = True
            self._timers[root] = timer
        timer.start()

    def _bump(self, root):
        with self._lock:
            self._timers.pop(root, None)
            self._versions[root] = self._versions.get(root, 0) + 1
            version = self._versions[root]
            channels = list(self._subscribers.get(root, ()))
        for channel in channels:
            try:
                channel.put_nowait(version)
            except queue.Full:
                pass

    def subscribe(self, root):
        channel = queue.Queue(maxsize=QUEUE_SIZE)
        with self._lock:
            self._subscribers.setdefault(root, set()).add(channel)
        return channel

    def unsubscribe(self, root, channel):
        with self._lock:
            channels = self._subscribers.get(root)
            if channels is not None:
                channels.discard(channel)
                if not channels:
                    self._subscribers.pop(root, None)

    # --- 监听生命周期 -----------------------------------------------

    def ensure(self, root):
        """确保 root 已被监听；返回是否可用。"""
        if not self.enabled:
            return False
        root = os.path.realpath(root)
        with self._lock:
            if root in self._watched:
                return True
            observer = self._observer
            if observer is None:
                observer = Observer()
                observer.daemon = True
                observer.start()
                self._observer = observer
            self._watched.add(root)
        handler = _Handler(self, root)
        try:
            git_dir = os.path.join(root, ".git")
            if os.path.isdir(git_dir):
                observer.schedule(handler, git_dir, recursive=True)
            observer.schedule(handler, root, recursive=True)
        except Exception:  # noqa: BLE001 - 监听失败不阻断读接口
            with self._lock:
                self._watched.discard(root)
            return False
        return True

    def stop(self):
        with self._lock:
            observer = self._observer
            self._observer = None
            self._watched.clear()
            for timer in self._timers.values():
                timer.cancel()
            self._timers.clear()
            self._subscribers.clear()
        if observer is not None:
            try:
                observer.stop()
                observer.join(timeout=2)
            except Exception:  # noqa: BLE001
                pass


WATCHER = GitWatcher()


def ensure(root):
    """给 gitinfo 用的门面：不可用时返回 False，调用方据此关闭缓存。"""
    watcher = WATCHER
    if watcher is None:
        return False
    try:
        return watcher.ensure(root)
    except Exception:  # noqa: BLE001
        return False


def version(root):
    watcher = WATCHER
    return watcher.version(root) if watcher is not None else 0


def watching(root):
    watcher = WATCHER
    return bool(watcher is not None and watcher.watching(root))


def stop():
    watcher = WATCHER
    if watcher is not None:
        watcher.stop()
