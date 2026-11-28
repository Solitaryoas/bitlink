"""HTTP 入口：消息落库即返回，后台工作线程串行处理。"""

import http.client
import json
import os
import shutil
import tempfile
import time
import unittest
from unittest import mock

from bitlink import hub, server


class StubRouter:
    def __init__(self, store):
        self.store = store
        self.processed = []

    def process(self, message):
        self.processed.append(message["id"])
        self.store.set_message(message["id"], hub.MESSAGE_DONE)
        return {"mode": "new"}


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)

        self.store = hub.HubStore.open()
        self.router = StubRouter(self.store)
        self.httpd = server.make_server(self.store, self.router, port=0)
        self.port = self.httpd.server_address[1]
        self.thread = __import__("threading").Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()
        self.addCleanup(self._shutdown)

    def _shutdown(self):
        self.httpd.shutdown()
        self.httpd.worker.stop()
        self.httpd.server_close()
        self.store.close()

    def request(self, method, path, payload=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            body = None
            headers = {}
            if payload is not None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                headers["Content-Type"] = "application/json"
            conn.request(method, path, body=body, headers=headers)
            response = conn.getresponse()
            return response.status, json.loads(response.read().decode("utf-8"))
        finally:
            conn.close()

    def test_say_is_persisted_then_processed(self):
        status, payload = self.request("POST", "/say", {"text": "解释一下项目结构"})
        self.assertEqual(status, 202)
        self.assertEqual(payload["status"], "pending")
        message_id = payload["message_id"]

        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            status, detail = self.request("GET", f"/messages/{message_id}")
            if detail["message"]["status"] == hub.MESSAGE_DONE:
                break
            time.sleep(0.05)
        self.assertEqual(detail["message"]["status"], hub.MESSAGE_DONE)
        self.assertEqual(self.router.processed, [message_id])

    def test_empty_text_rejected(self):
        status, payload = self.request("POST", "/say", {"text": "   "})
        self.assertEqual(status, 400)

    def test_unknown_message_returns_404(self):
        status, _ = self.request("GET", "/messages/nope")
        self.assertEqual(status, 404)

    def test_projects_and_messages_endpoints(self):
        status, payload = self.request("GET", "/projects")
        self.assertEqual(status, 200)
        self.assertEqual(payload["projects"], [])
        status, payload = self.request("GET", "/messages")
        self.assertEqual(status, 200)
        self.assertEqual(payload["messages"], [])


if __name__ == "__main__":
    unittest.main()
