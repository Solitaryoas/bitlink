"""本地 HTTP 入口：消息先落库即返回，后台单线程串行判定与执行。"""

import json
import mimetypes
import os
import queue
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

from bitlink import dashboard as dashboard_module
from bitlink import chat as chat_module
from bitlink import config as config_module
from bitlink import db as db_module
from bitlink import gitinfo as gitinfo_module
from bitlink import gitops as gitops_module
from bitlink import gitwatch as gitwatch_module
from bitlink import hub as hub_module
from bitlink import live as live_module
from bitlink import mcp as mcp_module
from bitlink import pipeline as pipeline_module
from bitlink import report as report_module
from bitlink import router as router_module
from bitlink import sessions as sessions_module

WORKER_INTERVAL = 0.5
MAX_BODY = 64 * 1024
MAX_UPLOAD = 20 * 1024 * 1024  # 单个附件上限 20MB
MAX_DIFF_BYTES = 512 * 1024  # 单次 diff 返回上限，避免把整份大 patch 推给浏览器
SSE_HEARTBEAT_SECONDS = 15


class _ChatAborted(Exception):
    """客户端断开 SSE 连接时用来中止对话流。"""


class Worker:
    """串行消费 messages 表；一条消息从判定到执行结束才处理后一条。"""
    def __init__(self, store, router, interval=WORKER_INTERVAL):
        self.store = store
        self.router = router
        self.interval = interval
        self._stop = threading.Event()
        self._thread = None
        self._last_error = None

    def run_once(self):
        """取出并处理一条消息；没有待处理消息时返回 None。"""
        message = self.store.claim_next_message()
        if message is None:
            return None
        try:
            return self.router.process(message)
        except Exception as exc:  # 失败已由 Router 落库
            self._last_error = f"{type(exc).__name__}: {exc}"
            return None

    def _loop(self):
        while not self._stop.is_set():
            try:
                processed = self.run_once()
            except Exception as exc:  # noqa: BLE001 - 认领失败（DB 锁超时等）不能拖死整个 worker
                self._last_error = f"{type(exc).__name__}: {exc}"
                processed = None
            if processed is None:
                self._stop.wait(self.interval)

    def start(self):
        self._thread = threading.Thread(target=self._loop, name="bitlink-hub-worker", daemon=True)
        self._thread.start()
        return self

    def stop(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)

    @property
    def last_error(self):
        return self._last_error


def _json_bytes(payload):
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


def _todo_payload(todo):
    """SQLite 里 done 存 0/1，出参统一成布尔，前端不用猜。"""
    if not todo:
        return None
    payload = dict(todo)
    payload["done"] = bool(payload.get("done"))
    return payload


def _is_git_dir(path):
    """目录本身是否是 git 仓库（worktree 的 .git 是文件，不是目录）。"""
    marker = os.path.join(path, ".git")
    return os.path.isdir(marker) or os.path.isfile(marker)


def _is_loopback(address):
    """回环地址判定：只有同机客户端才允许不带 token 写。"""
    if not address:
        return False
    host = address[0] if isinstance(address, tuple) else str(address)
    host = host.split("%", 1)[0]
    if host in ("127.0.0.1", "::1", "localhost"):
        return True
    if host.startswith("::ffff:"):
        host = host[len("::ffff:") :]
    return host.startswith("127.")


def _normalized_path(path):
    return os.path.normcase(os.path.realpath(os.path.abspath(path)))


def _cwd_allowed(project, cwd):
    """对话 cwd 只允许项目仓库本身或它的 worktree，避免变成任意目录执行器。"""
    try:
        target = _normalized_path(cwd)
    except OSError:
        return False
    roots = [project["path"], os.path.join(project["data_dir"], "worktrees")]
    for root in roots:
        try:
            allowed = _normalized_path(root)
        except OSError:
            continue
        if target == allowed or target.startswith(allowed + os.sep):
            return True
    return False


