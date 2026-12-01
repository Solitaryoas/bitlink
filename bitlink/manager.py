"""常驻调度 Manager：用确定性代码巡检并守护每个项目的 daemon。

它不是 AI，也不做任何任务规划或改动代码。它只做四件事：

1. 定时扫描本机所有已初始化的 BitLink 项目；
2. 为每个项目启动一个 `Daemon`，由 daemon 继续负责领取就绪卡、并发上限、
   优先级排序、依赖门控和失败重试；
3. 在 `<BITLINK_HOME>/manager.json` 写入巡检快照（哪些项目在跑、槽位多少、
   队列积压多少），在 `manager-events.jsonl` 追加关键事件；
4. 发现 daemon 异常退出时按有上限的次数重启，超过上限就停下来并写明原因。

对话页和中枢只负责提交需求；任务怎么排队、什么时候跑、失败怎么重试，全部由
这里的代码推进，模型不参与调度。
"""

import json
import os
import threading
import time
from datetime import datetime, timezone

from bitlink import config as config_module
from bitlink import daemon as daemon_module
from bitlink import hub as hub_module
from bitlink import live as live_module

STATE_FILENAME = "manager.json"
EVENTS_FILENAME = "manager-events.jsonl"
MAX_EVENTS = 300
EVENTS_RETURN_LIMIT = 40
STALE_SECONDS = 15.0


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _parse_time(value):
    if not value:
        return None
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return None


def _project_key(path):
    return os.path.normcase(os.path.realpath(os.path.abspath(path or ".")))


def _state_path(home=None):
    return os.path.join(home or config_module.home_dir(), STATE_FILENAME)


def _events_path(home=None):
    return os.path.join(home or config_module.home_dir(), EVENTS_FILENAME)


def _default_snapshot():
    return {
        "running": False,
        "stale": False,
        "pid": None,
        "started_at": None,
        "generated_at": None,
        "last_heartbeat": None,
        "interval_seconds": 2.0,
        "max_restarts": 3,
        "projects": [],
        "totals": {
            "projects": 0,
            "running_projects": 0,
            "running_tasks": 0,
            "review_tasks": 0,
            "ready_tasks": 0,
            "blocked_tasks": 0,
            "failed_tasks": 0,
            "active_slots": 0,
            "concurrency": 0,
        },
        "events": [],
    }


def _read_events(home=None):
    path = _events_path(home)
    if not os.path.isfile(path):
        return []
    try:
        with open(path, "r", encoding="utf-8") as handle:
            lines = handle.readlines()
    except OSError:
        return []
    events = []
    for line in lines[-EVENTS_RETURN_LIMIT:]:
        line = line.strip()
        if not line:
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(item, dict):
            events.append(item)
    return events


