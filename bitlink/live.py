"""看板快照与变更广播：客户端连上 `/api/events` 后不用自己轮询。

只读连接，不跑迁移。快照里每个项目带一份任务列表、统计与错误信息；
任一项目的内容变了就整份重发（`snapshot` 事件），客户端直接替换本地状态。

整份重发而不是逐条 diff，是因为看板数据量小（几十条卡），而「客户端与服务端
各自维护增量」是这类界面最经典的错源：漏一条事件，界面就永久停在旧状态。
"""

import hashlib
import json
import os
import queue
import sqlite3
import threading
from datetime import datetime, timezone

from bitlink import dashboard as dashboard_module
from bitlink import db as db_module
from bitlink import hub as hub_module
from bitlink import pipeline as pipeline_module

POLL_SECONDS = 1.0
QUEUE_SIZE = 8

_TASKS_SQL = """
SELECT t.*,
       (SELECT a.report_summary FROM attempts a
         WHERE a.task_id = t.id AND a.report_summary IS NOT NULL
         ORDER BY a.attempt_no DESC LIMIT 1) AS last_summary,
       (SELECT a.review_verdict FROM attempts a
         WHERE a.task_id = t.id ORDER BY a.attempt_no DESC LIMIT 1) AS last_verdict
FROM tasks t
ORDER BY t.updated_at DESC, t.id
"""


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _open_readonly(data_dir):
    return db_module.connect(data_dir, readonly=True)


def project_snapshot(project):
    """一个项目的任务列表与统计；库读不了时带上 error，而不是让整份快照失败。"""
    entry = {
        "path": project["path"],
        "name": project["name"],
        "data_dir": project["data_dir"],
        "tasks": [],
        "stats": None,
        "error": None,
    }
    try:
        conn = _open_readonly(project["data_dir"])
    except (sqlite3.Error, OSError) as exc:
        entry["error"] = f"{type(exc).__name__}: {exc}"
        return entry
    try:
        entry["tasks"] = [dict(row) for row in conn.execute(_TASKS_SQL).fetchall()]
        # 执行中 / 复审中的卡附带一份精简流水线：阶段状态会随执行推进而变，
        # 快照指纹里含 tasks，所以变化会照常触发广播。
        for task in entry["tasks"]:
            if task["status"] in (db_module.STATUS_RUNNING, db_module.STATUS_REVIEW):
                task["pipeline"] = pipeline_module.load(conn, project["data_dir"], task, compact=True)
        entry["stats"] = dashboard_module.summary_stats(conn)
    except sqlite3.Error as exc:
        entry["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        conn.close()
    return entry


def board_snapshot(projects=None):
    """全部项目的看板快照；项目清单默认来自 `scan_projects()`。"""
    if projects is None:
        projects = hub_module.scan_projects()
    return {
        "generated_at": _now(),
        "projects": [project_snapshot(project) for project in projects],
    }


def fingerprint(snapshot):
    """只看会变的字段，避免 `generated_at` 每次都不同导致每秒重发。"""
    payload = [
        {
            "path": project["path"],
            "error": project["error"],
            "tasks": [
                {key: value for key, value in task.items() if key != "generated_at"}
                for task in project["tasks"]
            ],
            "stats": project["stats"],
        }
        for project in snapshot["projects"]
    ]
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


class Watcher:
    """按固定间隔重算快照；内容变了就广播给所有订阅者。"""

    def __init__(self, snapshot_provider=board_snapshot, interval=POLL_SECONDS):
        self._provider = snapshot_provider
        self._interval = interval
        self._lock = threading.Lock()
        self._subscribers = set()
        self._stop = threading.Event()
        self._thread = None
        self._fingerprint = None
        self._snapshot = {"generated_at": None, "projects": []}
        self._last_error = None

    def current(self):
        with self._lock:
            return self._snapshot

    def subscribe(self):
        """返回队列，第一条是当前快照——客户端不必先 GET 再连，避免漏掉中间变更。"""
        if self._fingerprint is None:
            # 还没跑过一轮（刚构造、或第一次连接）：现算一次，别把空快照当真相发出去。
            self.refresh()
        channel = queue.Queue(maxsize=QUEUE_SIZE)
        with self._lock:
            snapshot = self._snapshot
            self._subscribers.add(channel)
        channel.put_nowait({"type": "snapshot", "snapshot": snapshot})
        return channel

    def unsubscribe(self, channel):
        with self._lock:
            self._subscribers.discard(channel)

    def refresh(self, force=False):
        """重算一次；返回是否发生了变更。"""
        snapshot = self._provider()
        digist = fingerprint(snapshot)
        with self._lock:
            if not force and digist == self._fingerprint:
                return False
            self._fingerprint = digist
            self._snapshot = snapshot
            channels = list(self._subscribers)
        event = {"type": "snapshot", "snapshot": snapshot}
        for channel in channels:
            try:
                channel.put_nowait(event)
            except queue.Full:
                # 订阅者跟不上就丢最旧的一条：留着旧快照比留着队列更有害。
                try:
                    channel.get_nowait()
                    channel.put_nowait(event)
                except (queue.Empty, queue.Full):
                    pass
        return True

    def _loop(self):
        while not self._stop.is_set():
            try:
                self.refresh()
            except Exception as exc:  # noqa: BLE001 - 快照失败不能让广播线程退出
                self._last_error = f"{type(exc).__name__}: {exc}"
            self._stop.wait(self._interval)

    def start(self):
        self.refresh()
        self._thread = threading.Thread(target=self._loop, name="bitlink-watcher", daemon=True)
        self._thread.start()
        return self

    def stop(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)

    @property
    def last_error(self):
        return self._last_error


def static_root():
    """前端构建产物目录（`web/dist`）；没构建时返回 None，`/` 继续回 JSON。"""
    root = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web", "dist")
    return root if os.path.isfile(os.path.join(root, "index.html")) else None
