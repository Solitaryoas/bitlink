"""本地 HTTP 入口：消息先落库即返回，后台单线程串行判定与执行。"""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from bitlink import hub as hub_module

WORKER_INTERVAL = 0.5
MAX_BODY = 64 * 1024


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


def make_handler(store):
    class Handler(BaseHTTPRequestHandler):
        server_version = "BitLinkHub/1.0"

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
            return self._send(404, {"error": "not_found"})

        def do_POST(self):
            try:
                self._handle_post()
            except Exception:  # noqa: BLE001 - 同上，兜成 500 JSON
                self._send_internal_error()

        def _handle_post(self):
            path = self.path.split("?", 1)[0].rstrip("/") or "/"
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

    return Handler


def make_server(store, router, host="127.0.0.1", port=8788):
    handler = make_handler(store)
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    worker = Worker(store, router).start()
    server.worker = worker
    return server


def serve(store, router, host="127.0.0.1", port=8788):
    server = make_server(store, router, host, port)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.worker.stop()
        server.server_close()
