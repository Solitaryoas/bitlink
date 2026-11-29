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


class StopTurnTest(unittest.TestCase):
    def test_unknown_turn_returns_false(self):
        self.assertFalse(chat.stop_turn(r"D:\\repo", "not-active"))

    def test_stop_kills_process_and_emits_cancelled(self):
        import threading

        reading = threading.Event()
        release = threading.Event()
        killed = []

        class BlockingProc:
            def __init__(self):
                self.pid = 2468
                self.returncode = None
                self.stderr = iter([])

                class Stdout:
                    def __iter__(self_inner):
                        return self_inner

                    def __next__(self_inner):
                        reading.set()
                        release.wait(5)
                        raise StopIteration

                self.stdout = Stdout()

            def wait(self):
                return self.returncode

        proc = BlockingProc()

        def terminate(target):
            killed.append(target.pid)
            target.returncode = -9
            release.set()

        seen = []
        result = []

        def run():
            result.append(chat.run_turn({}, r"D:\\repo", None, "hi", seen.append, turn_id="turn-stop"))

        with mock.patch.object(chat.subprocess, "Popen", return_value=proc), \
                mock.patch.object(chat, "_terminate_process", side_effect=terminate):
            thread = threading.Thread(target=run)
            thread.start()
            self.assertTrue(reading.wait(5))
            self.assertTrue(chat.stop_turn(r"D:\\repo", "turn-stop"))
            thread.join(5)
            self.assertFalse(thread.is_alive())

        self.assertEqual(killed, [2468])
        self.assertEqual(seen[-1], {"type": "cancelled", "message": "已停止本轮生成"})
        self.assertEqual(result, [(None, None)])

    def test_emit_failure_terminates_process(self):
        proc = RunTurnTest()._fake_popen([json.dumps({"type": "text", "text": "partial"})])

        def broken_emit(_event):
            raise RuntimeError("client disconnected")

        with mock.patch.object(chat.subprocess, "Popen", return_value=proc), \
                mock.patch.object(chat, "_terminate_process") as terminate:
            with self.assertRaisesRegex(RuntimeError, "client disconnected"):
                chat.run_turn({}, r"D:\\repo", None, "hi", broken_emit, turn_id="turn-disconnect")
        terminate.assert_called_once_with(proc)


class ModelAndModeTest(unittest.TestCase):
    def test_default_model_from_config(self):
        config = {"chat": {"provider": "magpie", "model": "wb/default"}}
        cmd = chat.build_command(config, r"D:\repo", None, "hi")
        self.assertEqual(cmd["model"], "wb/default")
        self.assertIn("model: wb/default", cmd["patch_text"])

    def test_explicit_model_overrides(self):
        cmd = chat.build_command({}, r"D:\repo", None, "hi", model="workbuddy/glm-5.4")
        self.assertEqual(cmd["model"], "workbuddy/glm-5.4")
        self.assertIn("model: workbuddy/glm-5.4", cmd["patch_text"])
        # provider 仍来自配置，不被 model 里的斜杠带偏
        self.assertIn("provider: magpie", cmd["patch_text"])

    def test_permission_mode_in_argv(self):
        cmd = chat.build_command({}, r"D:\repo", None, "hi", permission_mode="read-only")
        idx = cmd["argv"].index("--permission-mode")
        self.assertEqual(cmd["argv"][idx + 1], "read-only")

    def test_illegal_permission_mode_falls_back_to_default(self):
        cmd = chat.build_command({}, r"D:\repo", None, "hi", permission_mode="root")
        idx = cmd["argv"].index("--permission-mode")
        self.assertEqual(cmd["argv"][idx + 1], chat.DEFAULT_PERMISSION_MODE)

    def test_empty_model_falls_back_to_config(self):
        config = {"chat": {"provider": "magpie", "model": "wb/default"}}
        cmd = chat.build_command(config, r"D:\repo", None, "hi", model="   ")
        self.assertEqual(cmd["model"], "wb/default")

    def test_extra_dirs_added(self):
        cmd = chat.build_command({}, r"D:\repo", None, "hi", extra_dirs=[r"D:\repo\.git"])
        self.assertIn("--add-dir", cmd["argv"])
        idx = cmd["argv"].index("--add-dir")
        self.assertEqual(cmd["argv"][idx + 1], r"D:\repo\.git")


class ComposeUserTextTest(unittest.TestCase):
    def test_no_attachments_returns_text(self):
        self.assertEqual(chat.compose_user_text("hi", []), "hi")
        self.assertEqual(chat.compose_user_text("hi", None), "hi")

    def test_attachments_prefixed_with_paths(self):
        out = chat.compose_user_text("描述这张图", [r"D:\tmp\a.png", r"D:\tmp\b.png"])
        self.assertIn("描述这张图", out)
        self.assertIn(r"D:\tmp\a.png", out)
        self.assertIn(r"D:\tmp\b.png", out)
        self.assertTrue(out.index(r"D:\tmp\a.png") < out.index("描述这张图"))

    def test_blank_attachment_paths_ignored(self):
        out = chat.compose_user_text("hi", ["", None, r"D:\tmp\a.png"])
        self.assertIn(r"D:\tmp\a.png", out)
        self.assertEqual(out.count("- "), 1)


class AvailableModelsTest(unittest.TestCase):
    def test_default_model_marked(self):
        models = chat.available_models({"chat": {"provider": "magpie", "model": "workbuddy/glm-5.4"}})
        defaults = [m for m in models if m["default"]]
        self.assertEqual(len(defaults), 1)
        self.assertEqual(defaults[0]["id"], "workbuddy/glm-5.4")

    def test_all_have_id_and_label(self):
        for m in chat.available_models():
            self.assertTrue(m["id"])
            self.assertTrue(m["label"])


if __name__ == "__main__":
    unittest.main()
