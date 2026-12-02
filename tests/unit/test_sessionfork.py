"""DSH 原生 fork：复制前缀、写继承标记、补齐切口处未收尾事件。"""

import json
import os
import tempfile
import unittest
from unittest import mock

from bitlink import sessionfork


def _header(session_id, cwd):
    return {
        "type": "session",
        "version": 4,
        "id": session_id,
        "createdAt": 1,
        "cwd": cwd,
        "isSeeded": False,
        "delegationDepth": 0,
    }


def _event(kind, seq, data, **extra):
    return {"type": kind, "seq": seq, "time": 1000 + seq, "data": data, **extra}


class SessionForkTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.env = mock.patch.dict(os.environ, {"DSH_HOME": self.tmp.name})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.cwd = os.path.join(self.tmp.name, "repo")
        os.makedirs(self.cwd, exist_ok=True)

    def _write_parent(self, session_id, events):
        folder = os.path.join(
            self.tmp.name,
            "sessions",
            sessionfork.project_key(self.cwd),
            sessionfork.encode_segment(session_id),
        )
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, "session.v4.jsonl")
        lines = [_header(session_id, self.cwd)] + events
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            for line in lines:
                handle.write(json.dumps(line, ensure_ascii=False) + "\n")
        return path

    def test_balanced_turn_only_copies_prefix_and_marks_cut(self):
        events = [
            _event("turn/start", 0, {"turn": 1}),
            _event("step/start", 1, {"turn": 1, "step": 1}),
            _event("step/end", 2, {"turn": 1, "step": 1}),
            _event("turn/end", 3, {"turn": 1, "reason": {"kind": "done"}}),
            _event("turn/start", 4, {"turn": 2}),
        ]
        self._write_parent("session-parent", events)

        info = sessionfork.fork_session("session-parent", "session-child", at_turn=1, cwd=self.cwd)

        self.assertEqual(info["boundary"], 3)
        with open(info["path"], "r", encoding="utf-8") as handle:
            lines = [json.loads(line) for line in handle if line.strip()]
        self.assertIs(lines[0]["isSeeded"], True)
        self.assertEqual(lines[0]["parentSession"], "session-parent")
        self.assertEqual(lines[0]["id"], "session-child")
        self.assertEqual([item["seq"] for item in lines[1:]], [0, 1, 2, 3, 4])
        self.assertEqual(lines[-1]["type"], "session/end-seed")
        self.assertEqual(lines[-1]["data"], {"inherited": True})

    def test_open_tail_gets_forked_tool_result_and_turn_end(self):
        events = [
            _event("turn/start", 0, {"turn": 1}),
            _event("step/start", 1, {"turn": 1, "step": 1}),
            _event(
                "assistant/message",
                2,
                {
                    "turn": 1,
                    "step": 1,
                    "message": {
                        "role": "assistant",
                        "content": [{"type": "tool-call", "id": "c1", "name": "read", "input": {}}],
                    },
                },
            ),
            _event("tool/call", 3, {"callId": "c1"}),
        ]
        self._write_parent("session-parent", events)

        info = sessionfork.fork_session("session-parent", "session-child", cwd=self.cwd)
        with open(info["path"], "r", encoding="utf-8") as handle:
            lines = [json.loads(line) for line in handle if line.strip()]
        tail = lines[1:]
        # 前缀 0..3 + 继承标记 4，再补工具结果、step/end、turn/end
        self.assertEqual([item["seq"] for item in tail], [0, 1, 2, 3, 4, 5, 6, 7])
        result = tail[5]
        self.assertEqual(result["type"], "tool/result")
        self.assertEqual(result["data"]["message"]["toolCallId"], "c1")
        self.assertEqual(result["data"]["error"]["code"], "TOOL_OUTCOME_UNKNOWN")
        self.assertEqual(tail[6]["type"], "step/end")
        self.assertEqual(tail[7]["type"], "turn/end")
        self.assertEqual(tail[7]["data"]["reason"], {"kind": "forked"})

    def test_unknown_turn_is_rejected(self):
        self._write_parent(
            "session-parent",
            [_event("turn/start", 0, {"turn": 1}), _event("turn/end", 1, {"turn": 1})],
        )
        with self.assertRaises(sessionfork.ForkError) as caught:
            sessionfork.fork_session("session-parent", "session-child", at_turn=3, cwd=self.cwd)
        self.assertEqual(caught.exception.code, "fork.turn_missing")

    def test_missing_parent_log_is_reported(self):
        with self.assertRaises(sessionfork.ForkError) as caught:
            sessionfork.fork_session("session-missing", "session-child", cwd=self.cwd)
        self.assertEqual(caught.exception.code, "fork.session_log_missing")


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
