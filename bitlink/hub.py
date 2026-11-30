"""全局调度中枢：项目发现、消息/判定/会话三张表与串行工作队列。

和项目内的 `bitlink.db` 不同，中枢库放在 `<BitLink 根目录>/hub.sqlite`，
跨项目共用。所有外部消息先写 `messages`，模型判定写 `decisions`，再执行；
执行结果回写同一行，任何时候重启都能看出每条消息走到了哪一步。
"""

import json
import os
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

from bitlink import config as config_module
from bitlink import db

HUB_DB_FILENAME = "hub.sqlite"
HOME_ENV = config_module.HOME_ENV

MESSAGE_PENDING = "pending"
MESSAGE_CLASSIFYING = "classifying"
MESSAGE_EXECUTING = "executing"
MESSAGE_DONE = "done"
MESSAGE_FAILED = "failed"

# 中间态多久没更新就认为执行进程已经消失。单轮最坏耗时 = 执行超时 1800 秒 +
# 复审超时 1800 秒 = 3600 秒，阈值必须严格大于它，否则还在跑复审的消息会被
# 另一个 serve 抢回队列，造成同一消息被执行两次。多出的 1800 秒是收尾余量。
STALE_MESSAGE_SECONDS = 5400
STALE_MESSAGE_ERROR = "reclaimed: 上次执行未收尾，已放回队列"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    project_hint TEXT,
    status TEXT NOT NULL,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    project_path TEXT,
    mode TEXT,
    session_id TEXT,
    reason TEXT,
    request TEXT,
    status TEXT NOT NULL,
    result TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
    session_id TEXT PRIMARY KEY,
    project_path TEXT NOT NULL,
    last_cwd TEXT,
    label TEXT,
    source TEXT NOT NULL DEFAULT 'hub',
    conversation_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status, created_at);
CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_path);
"""


def home_dir():
    """根目录解析只有一处实现（`config.home_dir`），这里只做转发。"""
    return config_module.home_dir()


def hub_db_path(home=None):
    return os.path.join(home or home_dir(), HUB_DB_FILENAME)


def _connect(path):
    conn = sqlite3.connect(path, timeout=5, isolation_level=None, check_same_thread=False)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.row_factory = sqlite3.Row
    conn.executescript(_SCHEMA)
    _migrate_conversations(conn)
    return conn


def _migrate_conversations(conn):
    """旧库补 source / conversation_id 列：区分中枢 /say 会话与对话页的 dsh 会话，
    并让同一项目的多个指挥会话各自保留上下文。"""
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(conversations)").fetchall()}
    if "source" not in columns:
        conn.execute("ALTER TABLE conversations ADD COLUMN source TEXT NOT NULL DEFAULT 'hub'")
    if "conversation_id" not in columns:
        conn.execute("ALTER TABLE conversations ADD COLUMN conversation_id TEXT NOT NULL DEFAULT ''")


def scan_projects(home=None):
    """扫描 BitLink 根目录下的项目数据目录，返回已初始化项目的路径清单。

    唯一事实来源是各项目库里的 `meta.project_root`；不额外维护注册表，
    所以 `bitlink init` 之后不需要再登记一次。
    """
    base = home or home_dir()
    if not os.path.isdir(base):
        return []
    found = {}
    for entry in os.scandir(base):
        if not entry.is_dir():
            continue
        database = os.path.join(entry.path, db.DB_FILENAME)
        if not os.path.isfile(database):
            continue
        root = _read_project_root(entry.path)
        if not root:
            continue
        found[root] = {
            "path": root,
            "name": os.path.basename(root.rstrip("\\/")),
            "data_dir": entry.path,
        }
    return sorted(found.values(), key=lambda item: item["path"].lower())


def project_for_data_dir(data_dir):
    """从一个具体的数据目录读出项目信息。

    `bitlink init --data-dir X` 把库建在 X 本身，而不是 `<根目录>/<hash>` 下，
    所以 `scan_projects()` 扫不到它；显式给了 `--data-dir` 时用这个补一条。
    """
    if not data_dir or not os.path.isdir(data_dir):
        return None
    root = _read_project_root(data_dir)
    if not root:
        return None
    return {
        "path": root,
        "name": os.path.basename(root.rstrip("\\/")),
        "data_dir": data_dir,
    }


def _read_project_root(data_dir):
    try:
        conn = db.connect(data_dir, readonly=True)
    except sqlite3.Error:
        return None
    try:
        row = conn.execute("SELECT value FROM meta WHERE key = 'project_root'").fetchone()
    except sqlite3.Error:
        return None
    finally:
        conn.close()
    if row is None:
        return None
    root = row["value"]
    if not root or not os.path.isdir(root):
        return None
    return root


class HubStore:
    """中枢库的读写入口；一个实例持有一个连接。"""

    def __init__(self, conn):
        self.conn = conn
        self._lock = threading.Lock()

    @classmethod
    def open(cls, home=None):
        path = hub_db_path(home)
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        return cls(_connect(path))

    def close(self):
        with self._lock:
            self.conn.close()

    @contextmanager
    def transaction(self):
        with self._lock:
            self.conn.execute("BEGIN IMMEDIATE")
            try:
                yield self.conn
            except Exception:
                self.conn.execute("ROLLBACK")
                raise
            else:
                self.conn.execute("COMMIT")

    # --- messages -------------------------------------------------------

    def add_message(self, text, project_hint=None):
        text = (text or "").strip()
        if not text:
            raise ValueError("消息内容不能为空")
        message_id = uuid.uuid4().hex
        timestamp = db.now_iso()
        with self._lock:
            self.conn.execute(
                "INSERT INTO messages(id, text, project_hint, status, created_at, updated_at) "
                "VALUES(?, ?, ?, ?, ?, ?)",
                (message_id, text, project_hint, MESSAGE_PENDING, timestamp, timestamp),
            )
        return message_id

    def claim_next_message(self):
        """取最早的一条待处理消息并置为 classifying；空队列返回 None。"""
        timestamp = db.now_iso()
        with self.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM messages WHERE status = ? ORDER BY created_at, id LIMIT 1",
                (MESSAGE_PENDING,),
            ).fetchone()
            if row is None:
                return None
            cursor = conn.execute(
                "UPDATE messages SET status = ?, updated_at = ? WHERE id = ? AND status = ?",
                (MESSAGE_CLASSIFYING, timestamp, row["id"], MESSAGE_PENDING),
            )
            if cursor.rowcount != 1:
                return None
            return dict(row) | {"status": MESSAGE_CLASSIFYING, "updated_at": timestamp}

    def claim_message(self, message_id):
        """认领指定的一条待处理消息；已被别人认领或不存在时返回 None。

        `bitlink say` 用它保证只执行自己刚投递的那条，而不是队列里最早的一条。
        """
        timestamp = db.now_iso()
        with self.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM messages WHERE id = ? AND status = ?",
                (message_id, MESSAGE_PENDING),
            ).fetchone()
            if row is None:
                return None
            cursor = conn.execute(
                "UPDATE messages SET status = ?, updated_at = ? WHERE id = ? AND status = ?",
                (MESSAGE_CLASSIFYING, timestamp, message_id, MESSAGE_PENDING),
            )
            if cursor.rowcount != 1:
                return None
            return dict(row) | {"status": MESSAGE_CLASSIFYING, "updated_at": timestamp}

    def reclaim_stale(self, max_age_seconds=STALE_MESSAGE_SECONDS):
        """把卡在 classifying/executing 且久未更新的消息放回 pending。

        进程崩溃、Ctrl+C 或被杀后消息会停在中间态，认领只取 pending，所以没有
        这个入口就只能手改数据库。返回被回收的条数。
        """
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=max(1, int(max_age_seconds)))).isoformat()
        with self._lock:
            cursor = self.conn.execute(
                "UPDATE messages SET status = ?, error = ?, updated_at = ? "
                "WHERE status IN (?, ?) AND updated_at < ?",
                (
                    MESSAGE_PENDING,
                    STALE_MESSAGE_ERROR,
                    db.now_iso(),
                    MESSAGE_CLASSIFYING,
                    MESSAGE_EXECUTING,
                    cutoff,
                ),
            )
            return cursor.rowcount

    def set_message(self, message_id, status, error=None):
        with self._lock:
            self.conn.execute(
                "UPDATE messages SET status = ?, error = ?, updated_at = ? WHERE id = ?",
                (status, error, db.now_iso(), message_id),
            )

    def get_message(self, message_id):
        with self._lock:
            row = self.conn.execute(
                "SELECT * FROM messages WHERE id = ?", (message_id,)
            ).fetchone()
        return dict(row) if row else None

    def list_messages(self, limit=20):
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM messages ORDER BY created_at DESC, id DESC LIMIT ?",
                (max(1, int(limit)),),
            ).fetchall()
        return [dict(row) for row in rows]

    # --- decisions ------------------------------------------------------

    def add_decision(self, message_id, project_path, mode, session_id, reason, request):
        decision_id = uuid.uuid4().hex
        timestamp = db.now_iso()
        with self._lock:
            self.conn.execute(
                "INSERT INTO decisions(id, message_id, project_path, mode, session_id, reason, "
                "request, status, created_at, updated_at) "
                "VALUES(?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?)",
                (
                    decision_id,
                    message_id,
                    project_path,
                    mode,
                    session_id,
                    reason,
                    request,
                    timestamp,
                    timestamp,
                ),
            )
        return decision_id

    def finish_decision(self, decision_id, status, result=None):
        with self._lock:
            self.conn.execute(
                "UPDATE decisions SET status = ?, result = ?, updated_at = ? WHERE id = ?",
                (
                    status,
                    json.dumps(result, ensure_ascii=False) if result is not None else None,
                    db.now_iso(),
                    decision_id,
                ),
            )

    def get_decision(self, message_id):
        with self._lock:
            row = self.conn.execute(
                "SELECT * FROM decisions WHERE message_id = ? ORDER BY created_at DESC LIMIT 1",
                (message_id,),
            ).fetchone()
        if row is None:
            return None
        payload = dict(row)
        if payload.get("result"):
            try:
                payload["result"] = json.loads(payload["result"])
            except json.JSONDecodeError:
                pass
        return payload

    # --- conversations --------------------------------------------------

    def upsert_conversation(self, session_id, project_path, last_cwd, label, source="hub", conversation_id=""):
        timestamp = db.now_iso()
        with self._lock:
            self.conn.execute(
                "INSERT INTO conversations(session_id, project_path, last_cwd, label, source, "
                "conversation_id, created_at, last_used_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(session_id) DO UPDATE SET last_cwd = excluded.last_cwd, "
                "last_used_at = excluded.last_used_at, label = COALESCE(conversations.label, excluded.label), "
                "source = COALESCE(conversations.source, excluded.source), "
                "conversation_id = excluded.conversation_id",
                (session_id, project_path, last_cwd, label, source, conversation_id or "", timestamp, timestamp),
            )

    def get_conversation(self, session_id):
        with self._lock:
            row = self.conn.execute(
                "SELECT * FROM conversations WHERE session_id = ?", (session_id,)
            ).fetchone()
        return dict(row) if row else None

    def list_conversations(self, project_path=None, limit=50, source=None):
        clauses = []
        params = []
        if project_path:
            clauses.append("project_path = ?")
            params.append(project_path)
        if source:
            clauses.append("source = ?")
            params.append(source)
        where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
        with self._lock:
            rows = self.conn.execute(
                "SELECT * FROM conversations" + where + " ORDER BY last_used_at DESC LIMIT ?",
                (*params, max(1, int(limit))),
            ).fetchall()
        return [dict(row) for row in rows]

    def message_counts(self):
        """中枢队列各状态的消息数，供会话页概览显示。"""
        with self._lock:
            rows = self.conn.execute(
                "SELECT status, COUNT(*) AS n FROM messages GROUP BY status"
            ).fetchall()
        return {row["status"]: row["n"] for row in rows}
