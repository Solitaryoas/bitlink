"""只读 MCP 清单：缺文件、坏 TOML、正常解析三种情况。"""

import os
import tempfile
import unittest

from bitlink import mcp


class McpSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="bitlink-mcp-")
        self.addCleanup(__import__("shutil").rmtree, self.dir, True)

    def write(self, text):
        path = os.path.join(self.dir, "config.toml")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)
        return path

    def test_missing_config_reports_unavailable(self):
        result = mcp.snapshot(os.path.join(self.dir, "missing.toml"))
        self.assertFalse(result["available"])
        self.assertEqual(result["error"], "config_missing")
        self.assertEqual(result["servers"], [])

    def test_invalid_toml_reports_error(self):
        path = self.write("[mcp_servers\n")
        result = mcp.snapshot(path)
        self.assertFalse(result["available"])
        self.assertTrue(result["error"].startswith("config_invalid:"))

    def test_lists_servers_sorted_with_env_keys_only(self):
        path = self.write(
            "[mcp_servers.zeta]\n"
            'command = "node"\n'
            'args = ["server.js", "--port", "9000"]\n'
            "[mcp_servers.zeta.env]\n"
            'TOKEN = "secret"\n'
            "\n"
            "[mcp_servers.alpha]\n"
            'url = "https://example.test/mcp"\n'
        )
        result = mcp.snapshot(path)
        self.assertTrue(result["available"])
        self.assertEqual([item["name"] for item in result["servers"]], ["alpha", "zeta"])
        alpha, zeta = result["servers"]
        self.assertEqual(alpha["url"], "https://example.test/mcp")
        self.assertEqual(zeta["command"], "node")
        self.assertEqual(zeta["args"], ["server.js", "--port", "9000"])
        self.assertEqual(zeta["env_keys"], ["TOKEN"])
        self.assertNotIn("secret", str(result))

    def test_config_path_prefers_env_override(self):
        path = self.write("")
        os.environ[mcp.CONFIG_ENV] = path
        try:
            self.assertEqual(mcp.codex_config_path(), os.path.abspath(path))
        finally:
            del os.environ[mcp.CONFIG_ENV]


if __name__ == "__main__":
    unittest.main()
