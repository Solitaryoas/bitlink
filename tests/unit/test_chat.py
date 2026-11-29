"""chat.py 的单测：命令构造、session 续轮、事件透传。

不真的跑 dsh——真跑留给集成测试和人工验证，这里把 subprocess 换成桩。
"""

import json
import unittest
from unittest import mock

from bitlink import chat


class BuildCommandTest(unittest.TestCase):
    def test_first_turn_omits_session_id(self):
        cmd = chat.build_command({}, r"D:\repo", None, "你好")
        self.assertNotIn("--session-id", cmd["argv"])
        self.assertEqual(cmd["argv"][-1], "你好")
        self.assertIn("--json", cmd["argv"])
        self.assertIn("headless", cmd["argv"])

    def test_later_turn_passes_session_id(self):
        cmd = chat.build_command({}, r"D:\repo", "session-xyz", "再来")
        idx = cmd["argv"].index("--session-id")
        self.assertEqual(cmd["argv"][idx + 1], "session-xyz")

    def test_patch_carries_provider_and_model(self):
        config = {"chat": {"provider": "magpie", "model": "wb/x"}}
        cmd = chat.build_command(config, r"D:\repo", None, "hi")
        self.assertIn("provider: magpie", cmd["patch_text"])
        self.assertIn("model: wb/x", cmd["patch_text"])
        self.assertIn("agent-default-model", cmd["patch_text"])

    def test_approval_policy_from_config(self):
        cmd = chat.build_command({"chat": {"approval_policy": "ask"}}, r"D:\repo", None, "hi")
        idx = cmd["argv"].index("--approval-policy")
        self.assertEqual(cmd["argv"][idx + 1], "ask")


class RunTurnTest(unittest.TestCase):
    def _fake_popen(self, lines, returncode=0):
        class FakeStdout:
            def __iter__(self_inner):
                for item in lines:
                    yield item + "\n"

            def __next__(self_inner):
                raise StopIteration

        class FakeStderr:
            def __iter__(self_inner):
                return iter([])

        class FakeProc:
            def __init__(self_inner):
                self_inner.stdout = FakeStdout()
                self_inner.stderr = FakeStderr()
                self_inner.returncode = returncode

            def wait(self_inner):
                return returncode

            def kill(self_inner):
                pass

        return FakeProc()

    def test_events_are_forwarded_and_session_captured(self):
        lines = [
            json.dumps({"type": "session", "sessionId": "session-abc", "cwd": "D:/repo"}),
            json.dumps({"type": "text", "text": "hi"}),
            json.dumps({"type": "final", "sessionId": "session-abc", "reason": {"kind": "completed"}, "text": "hi"}),
        ]
        seen = []
        with mock.patch.object(chat.subprocess, "Popen", return_value=self._fake_popen(lines)):
            final, session = chat.run_turn({}, r"D:\repo", None, "hi", seen.append)
        types = [e["type"] for e in seen]
        self.assertEqual(types, ["session", "text", "final"])
        self.assertEqual(session, "session-abc")
        self.assertEqual(final["reason"]["kind"], "completed")

    def test_missing_final_emits_error(self):
        lines = [json.dumps({"type": "text", "text": "partial"})]
        seen = []
        with mock.patch.object(chat.subprocess, "Popen", return_value=self._fake_popen(lines)):
            final, session = chat.run_turn({}, r"D:\repo", None, "hi", seen.append)
        self.assertIsNone(final)
        self.assertEqual(seen[-1]["type"], "error")

    def test_spawn_failure_emits_error(self):
        seen = []
        with mock.patch.object(chat.subprocess, "Popen", side_effect=OSError("no dsh")):
            final, session = chat.run_turn({}, r"D:\repo", None, "hi", seen.append)
        self.assertIsNone(final)
        self.assertEqual(seen[0]["type"], "error")
        self.assertIn("dsh", seen[0]["message"])


if __name__ == "__main__":
    unittest.main()
