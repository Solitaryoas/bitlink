"""`bitlink say` 的执行范围：只跑自己这条消息，不动队列里别人的。"""

import os
import shutil
import tempfile
import unittest
from unittest import mock

from bitlink import cli, hub


class StubRouter:
    def __init__(self, store, finish=True):
        self.store = store
        self.finish = finish
        self.processed = []

    def process(self, message):
        self.processed.append(message["id"])
        if self.finish:
            self.store.set_message(message["id"], hub.MESSAGE_DONE)
        return {"mode": "new"}


class SayScopeTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="bitlink-home-")
        patcher = mock.patch.dict(os.environ, {hub.HOME_ENV: self.home})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.home, True)
        self.store = hub.HubStore.open()
        self.addCleanup(self.store.close)

    def test_only_claims_its_own_message(self):
        other = self.store.add_message("别人的消息")
        mine = self.store.add_message("我的消息")
        router = StubRouter(self.store)

        message = cli._wait_for_message(self.store, router, mine, timeout=5)

        self.assertEqual(message["status"], hub.MESSAGE_DONE)
        self.assertEqual(router.processed, [mine])
        self.assertEqual(self.store.get_message(other)["status"], hub.MESSAGE_PENDING)

    def test_already_claimed_message_times_out_without_stealing(self):
        mine = self.store.add_message("已被 serve 认领的消息")
        self.store.claim_message(mine)
        router = StubRouter(self.store)

        with self.assertRaises(cli.CliError) as ctx:
            cli._wait_for_message(self.store, router, mine, timeout=0)

        self.assertEqual(ctx.exception.code, cli.EXIT_STATE)
        self.assertEqual(router.processed, [])
        self.assertEqual(self.store.get_message(mine)["status"], hub.MESSAGE_CLASSIFYING)

    def test_router_failure_surfaces_real_error(self):
        mine = self.store.add_message("处理会炸的消息")

        class BrokenRouter:
            def process(self, message):
                raise RuntimeError("codex 不可用")

        with self.assertRaises(cli.CliError) as ctx:
            cli._wait_for_message(self.store, BrokenRouter(), mine, timeout=5)

        self.assertEqual(ctx.exception.code, cli.EXIT_STATE)
        self.assertIn("codex 不可用", str(ctx.exception))
        self.assertIn("classifying", str(ctx.exception))

    def test_failed_message_is_waited_out_not_raised(self):
        mine = self.store.add_message("执行失败的消息")

        class FailingRouter:
            def process(self, message):
                self.store_ref.set_message(message["id"], hub.MESSAGE_FAILED)

        failing = FailingRouter()
        failing.store_ref = self.store

        message = cli._wait_for_message(self.store, failing, mine, timeout=5)

        self.assertEqual(message["status"], hub.MESSAGE_FAILED)
        self.assertEqual(cli._say_exit_code({"message": message}), cli.EXIT_STATE)


class SayExitCodeTest(unittest.TestCase):
    def test_failed_message_exits_4(self):
        payload = {"message": {"id": "x", "status": hub.MESSAGE_FAILED}}
        self.assertEqual(cli._say_exit_code(payload), cli.EXIT_STATE)

    def test_done_message_exits_0(self):
        payload = {"message": {"id": "x", "status": hub.MESSAGE_DONE}}
        self.assertEqual(cli._say_exit_code(payload), cli.EXIT_OK)

    def test_no_wait_enqueue_exits_0(self):
        payload = {"message_id": "x", "status": hub.MESSAGE_PENDING}
        self.assertEqual(cli._say_exit_code(payload), cli.EXIT_OK)


if __name__ == "__main__":
    unittest.main()