def make_handler(store, watcher=None, web_root=None, auth_token=None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "BitLinkHub/1.0"
        _watcher = watcher
        _web_root = web_root
        _auth_token = auth_token
        _chat_sessions = {}  # (项目, 指挥会话) → dsh session id，跨请求续多轮

        def log_message(self, fmt, *args):  # 不往 stderr 刷访问日志
            return

        def _send(self, code, payload):
            body = _json_bytes(payload)
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _send_internal_error(self):
            try:
                self._send(500, {"error": "internal"})
            except OSError:
                pass

        def _read_body(self):
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            if length > MAX_BODY:
                raise ValueError("请求体过大")
            raw = self.rfile.read(length)
            try:
                payload = json.loads(raw.decode("utf-8-sig"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ValueError(f"请求体不是合法 JSON：{exc}") from exc
            if not isinstance(payload, dict):
                raise ValueError("请求体顶层必须是对象")
            return payload

        def do_GET(self):
            try:
                self._handle_get()
            except Exception:  # noqa: BLE001 - 未预期错误也必须回 JSON，不把 traceback 留给客户端
                self._send_internal_error()

        def _handle_get(self):
            path = self.path.split("?", 1)[0].rstrip("/") or "/"
            if path == "/health":
                return self._send(200, {"ok": True})
            if path == "/api/chat/options":
                return self._send(200, {
                    "models": chat_module.available_models(),
                    "permission_modes": list(chat_module.PERMISSION_MODES),
                    "default_permission_mode": chat_module.DEFAULT_PERMISSION_MODE,
                })
            if path == "/projects":
                return self._send(
                    200,
                    {
                        "projects": hub_module.scan_projects(),
                        "conversations": store.list_conversations(),
                    },
                )
            if path == "/messages":
                return self._send(200, {"messages": store.list_messages()})
            if path.startswith("/messages/"):
                message_id = path[len("/messages/") :]
                message = store.get_message(message_id)
                if message is None:
                    return self._send(404, {"error": "messages.not_found"})
                return self._send(
                    200,
                    {"message": message, "decision": store.get_decision(message_id)},
                )
            if path == "/api/board":
                return self._send(200, self._board_snapshot())
            if path == "/api/fs":
                return self._list_dirs()
            if path == "/api/todos":
                return self._todos()
            if path == "/api/mcp":
                return self._send(200, mcp_module.snapshot())
            if path == "/api/sessions":
                return self._send(200, sessions_module.snapshot(store))
            if path == "/api/events":
                return self._stream_events()
            if path == "/api/git":
                return self._send_git_status()
            if path == "/api/git/diff":
                return self._send_git_diff()
            if path == "/api/git/log":
                return self._send_git_log()
            if path == "/api/git/events":
                return self._stream_git_events()
            if path == "/api/git/commit/diff":
                return self._send_git_commit_diff()
            if path == "/api/git/commit":
                return self._send_git_commit()
            if path.startswith("/api/tasks/") and path.endswith("/logs"):
                return self._send_task_logs(path[len("/api/tasks/") : -len("/logs")])
            if path.startswith("/api/tasks/") and path.endswith("/events"):
                return self._send_task_events(path[len("/api/tasks/") : -len("/events")])
            if path.startswith("/api/tasks/") and path.endswith("/diff"):
                return self._send_task_diff(path[len("/api/tasks/") : -len("/diff")])
            if path.startswith("/api/tasks/") and path.endswith("/report"):
                return self._send_task_report(path[len("/api/tasks/") : -len("/report")])
            if path.startswith("/api/tasks/") and path.endswith("/live"):
                return self._send_task_live(path[len("/api/tasks/") : -len("/live")])
            if path.startswith("/api/tasks/"):
                return self._send_task_detail(path[len("/api/tasks/") :])
            if not path.startswith("/api/") and path != "/health":
                if self._serve_static(path):
                    return
            return self._send(404, {"error": "not_found"})

        def _board_snapshot(self):
            snapshot = self._watcher.current()
            if snapshot.get("generated_at") is None:
                snapshot = live_module.board_snapshot()
            return snapshot

        # --- todos ------------------------------------------------------

        def _todos(self):
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            project = self._find_project((params.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            try:
                conn = db_module.connect(project["data_dir"])
            except Exception:  # noqa: BLE001
                return self._send_internal_error()
            try:
                db_module.migrate(conn)
                todos = db_module.Repository(conn).list_todos()
            finally:
                conn.close()
            return self._send(200, {"todos": [_todo_payload(item) for item in todos]})

        def _create_todo(self):
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            try:
                payload = self._read_body()
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            title = (payload.get("title") or "").strip()
            if not title:
                return self._send(400, {"error": "todos.title_required", "detail": "title 不能为空"})
            if len(title) > 200:
                return self._send(400, {"error": "todos.title_too_long", "detail": "title 最多 200 字"})
            source = payload.get("source") if payload.get("source") in ("user", "ai") else "user"
            project = self._find_project(payload.get("project") or "")
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project"})
            try:
                conn = db_module.connect(project["data_dir"])
            except Exception:  # noqa: BLE001
                return self._send_internal_error()
            try:
                db_module.migrate(conn)
                todo = db_module.Repository(conn).create_todo(title, source=source)
            finally:
                conn.close()
            return self._send(201, {"todo": _todo_payload(todo)})

        def _todo_action(self, todo_id):
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            try:
                payload = self._read_body()
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            action = payload.get("action")
            if action not in ("toggle", "delete"):
                return self._send(400, {"error": "action.invalid", "detail": "action 只能是 toggle 或 delete"})
            project = self._find_project(payload.get("project") or "")
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project"})
            try:
                conn = db_module.connect(project["data_dir"])
            except Exception:  # noqa: BLE001
                return self._send_internal_error()
            try:
                db_module.migrate(conn)
                repo = db_module.Repository(conn)
                todo = repo.get_todo(todo_id)
                if todo is None:
                    return self._send(404, {"error": "todos.not_found"})
                if action == "delete":
                    repo.delete_todo(todo_id)
                    return self._send(200, {"deleted": True})
                todo = repo.update_todo(todo_id, done=not bool(todo["done"]))
            finally:
                conn.close()
            return self._send(200, {"todo": _todo_payload(todo)})

        def _send_task_detail(self, task_id):
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            wanted = (params.get("project") or [""])[0]
            project = self._find_project(wanted)
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            try:
                conn = live_module._open_readonly(project["data_dir"])
            except Exception:  # noqa: BLE001 - 库打不开是环境问题，兜成 500
                return self._send_internal_error()
            try:
                detail = dashboard_module.task_detail(conn, task_id)
                pipeline = pipeline_module.load(conn, project["data_dir"], detail) if detail is not None else None
            finally:
                conn.close()
            if detail is None:
                return self._send(404, {"error": "tasks.not_found"})
            return self._send(200, {"project": project, "task": detail, "pipeline": pipeline})

        def _send_task_report(self, task_id):
            """某次尝试的执行报告：复审工作台用 evidence 做验收标准的自动证据。"""
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            wanted = (params.get("project") or [""])[0]
            project = self._find_project(wanted)
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            try:
                conn = live_module._open_readonly(project["data_dir"])
            except Exception:  # noqa: BLE001
                return self._send_internal_error()
            try:
                detail = dashboard_module.task_detail(conn, task_id)
            finally:
                conn.close()
            if detail is None:
                return self._send(404, {"error": "tasks.not_found"})

            raw_attempt = (params.get("attempt") or [""])[0]
            attempts = detail.get("attempts") or []
            if raw_attempt:
                try:
                    attempt_no = int(raw_attempt)
                except ValueError:
                    return self._send(400, {"error": "attempt.invalid", "detail": "attempt 必须是整数"})
            else:
                attempt_no = max((int(item["attempt_no"]) for item in attempts), default=None)
            attempt = next(
                (item for item in attempts if int(item["attempt_no"]) == attempt_no), None
            )
            base = {
                "task_id": task_id,
                "attempt_no": attempt_no,
                "available": False,
                "status": None,
                "summary": "",
                "evidence": [],
                "files_changed": [],
                "blockers": [],
                "error": None,
            }
            if attempt_no is None:
                base["error"] = "attempt_missing"
                return self._send(200, base)
            report_path = (attempt or {}).get("report_path") or os.path.join(
                project["data_dir"], "attempts", task_id, str(attempt_no), "report.json"
            )
            if not os.path.isfile(report_path):
                base["error"] = "report_missing"
                return self._send(200, base)
            try:
                if os.path.getsize(report_path) > MAX_DIFF_BYTES:
                    base["error"] = "report_too_large"
                    return self._send(200, base)
            except OSError:
                base["error"] = "report_invalid"
                return self._send(200, base)
            payload, error = report_module.load_report(report_path, persist=False)
            if payload is None:
                base["error"] = error or "report_invalid"
                return self._send(200, base)
            return self._send(
                200,
                {
                    **base,
                    "available": True,
                    "status": payload.get("status"),
                    "summary": payload.get("summary") or "",
                    "evidence": payload.get("evidence") or [],
                    "files_changed": payload.get("files_changed") or [],
                    "blockers": payload.get("blockers") or [],
                },
            )

        def _send_task_live(self, task_id):
            """详情页轮询用：任务、状态事件、流水线与执行日志一次取齐。

            详情页打开一张执行中的卡时每隔一两秒拉一次；三样数据分开拉会让
            「阶段」和「日志」来自不同时刻，流水线亮着执行、日志却已经是复审的。
            """
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            wanted = (params.get("project") or [""])[0]
            project = self._find_project(wanted)
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            try:
                conn = live_module._open_readonly(project["data_dir"])
            except Exception:  # noqa: BLE001 - 库打不开是环境问题，兜成 500
                return self._send_internal_error()
            try:
                detail = dashboard_module.task_detail(conn, task_id)
                events = dashboard_module.task_events(conn, task_id) if detail is not None else None
                pipeline = pipeline_module.load(conn, project["data_dir"], detail) if detail is not None else None
            finally:
                conn.close()
            if detail is None:
                return self._send(404, {"error": "tasks.not_found"})
            return self._send(
                200,
                {"project": project, "task": detail, "events": events, "pipeline": pipeline, "generated_at": live_module._now()},
            )

        def _send_task_events(self, task_id):
            """一张卡的事件流：动态页读它，不占看板快照的带宽。"""
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            wanted = (params.get("project") or [""])[0]
            project = self._find_project(wanted)
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            try:
                conn = live_module._open_readonly(project["data_dir"])
            except Exception:  # noqa: BLE001 - 库打不开是环境问题，兜成 500
                return self._send_internal_error()
            try:
                events = dashboard_module.task_events(conn, task_id)
            finally:
                conn.close()
            if events is None:
                return self._send(404, {"error": "tasks.not_found"})
            return self._send(200, {"events": events})

        def _send_task_diff(self, task_id):
            """某次尝试的 diff：复审工作台直接读 worker 已落盘的 diff.patch。

            不复用 worktree 现场执行 git，避免和正在跑的 agent 抢索引；执行阶段
            还没进入复审时文件不存在，前端据此显示「本轮暂无 diff」。
            """
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            wanted = (params.get("project") or [""])[0]
            project = self._find_project(wanted)
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            try:
                conn = live_module._open_readonly(project["data_dir"])
            except Exception:  # noqa: BLE001
                return self._send_internal_error()
            try:
                detail = dashboard_module.task_detail(conn, task_id)
            finally:
                conn.close()
            if detail is None:
                return self._send(404, {"error": "tasks.not_found"})

            raw_attempt = (params.get("attempt") or [""])[0]
            attempts = detail.get("attempts") or []
            if raw_attempt:
                try:
                    attempt_no = int(raw_attempt)
                except ValueError:
                    return self._send(400, {"error": "attempt.invalid", "detail": "attempt 必须是整数"})
            else:
                attempt_no = max((int(item["attempt_no"]) for item in attempts), default=None)
            if attempt_no is None:
                return self._send(
                    200,
                    {
                        "task_id": task_id,
                        "attempt_no": None,
                        "available": False,
                        "truncated": False,
                        "diff": "",
                        "base_commit": detail.get("base_commit"),
                        "commit_sha": detail.get("commit_sha"),
                        "worktree_path": detail.get("worktree_path"),
                        "generated_at": live_module._now(),
                    },
                )

            diff_path = os.path.join(
                project["data_dir"], "attempts", task_id, str(attempt_no), "diff.patch"
            )
            diff = ""
            available = False
            truncated = False
            if os.path.isfile(diff_path):
                try:
                    with open(diff_path, "r", encoding="utf-8", errors="replace") as handle:
                        diff = handle.read(MAX_DIFF_BYTES + 1)
                    truncated = len(diff) > MAX_DIFF_BYTES
                    diff = diff[:MAX_DIFF_BYTES]
                    available = True
                except OSError:
                    available = False
            return self._send(
                200,
                {
                    "task_id": task_id,
                    "attempt_no": attempt_no,
                    "available": available,
                    "truncated": truncated,
                    "diff": diff,
                    "base_commit": detail.get("base_commit"),
                    "commit_sha": detail.get("commit_sha"),
                    "worktree_path": detail.get("worktree_path"),
                    "generated_at": live_module._now(),
                },
            )

        def _git_target(self, params, project):
            """只允许项目根目录和该项目已登记的 worktree，避免读项目外的仓库。"""
            raw = (params.get("path") or [""])[0]
            target = os.path.realpath(os.path.abspath(raw or project["path"]))

            def normalize(value):
                return os.path.normcase(os.path.realpath(os.path.abspath(value)))

            allowed = {normalize(project["path"])}
            try:
                conn = live_module._open_readonly(project["data_dir"])
            except Exception:  # noqa: BLE001 - 库打不开时至少允许项目根目录
                conn = None
            if conn is not None:
                try:
                    for row in conn.execute(
                        "SELECT worktree_path FROM tasks WHERE worktree_path IS NOT NULL AND worktree_path <> ''"
                    ):
                        allowed.add(normalize(row[0]))
                finally:
                    conn.close()
            if normalize(target) not in allowed:
                return None
            return target

        def _send_git_status(self):
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            project = self._find_project((params.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            target = self._git_target(params, project)
            if target is None:
                return self._send(403, {"error": "git.path_forbidden", "detail": "只能读取项目或其 worktree"})
            lite = (params.get("lite") or [""])[0].lower() in ("1", "true", "yes")
            if (params.get("refresh") or [""])[0].lower() in ("1", "true", "yes"):
                # 手动刷新要绕过缓存：index 事件被忽略，外部暂存等改动靠这里兜底。
                gitinfo_module.invalidate(target)
            # 先挂上文件监听：status 只有在被监听时才走缓存。
            gitwatch_module.ensure(target)
            try:
                payload = gitinfo_module.status(target, lite=lite)
            except gitinfo_module.GitInfoError as exc:
                return self._send(400, {"error": exc.reason, "detail": str(exc)})
            return self._send(200, payload)

        def _send_git_diff(self):
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            project = self._find_project((params.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            target = self._git_target(params, project)
            if target is None:
                return self._send(403, {"error": "git.path_forbidden", "detail": "只能读取项目或其 worktree"})
            file_name = (params.get("file") or [""])[0]
            if not file_name:
                return self._send(400, {"error": "file.required", "detail": "缺少 file 参数"})
            raw_staged = (params.get("staged") or [""])[0].lower()
            staged = None
            if raw_staged in ("1", "true", "yes"):
                staged = True
            elif raw_staged in ("0", "false", "no"):
                staged = False
            try:
                payload = gitinfo_module.file_diff(target, file_name, staged=staged)
            except gitinfo_module.GitInfoError as exc:
                return self._send(400, {"error": exc.reason, "detail": str(exc)})
            return self._send(200, payload)

        def _send_git_log(self):
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            project = self._find_project((params.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            target = self._git_target(params, project)
            if target is None:
                return self._send(403, {"error": "git.path_forbidden", "detail": "只能读取项目或其 worktree"})
            try:
                limit = int((params.get("limit") or ["80"])[0])
            except ValueError:
                return self._send(400, {"error": "limit.invalid", "detail": "limit 必须是整数"})
            all_branches = (params.get("all") or [""])[0].lower() in ("1", "true", "yes")
            try:
                payload = gitinfo_module.graph(target, limit=limit, all_branches=all_branches)
            except gitinfo_module.GitInfoError as exc:
                return self._send(400, {"error": exc.reason, "detail": str(exc)})
            return self._send(200, payload)

        def _send_git_commit(self):
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            project = self._find_project((params.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            target = self._git_target(params, project)
            if target is None:
                return self._send(403, {"error": "git.path_forbidden", "detail": "只能读取项目或其 worktree"})
            sha = (params.get("sha") or [""])[0]
            if not sha:
                return self._send(400, {"error": "sha.required", "detail": "缺少 sha 参数"})
            try:
                payload = gitinfo_module.commit_detail(target, sha)
            except gitinfo_module.GitInfoError as exc:
                code = 404 if exc.reason == "sha_not_found" else 400
                return self._send(code, {"error": exc.reason, "detail": str(exc)})
            return self._send(200, payload)

        def _send_git_commit_diff(self):
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            project = self._find_project((params.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            target = self._git_target(params, project)
            if target is None:
                return self._send(403, {"error": "git.path_forbidden", "detail": "只能读取项目或其 worktree"})
            sha = (params.get("sha") or [""])[0]
            if not sha:
                return self._send(400, {"error": "sha.required", "detail": "缺少 sha 参数"})
            file_name = (params.get("file") or [""])[0]
            if not file_name:
                return self._send(400, {"error": "file.required", "detail": "缺少 file 参数"})
            try:
                payload = gitinfo_module.commit_file_diff(target, sha, file_name)
            except gitinfo_module.GitInfoError as exc:
                code = 404 if exc.reason == "sha_not_found" else 400
                return self._send(code, {"error": exc.reason, "detail": str(exc)})
            return self._send(200, payload)

        def _git_action(self):
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            try:
                payload = self._read_body()
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            project = self._find_project(payload.get("project") or "")
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project"})
            target = self._git_target({"path": [payload.get("path") or ""]}, project)
            if target is None:
                return self._send(403, {"error": "git.path_forbidden", "detail": "只能操作项目或其 worktree"})
            action = payload.get("action")
            try:
                result = gitops_module.run_action(target, action, payload)
            except gitops_module.GitActionError as exc:
                return self._send(exc.code, {"error": exc.reason, "detail": str(exc)})
            except gitinfo_module.GitInfoError as exc:
                return self._send(400, {"error": exc.reason, "detail": str(exc)})
            return self._send(200, result)

        def _send_task_logs(self, task_id):
            """执行 / 复审会话的日志尾部：右侧 Terminal 面板按拍轮询。"""
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            project = self._find_project((params.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            stream = (params.get("stream") or ["exec"])[0]
            if stream not in ("exec", "review"):
                return self._send(400, {"error": "stream.invalid", "detail": "stream 只能是 exec 或 review"})
            try:
                limit = int((params.get("limit") or ["120"])[0])
            except ValueError:
                return self._send(400, {"error": "limit.invalid", "detail": "limit 必须是整数"})
            limit = max(20, min(limit, 500))
            try:
                conn = live_module._open_readonly(project["data_dir"])
            except Exception:  # noqa: BLE001
                return self._send_internal_error()
            try:
                detail = dashboard_module.task_detail(conn, task_id)
            finally:
                conn.close()
            if detail is None:
                return self._send(404, {"error": "tasks.not_found"})

            raw_attempt = (params.get("attempt") or [""])[0]
            attempts = detail.get("attempts") or []
            if raw_attempt:
                try:
                    attempt_no = int(raw_attempt)
                except ValueError:
                    return self._send(400, {"error": "attempt.invalid", "detail": "attempt 必须是整数"})
            else:
                attempt_no = max((int(item["attempt_no"]) for item in attempts), default=None)
            attempt = next(
                (item for item in attempts if int(item["attempt_no"]) == attempt_no), None
            )
            attempt_dir = os.path.join(
                project["data_dir"], "attempts", task_id, str(attempt_no)
            )
            if stream == "exec":
                log_path = (attempt or {}).get("exec_jsonl_path") or os.path.join(
                    attempt_dir, "events.jsonl"
                )
            else:
                log_path = (attempt or {}).get("review_jsonl_path") or os.path.join(
                    attempt_dir, "review.jsonl"
                )
            log = pipeline_module.read_log(log_path)
            if log is None:
                return self._send(
                    200,
                    {
                        "task_id": task_id,
                        "attempt_no": attempt_no,
                        "stream": stream,
                        "available": False,
                        "entries": [],
                        "truncated": False,
                        "updated_at": None,
                    },
                )
            entries = log["entries"][-limit:]
            return self._send(
                200,
                {
                    "task_id": task_id,
                    "attempt_no": attempt_no,
                    "stream": stream,
                    "available": True,
                    "entries": entries,
                    "truncated": bool(log.get("truncated")) or len(log["entries"]) > limit,
                    "updated_at": log.get("updated_at"),
                    "size": log.get("size"),
                    "counts": log.get("counts") or {},
                },
            )

        @staticmethod
        def _find_project(wanted):
            target = os.path.normcase(os.path.realpath(os.path.abspath(wanted)))
            for project in hub_module.scan_projects():
                candidates = (project["path"], project["data_dir"], project["name"])
                for candidate in candidates:
                    if os.path.normcase(os.path.realpath(os.path.abspath(candidate))) == target:
                        return project
            return None

        def _list_dirs(self):
            """目录浏览器：只允许本机访问，返回当前目录的直接子目录。"""
            if not _is_loopback(self.client_address):
                return self._send(
                    403, {"error": "fs.forbidden", "detail": "目录浏览只允许本机访问"}
                )
            query = parse_qs(self.path.split("?", 1)[1]) if "?" in self.path else {}
            wanted = (query.get("path") or [""])[0].strip()
            if not wanted:
                entries = []
                if os.name == "nt":
                    import string

                    for letter in string.ascii_uppercase:
                        root = "%s:\\" % letter
                        if os.path.isdir(root):
                            entries.append({"name": root, "path": root, "is_git": False})
                else:
                    entries.append({"name": "/", "path": "/", "is_git": False})
                return self._send(200, {"path": "", "parent": None, "entries": entries})

            target = os.path.abspath(os.path.expanduser(wanted))
            if not os.path.isdir(target):
                return self._send(
                    400, {"error": "fs.not_directory", "detail": "目录不存在：%s" % target}
                )
            entries = []
            try:
                names = sorted(os.listdir(target), key=str.lower)
            except OSError as exc:
                return self._send(400, {"error": "fs.unreadable", "detail": str(exc)})
            for name in names:
                full = os.path.join(target, name)
                if not os.path.isdir(full):
                    continue
                entries.append(
                    {
                        "name": name,
                        "path": full,
                        "is_git": _is_git_dir(full),
                    }
                )
                if len(entries) >= 500:
                    break
            parent = os.path.dirname(target.rstrip("\\/")) or None
            return self._send(
                200,
                {
                    "path": target,
                    "parent": parent,
                    "is_git": _is_git_dir(target),
                    "entries": entries,
                },
            )

        def _create_project(self):
            """看板里直接添加工作区：校验 git 仓库并写项目元信息，等价 bitlink init。"""
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            try:
                payload = self._read_body()
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            wanted = (payload.get("path") or "").strip()
            if not wanted:
                return self._send(400, {"error": "path.required", "detail": "缺少仓库路径"})
            target = os.path.abspath(os.path.expanduser(wanted))
            if not os.path.isdir(target):
                return self._send(
                    400, {"error": "path.invalid", "detail": "目录不存在：%s" % target}
                )
            try:
                project_root = config_module.git_toplevel(target)
                base_ref = config_module.git_head(project_root)
            except config_module.ConfigError as exc:
                return self._send(
                    400, {"error": "project.not_git", "detail": str(exc)}
                )

            normalized = os.path.normcase(os.path.realpath(project_root))
            for project in hub_module.scan_projects():
                if os.path.normcase(os.path.realpath(project["path"])) == normalized:
                    return self._send(200, {"project": {**project, "created": False}})

            data_dir = config_module.default_data_dir(project_root)
            os.makedirs(data_dir, exist_ok=True)
            repo = db_module.Repository(db_module.connect(data_dir))
            try:
                db_module.migrate(repo.conn)
                repo.set_meta("project_root", project_root)
                repo.set_meta("base_ref", base_ref)
            finally:
                repo.close()

            project = {
                "path": project_root,
                "name": os.path.basename(project_root.rstrip("\\/")),
                "data_dir": data_dir,
            }
            try:
                # 立刻重算快照，浏览器不用等下一次轮询才看到新项目。
                self._watcher.refresh()
            except Exception:  # noqa: BLE001 - 刷新失败不影响初始化结果
                pass
            return self._send(200, {"project": {**project, "created": True}})

        def _stream_events(self):
            """SSE：先推当前快照，之后每次变更推一份新快照。"""
            watcher = self._watcher
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            channel = watcher.subscribe()
            try:
                while True:
                    try:
                        event = channel.get(timeout=SSE_HEARTBEAT_SECONDS)
                    except queue.Empty:
                        self.wfile.write(b": keep-alive\n\n")
                        self.wfile.flush()
                        continue
                    body = json.dumps(event, ensure_ascii=False)
                    self.wfile.write(
                        ("event: %s\ndata: %s\n\n" % (event.get("type", "message"), body)).encode("utf-8")
                    )
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                watcher.unsubscribe(channel)

        def _stream_git_events(self):
            """SSE：工作区有文件变化时推一个版本号，前端据此重拉快照。

            连上先推当前版本，避免客户端在连接建立前漏掉一次变更。
            """
            query = self.path.split("?", 1)[1] if "?" in self.path else ""
            params = parse_qs(query)
            project = self._find_project((params.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project 参数"})
            target = self._git_target(params, project)
            if target is None:
                return self._send(403, {"error": "git.path_forbidden", "detail": "只能读取项目或其 worktree"})

            gitwatch_module.ensure(target)
            root = os.path.realpath(target)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            channel = gitwatch_module.WATCHER.subscribe(root)
            try:
                self.wfile.write(
                    ("event: git\ndata: %s\n\n" % json.dumps({"version": gitwatch_module.version(root)})).encode("utf-8")
                )
                self.wfile.flush()
                while True:
                    try:
                        version = channel.get(timeout=SSE_HEARTBEAT_SECONDS)
                    except queue.Empty:
                        self.wfile.write(b": keep-alive\n\n")
                        self.wfile.flush()
                        continue
                    self.wfile.write(
                        ("event: git\ndata: %s\n\n" % json.dumps({"version": version})).encode("utf-8")
                    )
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                gitwatch_module.WATCHER.unsubscribe(root, channel)

        def _serve_static(self, path):
            """把 `web/dist` 当静态站点；没构建时返回 False，让调用方回 404 JSON。"""
            root = self._web_root
            if not root:
                return False
            relative = path.lstrip("/")
            if not relative:
                relative = "index.html"
            candidate = os.path.normpath(os.path.join(root, relative))
            if not candidate.startswith(os.path.abspath(root) + os.sep) and candidate != os.path.abspath(root):
                return False
            if not os.path.isfile(candidate):
                # 前端路由（如 /board/xxx）回 index.html，交给客户端路由
                if "." in os.path.basename(relative):
                    return False
                candidate = os.path.join(root, "index.html")
                if not os.path.isfile(candidate):
                    return False
            mime, _ = mimetypes.guess_type(candidate)
            with open(candidate, "rb") as handle:
                body = handle.read()
            self.send_response(200)
            self.send_header("Content-Type", (mime or "application/octet-stream") + ("; charset=utf-8" if (mime or "").startswith("text/") or mime == "application/javascript" else ""))
            self.send_header("Content-Length", str(len(body)))
            # 前端包名带 hash，但 index.html 不带：index 不能缓存，否则改了前端看不到
            self.send_header(
                "Cache-Control", "no-store" if candidate.endswith("index.html") else "public, max-age=31536000, immutable"
            )
            self.end_headers()
            self.wfile.write(body)
            return True

        def do_POST(self):
            try:
                self._handle_post()
            except Exception:  # noqa: BLE001 - 同上，兜成 500 JSON
                self._send_internal_error()

        def _write_allowed(self):
            """同机客户端直接放行；跨机必须带 token，且服务端确实配了 token。"""
            if _is_loopback(self.client_address):
                return True, ""
            if not self._auth_token:
                return False, "服务绑在非回环地址但没配 serve.token，写操作已拒绝"
            provided = self.headers.get("X-BitLink-Token") or ""
            if provided == self._auth_token:
                return True, ""
            return False, "缺少或错误的 X-BitLink-Token"

        def _task_action(self, task_id):
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            try:
                payload = self._read_body()
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            action = payload.get("action")
            if not isinstance(action, str) or not action:
                return self._send(400, {"error": "action 必须是非空字符串"})
            note = payload.get("note") or ""
            reason_text = payload.get("reason") or ""
            if not isinstance(note, str) or not isinstance(reason_text, str):
                return self._send(400, {"error": "note/reason 必须是字符串"})

            project = self._find_project((payload.get("project") or ""))
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project"})
            try:
                conn = db_module.connect(project["data_dir"])
            except Exception:  # noqa: BLE001 - 库打不开是环境问题，兜成 500
                return self._send_internal_error()
            try:
                from bitlink import actions as actions_module

                repo = db_module.Repository(conn)
                try:
                    result = actions_module.apply_action(
                        repo, task_id, action, reason=reason_text, note=note
                    )
                except actions_module.ActionError as exc:
                    code = 404 if exc.code == "tasks.not_found" else 409 if exc.code == "state.not_allowed" else 400
                    return self._send(code, {"error": exc.code, "detail": exc.message})
            finally:
                conn.close()
            return self._send(200, {"result": result})

        def _chat(self):
            """对话 / 派发：chat 跑一轮 dsh，dispatch 让 planner 拆卡，均用 SSE 回推。"""
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            try:
                payload = self._read_body()
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            text = (payload.get("text") or "").strip()
            if not text:
                return self._send(400, {"error": "text 不能为空"})
            project = self._find_project(payload.get("project") or "")
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project"})
            cwd = payload.get("cwd") or project["path"]
            if not isinstance(cwd, str) or not cwd.strip() or not os.path.isdir(cwd):
                return self._send(400, {"error": "cwd.invalid", "detail": "cwd 必须是存在的目录"})
            if not _cwd_allowed(project, cwd):
                return self._send(
                    400,
                    {"error": "cwd.forbidden", "detail": "cwd 只能是项目仓库或其 worktree"},
                )
            try:
                config = config_module.load_config(project["path"])
            except Exception:  # noqa: BLE001 - 配置读不到就用默认（chat 段一定有默认值）
                config = dict(config_module.DEFAULTS)
            mode = payload.get("mode") or "chat"
            if mode not in ("chat", "dispatch"):
                return self._send(
                    400, {"error": "mode.invalid", "detail": "mode 只能是 chat 或 dispatch"}
                )
            # 指挥会话 id：同一项目可开多个独立会话，各自一条 dsh 上下文，互不串味。
            # 缺省 "" 兼容旧的单会话调用。
            conversation_id = payload.get("conversation_id") or ""
            if not isinstance(conversation_id, str):
                return self._send(400, {"error": "conversation_id 必须是字符串"})
            session_key = (chat_module.conversation_key(cwd), conversation_id)

            turn_id = payload.get("turn_id")
            if turn_id is not None and (not isinstance(turn_id, str) or not turn_id.strip()):
                return self._send(400, {"error": "turn_id 必须是非空字符串"})
            attachments = payload.get("attachments") or []
            if not isinstance(attachments, list):
                attachments = []
            attachments = [a for a in attachments if isinstance(a, str) and a]
            user_text = chat_module.compose_user_text(text, attachments)

            if mode == "dispatch":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True

                def emit_dispatch(event):
                    body = json.dumps(event, ensure_ascii=False)
                    try:
                        self.wfile.write(
                            ("event: %s\ndata: %s\n\n" % (event.get("type", "message"), body)).encode("utf-8")
                        )
                        self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError, OSError):
                        raise _ChatAborted()

                try:
                    emit_dispatch({"type": "status", "message": "正在拆解任务卡…"})
                    result = router_module.dispatch_task(
                        project, user_text, message_id=turn_id
                    )
                    emit_dispatch(
                        {
                            "type": "cards",
                            "cards": result.get("card_details") or [],
                            "message": result["note"],
                            "warnings": result.get("warnings") or [],
                        }
                    )
                    emit_dispatch({"type": "final", "text": result["note"]})
                except _ChatAborted:
                    return
                except Exception as exc:  # noqa: BLE001 - 规划失败要如实回给前端
                    try:
                        emit_dispatch({"type": "error", "message": str(exc)})
                    except _ChatAborted:
                        pass
                return

            session_id = self._chat_sessions.get(session_key)
            model = payload.get("model")
            permission_mode = payload.get("permission_mode")
            # 附件放在项目外的 _chat 目录，read-only 等模式下 agent 读不到；
            # 把每个附件所在目录作为 --add-dir 授权进来，任何权限模式都能读。
            extra_dirs = sorted({os.path.dirname(a) for a in attachments if a})

            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

            def emit(event):
                body = json.dumps(event, ensure_ascii=False)
                try:
                    self.wfile.write(
                        ("event: %s\ndata: %s\n\n" % (event.get("type", "message"), body)).encode("utf-8")
                    )
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    raise _ChatAborted()

            try:
                final, resolved = chat_module.run_turn(
                    config, cwd, session_id, user_text, emit,
                    model=model, permission_mode=permission_mode,
                    extra_dirs=extra_dirs, turn_id=turn_id,
                )
            except _ChatAborted:
                return
            except Exception as exc:  # noqa: BLE001 - 对话失败要如实回给前端
                try:
                    emit({"type": "error", "message": str(exc)})
                except _ChatAborted:
                    pass
                return
            if resolved:
                self._chat_sessions[session_key] = resolved
                # 对话页的 dsh 会话登记到中枢会话表，会话页才能看见；
                # source="chat" 让它不会被 router 当作 codex 会话去 resume。
                # conversation_id 让重启后能按指挥会话各自恢复上下文。
                try:
                    store.upsert_conversation(
                        resolved, project["path"], cwd, project["name"], source="chat",
                        conversation_id=conversation_id,
                    )
                except Exception:  # noqa: BLE001 - 登记失败不影响这轮对话
                    pass
            return

        def _chat_fork(self):
            """原生分支：在父会话的指定轮次处复制 dsh 日志前缀，登记新的指挥会话。

            与前端「摘要模拟」分支不同，这里产出的是一条真正的 seeded dsh 会话，
            后续 --session-id 恢复时会把父会话历史当作继承前缀，上下文完整一致。
            """
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            try:
                payload = self._read_body()
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            project = self._find_project(payload.get("project") or "")
            if project is None:
                return self._send(
                    400, {"error": "project.required", "detail": "缺少或无法识别 project"}
                )
            parent_conv = payload.get("parent_conversation_id")
            new_conv = payload.get("conversation_id")
            if not isinstance(parent_conv, str) or not isinstance(new_conv, str) or not new_conv:
                return self._send(
                    400,
                    {"error": "fork.bad_request", "detail": "需要 parent_conversation_id 与新的 conversation_id"},
                )
            at_turn = payload.get("at_turn")
            if at_turn is not None and (
                isinstance(at_turn, bool) or not isinstance(at_turn, int) or at_turn < 1
            ):
                return self._send(
                    400, {"error": "fork.bad_turn", "detail": "at_turn 必须是正整数（1 起的轮次）"}
                )
            cwd = payload.get("cwd") or project["path"]
            if not isinstance(cwd, str) or not cwd.strip() or not os.path.isdir(cwd):
                return self._send(400, {"error": "cwd.invalid", "detail": "cwd 必须是存在的目录"})
            if not _cwd_allowed(project, cwd):
                return self._send(
                    400, {"error": "cwd.forbidden", "detail": "cwd 只能是项目仓库或其 worktree"}
                )

            parent_session = self._chat_sessions.get(
                (chat_module.conversation_key(cwd), parent_conv)
            )
            if not parent_session:
                return self._send(
                    409,
                    {
                        "error": "fork.no_parent_session",
                        "detail": "父会话还没有 dsh 会话，无法原生分支",
                    },
                )
            from bitlink import sessionfork as sessionfork_module

            new_session = chat_module.new_session_id()
            try:
                info = sessionfork_module.fork_session(
                    parent_session, new_session, at_turn=at_turn, cwd=cwd
                )
            except sessionfork_module.ForkError as exc:
                return self._send(409, {"error": exc.code, "detail": exc.message})
            except OSError as exc:
                return self._send(409, {"error": "fork.io", "detail": str(exc)})
            self._chat_sessions[(chat_module.conversation_key(cwd), new_conv)] = new_session
            try:
                store.upsert_conversation(
                    new_session, project["path"], cwd, project["name"], source="chat",
                    conversation_id=new_conv,
                )
            except Exception:  # noqa: BLE001 - 登记失败不影响分支本身
                pass
            return self._send(
                200,
                {
                    "session_id": new_session,
                    "parent_session_id": parent_session,
                    "conversation_id": new_conv,
                    "boundary": info.get("boundary"),
                    "cwd": info.get("cwd") or cwd,
                },
            )

        def _chat_stop(self):
            """停止指定项目的一轮对话；只结束对应 turn 的 dsh 进程树。

            turn_id 全局唯一（前端生成），按项目即可定位；conversation_id 仅用于
            与请求侧字段对齐，不影响停哪一轮。
            """
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            try:
                payload = self._read_body()
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            turn_id = payload.get("turn_id")
            if not isinstance(turn_id, str) or not turn_id.strip():
                return self._send(400, {"error": "turn_id 必须是非空字符串"})
            project = self._find_project(payload.get("project") or "")
            if project is None:
                return self._send(400, {"error": "project.required", "detail": "缺少或无法识别 project"})
            cwd = payload.get("cwd") or project["path"]
            if not isinstance(cwd, str) or not cwd.strip() or not os.path.isdir(cwd):
                return self._send(400, {"error": "cwd.invalid", "detail": "cwd 必须是存在的目录"})
            if not _cwd_allowed(project, cwd):
                return self._send(
                    400,
                    {"error": "cwd.forbidden", "detail": "cwd 只能是项目仓库或其 worktree"},
                )
            if not chat_module.stop_turn(cwd, turn_id):
                return self._send(404, {"error": "chat.not_active", "detail": "这轮对话已经结束或不存在"})
            return self._send(200, {"status": "stopping", "turn_id": turn_id})

        def _chat_upload(self):
            """附件上传：收原始字节，存到项目 _chat/attachments/ 下，回绝对路径。

            dsh headless 没有传图参数，但 agent 能 read 文本里的文件路径；前端把返回
            的绝对路径放进下一条 /api/chat 的 attachments 里即可。
            """
            allowed, reason = self._write_allowed()
            if not allowed:
                return self._send(403, {"error": "write.forbidden", "detail": reason})
            from urllib.parse import parse_qs, urlparse
            import uuid as _uuid

            query = parse_qs(urlparse(self.path).query)
            project = self._find_project((query.get("project") or [""])[0])
            if project is None:
                return self._send(400, {"error": "project.required"})
            filename = (query.get("name") or ["upload.bin"])[0]
            # 只留 basename，防路径穿越
            filename = os.path.basename(filename) or "upload.bin"
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return self._send(400, {"error": "empty.body"})
            if length > MAX_UPLOAD:
                return self._send(413, {"error": "upload.too_large", "detail": "单个附件上限 %d 字节" % MAX_UPLOAD})
            raw = self.rfile.read(length)
            dest_dir = os.path.join(
                chat_module.scratch_dir_for(project["path"]), "attachments", _uuid.uuid4().hex[:8]
            )
            os.makedirs(dest_dir, exist_ok=True)
            dest = os.path.join(dest_dir, filename)
            try:
                with open(dest, "wb") as handle:
                    handle.write(raw)
            except OSError as exc:
                return self._send(500, {"error": "upload.write_failed", "detail": str(exc)})
            return self._send(200, {"path": os.path.abspath(dest), "name": filename, "size": len(raw)})

        def _handle_post(self):
            path = self.path.split("?", 1)[0].rstrip("/") or "/"
            if path.startswith("/api/tasks/") and path.endswith("/actions"):
                task_id = path[len("/api/tasks/") : -len("/actions")]
                return self._task_action(task_id)
            if path.startswith("/api/todos/") and path.endswith("/actions"):
                todo_id = path[len("/api/todos/") : -len("/actions")]
                return self._todo_action(todo_id)
            if path == "/api/todos":
                return self._create_todo()
            if path == "/api/projects":
                return self._create_project()
            if path == "/api/chat":
                return self._chat()
            if path == "/api/chat/fork":
                return self._chat_fork()
            if path == "/api/chat/stop":
                return self._chat_stop()
            if path == "/api/chat/upload":
                return self._chat_upload()
            if path == "/api/git/action":
                return self._git_action()
            if path != "/say":
                return self._send(404, {"error": "not_found"})
            try:
                payload = self._read_body()
                text = (payload.get("text") or "").strip()
                if not text:
                    return self._send(400, {"error": "text 不能为空"})
                project_hint = payload.get("project")
                if project_hint is not None and not isinstance(project_hint, str):
                    return self._send(400, {"error": "project 必须是字符串"})
                message_id = store.add_message(text, project_hint)
            except ValueError as exc:
                return self._send(400, {"error": str(exc)})
            return self._send(202, {"message_id": message_id, "status": "pending"})

    # 服务重启后从 hub 恢复对话页的 dsh 会话，让「常驻会话」不因重启丢上下文。
    try:
        restored = store.list_conversations(limit=500, source="chat")
    except Exception:  # noqa: BLE001 - 旧库或测试桩没有该方法时不影响启动
        restored = []
    for conversation in reversed(restored):
        project_path = conversation.get("project_path")
        session_id = conversation.get("session_id")
        if project_path and session_id:
            conv_id = conversation.get("conversation_id") or ""
            Handler._chat_sessions[(chat_module.conversation_key(project_path), conv_id)] = session_id

    return Handler


def make_server(store, router, host="127.0.0.1", port=8788, watcher=None, web_root=None, auth_token=None):
    if watcher is None:
        watcher = live_module.Watcher().start()
    if web_root is None:
        web_root = live_module.static_root()
    handler = make_handler(store, watcher=watcher, web_root=web_root, auth_token=auth_token)
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    worker = Worker(store, router).start()
    server.worker = worker
    server.watcher = watcher
    return server


def serve(store, router, host="127.0.0.1", port=8788, web_root=None, auth_token=None):
    server = make_server(store, router, host, port, web_root=web_root, auth_token=auth_token)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.worker.stop()
        server.watcher.stop()
        gitwatch_module.stop()
        server.server_close()