def _atomic_write(path, payload):
    """写巡检快照；Windows 上目标文件被读取方短暂占用时退化为原地重写。

    快照只是可观测性数据，不能因为一次文件锁就退出整个调度进程。
    """
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    temp = f"{path}.tmp-{os.getpid()}-{threading.get_ident()}"
    with open(temp, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    for attempt in range(10):
        try:
            os.replace(temp, path)
            return
        except PermissionError:
            # 读取方打开文件时未共享删除权限，replace 会拿到 WinError 5；
            # 退让一小段时间再试，通常几十毫秒内读取就会结束。
            time.sleep(0.02 * (attempt + 1))
    # 仍然锁着就原地重写：快照很小，短暂非原子也好过丢心跳/崩溃。
    try:
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
    except OSError:
        pass
    finally:
        try:
            os.remove(temp)
        except OSError:
            pass


def status_snapshot(home=None):
    """读取 manager 写入的巡检快照；没有 manager 进程时返回空状态。"""
    path = _state_path(home)
    if not os.path.isfile(path):
        return _default_snapshot()
    try:
        with open(path, "r", encoding="utf-8") as handle:
            payload = json.load(handle)
    except (OSError, json.JSONDecodeError):
        snapshot = _default_snapshot()
        snapshot["error"] = "manager.json 无法读取"
        return snapshot
    if not isinstance(payload, dict):
        return _default_snapshot()
    snapshot = _default_snapshot()
    snapshot.update(payload)
    if not isinstance(snapshot.get("projects"), list):
        snapshot["projects"] = []
    if not isinstance(snapshot.get("events"), list):
        snapshot["events"] = []
    heartbeat = _parse_time(snapshot.get("last_heartbeat"))
    stale = bool(snapshot.get("running")) and (
        heartbeat is None or time.time() - heartbeat > max(STALE_SECONDS, float(snapshot.get("interval_seconds") or 2.0) * 3)
    )
    snapshot["stale"] = stale
    if stale:
        snapshot["running"] = False
    snapshot["events"] = _read_events(home)
    return snapshot


class Manager:
    """守护多个项目 daemon 的常驻进程。

    一个项目仍然只有一个 `Daemon`（以及它自己的 `daemon.lock`）；Manager 不绕过
    daemon 的并发/优先级/重试逻辑，只负责把 daemon 常驻化、巡检并把状态写出来。
    """

    def __init__(
        self,
        projects_provider=None,
        daemon_factory=None,
        config_loader=None,
        project_paths=None,
        interval_seconds=2.0,
        max_restarts=3,
        concurrency_override=None,
        home=None,
        sleep_fn=time.sleep,
        max_iterations=None,
    ):
        self.home = os.path.abspath(home or config_module.home_dir())
        self.projects_provider = projects_provider or (lambda: hub_module.scan_projects(home=self.home))
        self.daemon_factory = daemon_factory or daemon_module.Daemon
        self.config_loader = config_loader or (lambda project_path: config_module.load_config(project_path))
        self.project_paths = (
            {_project_key(path) for path in project_paths} if project_paths else None
        )
        self.interval_seconds = max(0.2, float(interval_seconds))
        self.max_restarts = max(0, int(max_restarts))
        self.concurrency_override = concurrency_override
        self.sleep_fn = sleep_fn
        self.max_iterations = max_iterations

        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._states = {}
        self._started_at = None
        self._iterations = 0
        self._lock_file = daemon_module.DaemonLock(os.path.join(self.home, "manager.lock"))

    # --- lifecycle ------------------------------------------------------

    def run(self):
        """常驻主循环；Ctrl+C 或 stop() 后终止所有子 daemon。"""
        if not self._lock_file.acquire():
            raise daemon_module.AlreadyRunning(
                f"已有 manager 实例持有锁：{self._lock_file.path}"
            )
        self._started_at = _now()
        self._write_state([])
        self._record("manager.started", "调度 Manager 启动")
        try:
            while not self._stop_event.is_set():
                self.poll_once()
                self._iterations += 1
                if self.max_iterations is not None and self._iterations >= self.max_iterations:
                    break
                self._stop_event.wait(self.interval_seconds)
        except KeyboardInterrupt:
            self.stop()
        finally:
            self._shutdown()
            # 保留最后一轮项目快照，停止后仍能在会话页看到各项目最后状态；
            # 只把 running 标成 false，不把项目列表清空。
            try:
                entries = [self._project_status(project) for project in self._discover_projects()]
            except Exception:  # noqa: BLE001 - 停止路径不能因为扫描失败而丢状态
                entries = []
            self._write_state(entries, running=False)
            self._record("manager.stopped", "调度 Manager 停止")
            self._lock_file.release()

    def stop(self):
        self._stop_event.set()
        with self._lock:
            daemons = list(self._states.values())
        for state in daemons:
            daemon = state.get("daemon")
            if daemon is not None:
                try:
                    daemon.stop()
                except Exception:  # noqa: BLE001 - 停止路径不能互相拖垮
                    pass

    def poll_once(self):
        """扫描一次项目、补齐/重启 daemon，并写出一份巡检快照。"""
        projects = self._discover_projects()
        now = time.time()
        with self._lock:
            current_keys = {_project_key(project["path"]) for project in projects}
            removed = [key for key in self._states if key not in current_keys]
            for key in removed:
                state = self._states.pop(key)
                daemon = state.get("daemon")
                if daemon is not None:
                    try:
                        daemon.stop()
                    except Exception:  # noqa: BLE001
                        pass
                self._record(
                    "project.removed",
                    f"项目已从清单移除，停止守护：{state.get('name') or key}",
                    project_name=state.get("name"),
                    project_path=state.get("path"),
                )

        for project in projects:
            key = _project_key(project["path"])
            with self._lock:
                state = self._states.get(key)
            if state is None:
                self._start_project(project)
                continue
            if not state["thread"].is_alive():
                if self._stop_event.is_set() or state["state"] in ("failed", "external"):
                    continue
                if now < float(state.get("next_retry_at") or 0):
                    continue
                restart_count = int(state.get("restart_count") or 0)
                if restart_count >= self.max_restarts:
                    with self._lock:
                        state["state"] = "failed"
                        state["error"] = state.get("error") or "daemon 多次异常退出"
                    self._record(
                        "daemon.gave_up",
                        f"daemon 连续异常 {restart_count} 次，已停止重启",
                        project_name=project["name"],
                        project_path=project["path"],
                    )
                    continue
                self._record(
                    "daemon.restart",
                    f"daemon 已退出，第 {restart_count + 1} 次重启",
                    project_name=project["name"],
                    project_path=project["path"],
                )
                self._start_project(project, restart_count=restart_count + 1)

        entries = [self._project_status(project) for project in projects]
        self._write_state(entries)
        self._record_status_changes(entries)

    # --- project lifecycle ---------------------------------------------

    def _discover_projects(self):
        try:
            projects = self.projects_provider()
        except Exception as exc:  # noqa: BLE001 - 巡检进程不能因一次扫描失败退出
            self._record("manager.scan_error", f"扫描项目失败：{type(exc).__name__}: {exc}")
            return []
        result = []
        for project in projects or []:
            if not isinstance(project, dict) or not project.get("path"):
                continue
            if self.project_paths is not None and _project_key(project["path"]) not in self.project_paths:
                continue
            result.append(project)
        return result

    def _start_project(self, project, restart_count=0):
        key = _project_key(project["path"])
        try:
            config = self.config_loader(project["path"])
            if self.concurrency_override is not None:
                config["concurrency"] = max(1, int(self.concurrency_override))
            daemon = self.daemon_factory(config)
        except Exception as exc:  # noqa: BLE001 - 配置错误要写进可见状态，而不是让 manager 死掉
            with self._lock:
                self._states[key] = {
                    "daemon": None,
                    "thread": _DeadThread(),
                    "state": "error",
                    "error": f"{type(exc).__name__}: {exc}",
                    "restart_count": restart_count,
                    "started_at": _now(),
                    "name": project.get("name") or "",
                    "path": project.get("path") or "",
                    "concurrency": 0,
                }
            self._record(
                "daemon.config_error",
                f"项目配置无法启动 daemon：{type(exc).__name__}: {exc}",
                project_name=project.get("name"),
                project_path=project.get("path"),
            )
            return

        thread = threading.Thread(
            target=self._run_daemon,
            args=(key, project, daemon),
            name=f"bitlink-manager-{project.get('name') or key[:8]}",
            daemon=True,
        )
        with self._lock:
            self._states[key] = {
                "daemon": daemon,
                "thread": thread,
                "state": "starting",
                "error": None,
                "restart_count": restart_count,
                "started_at": _now(),
                "name": project.get("name") or "",
                "path": project.get("path") or "",
                "concurrency": int(config.get("concurrency") or 0),
            }
        thread.start()
        self._record(
            "daemon.started",
            f"项目 daemon 已启动（并发 {config.get('concurrency') or 0}）",
            project_name=project.get("name"),
            project_path=project.get("path"),
        )

    def _run_daemon(self, key, project, daemon):
        with self._lock:
            state = self._states.get(key)
            if state is not None:
                state["state"] = "running"
        try:
            daemon.run()
            with self._lock:
                state = self._states.get(key)
                if state is not None:
                    state["state"] = "stopped"
                    if not self._stop_event.is_set():
                        state["error"] = "daemon 已退出"
            if not self._stop_event.is_set():
                self._record(
                    "daemon.exited",
                    "daemon 正常退出",
                    project_name=project.get("name"),
                    project_path=project.get("path"),
                )
        except daemon_module.AlreadyRunning as exc:
            with self._lock:
                state = self._states.get(key)
                if state is not None:
                    state["state"] = "external"
                    state["error"] = str(exc)
                    state["next_retry_at"] = time.time() + 60
            self._record(
                "daemon.external",
                f"项目已有其它 daemon 在跑：{exc}",
                project_name=project.get("name"),
                project_path=project.get("path"),
            )
        except Exception as exc:  # noqa: BLE001 - daemon 线程异常要落盘
            with self._lock:
                state = self._states.get(key)
                if state is not None:
                    state["state"] = "error"
                    state["error"] = f"{type(exc).__name__}: {exc}"
            self._record(
                "daemon.error",
                f"daemon 异常退出：{type(exc).__name__}: {exc}",
                project_name=project.get("name"),
                project_path=project.get("path"),
            )

    # --- status ---------------------------------------------------------

    def _project_status(self, project):
        key = _project_key(project["path"])
        with self._lock:
            state = self._states.get(key, {})
            thread = state.get("thread")
            entry = {
                "path": project["path"],
                "name": project["name"],
                "data_dir": project["data_dir"],
                "state": state.get("state", "starting"),
                "thread_alive": bool(thread and thread.is_alive()),
                "restart_count": int(state.get("restart_count") or 0),
                "concurrency": int(state.get("concurrency") or 0),
                "started_at": state.get("started_at"),
                "error": state.get("error"),
                "stats": None,
                "slots": None,
            }
        try:
            snapshot = live_module.project_snapshot(project)
        except Exception as exc:  # noqa: BLE001 - 单个项目读库失败不阻断整份巡检
            entry["error"] = f"{type(exc).__name__}: {exc}"
            return entry
        if snapshot.get("error"):
            entry["error"] = snapshot["error"]
        stats = snapshot.get("stats") or {}
        by_status = stats.get("by_status") or {}
        tasks = snapshot.get("tasks") or []
        ready_tasks = [task for task in tasks if task.get("status") == "ready"]
        entry["stats"] = {
            "tasks_total": stats.get("tasks_total", len(tasks)),
            "by_status": by_status,
            "ready": len(ready_tasks),
            "oldest_ready_at": min(
                (task.get("created_at") for task in ready_tasks if task.get("created_at")),
                default=None,
            ),
        }
        total = entry["concurrency"] or 0
        used = int(by_status.get("running", 0)) + int(by_status.get("review", 0))
        entry["slots"] = {"used": used, "total": total, "free": max(0, total - used)}
        return entry

    def _record_status_changes(self, entries):
        with self._lock:
            previous = getattr(self, "_previous_entries", {})
            current = {entry["path"]: entry for entry in entries}
        for path, entry in current.items():
            old = previous.get(path)
            if old is None:
                continue
            old_status = (old.get("stats") or {}).get("by_status") or {}
            new_status = (entry.get("stats") or {}).get("by_status") or {}
            if old_status != new_status:
                old_running = int(old_status.get("running", 0)) + int(old_status.get("review", 0))
                new_running = int(new_status.get("running", 0)) + int(new_status.get("review", 0))
                if new_running or old_running:
                    self._record(
                        "queue.changed",
                        f"队列变化：执行 {old_running} -> {new_running}，"
                        f"待派发 {int(new_status.get('ready', 0))}，"
                        f"失败 {int(new_status.get('failed', 0))}",
                        project_name=entry.get("name"),
                        project_path=entry.get("path"),
                    )
        with self._lock:
            self._previous_entries = current

    def _write_state(self, entries, running=None):
        totals = {
            "projects": len(entries),
            "running_projects": sum(1 for entry in entries if entry.get("thread_alive")),
            "running_tasks": sum(
                int(((entry.get("stats") or {}).get("by_status") or {}).get("running", 0))
                for entry in entries
            ),
            "review_tasks": sum(
                int(((entry.get("stats") or {}).get("by_status") or {}).get("review", 0))
                for entry in entries
            ),
            "ready_tasks": sum(int(((entry.get("stats") or {}).get("ready") or 0)) for entry in entries),
            "blocked_tasks": sum(
                int(((entry.get("stats") or {}).get("by_status") or {}).get("blocked", 0))
                for entry in entries
            ),
            "failed_tasks": sum(
                int(((entry.get("stats") or {}).get("by_status") or {}).get("failed", 0))
                for entry in entries
            ),
            "active_slots": sum(int(((entry.get("slots") or {}).get("used") or 0)) for entry in entries),
            "concurrency": sum(int(((entry.get("slots") or {}).get("total") or 0)) for entry in entries),
        }
        is_running = True if running is None else bool(running)
        payload = {
            "running": is_running,
            "pid": os.getpid() if is_running else None,
            "started_at": self._started_at,
            "generated_at": _now(),
            "last_heartbeat": _now(),
            "interval_seconds": self.interval_seconds,
            "max_restarts": self.max_restarts,
            "projects": entries,
            "totals": totals,
        }
        _atomic_write(_state_path(self.home), payload)

    def _record(self, kind, message, project_name=None, project_path=None):
        event = {
            "at": _now(),
            "kind": kind,
            "message": message,
            "project_name": project_name or "",
            "project_path": project_path or "",
        }
        path = _events_path(self.home)
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            lines = []
            if os.path.isfile(path):
                with open(path, "r", encoding="utf-8") as handle:
                    lines = handle.readlines()
            lines.append(json.dumps(event, ensure_ascii=False) + "\n")
            if len(lines) > MAX_EVENTS:
                lines = lines[-MAX_EVENTS:]
            temp = f"{path}.tmp-{os.getpid()}-{threading.get_ident()}"
            with open(temp, "w", encoding="utf-8", newline="\n") as handle:
                handle.writelines(lines)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp, path)
        except OSError:
            pass

    def _shutdown(self):
        self._stop_event.set()
        with self._lock:
            states = list(self._states.values())
        for state in states:
            daemon = state.get("daemon")
            if daemon is not None:
                try:
                    daemon.stop()
                except Exception:  # noqa: BLE001
                    pass
        for state in states:
            thread = state.get("thread")
            if thread is not None and thread.is_alive():
                thread.join(timeout=5)


class _DeadThread:
    """配置失败时占位，让状态渲染逻辑不用特判 `thread=None`。"""

    def is_alive(self):
        return False
