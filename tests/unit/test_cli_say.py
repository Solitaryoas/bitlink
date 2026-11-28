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

        self.assertEqual(ctx.exception.code, cli.EXIT_ENV)
        self.assertEqual(router.processed, [])
        self.assertEqual(self.store.get_message(mine)["status"], hub.MESSAGE_CLASSIFYING)


if __name__ == "__main__":
    unittest.main()
