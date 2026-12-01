"""只读 MCP 服务器清单：从本机 Codex 配置读取 `[mcp_servers]`。

BitLink 的 agent 走 Codex，MCP 服务器由 Codex 的 `config.toml` 管理。这里只读
不放写：改了配置文件需要重启 Codex 才生效，界面里做隐式写入只会让状态更难解释。
环境变量只暴露键名，不回显值，避免把密钥带进浏览器。
"""

import os
import tomllib

CONFIG_ENV = "CODEX_CONFIG"


def codex_config_path():
    """优先级：显式覆盖 > CODEX_HOME > 用户目录下的 .codex。"""
    override = os.environ.get(CONFIG_ENV)
    if override:
        return os.path.abspath(override)
    codex_home = os.environ.get("CODEX_HOME")
    if codex_home:
        return os.path.join(os.path.abspath(codex_home), "config.toml")
    return os.path.join(os.path.expanduser("~"), ".codex", "config.toml")


def _server_entry(name, config):
    if not isinstance(config, dict):
        return {
            "name": name,
            "command": None,
            "args": [],
            "env_keys": [],
            "url": None,
            "invalid": True,
        }
    args = config.get("args")
    env = config.get("env")
    return {
        "name": name,
        "command": config.get("command"),
        "args": [str(item) for item in args] if isinstance(args, list) else [],
        "env_keys": sorted(env.keys()) if isinstance(env, dict) else [],
        "url": config.get("url"),
        "invalid": False,
    }


def snapshot(path=None):
    """返回 `{available, config_path, servers, error}`；读不到也不抛，交给页面显示空态。"""
    config_path = os.path.abspath(path) if path else codex_config_path()
    if not os.path.isfile(config_path):
        return {
            "available": False,
            "config_path": config_path,
            "servers": [],
            "error": "config_missing",
        }
    try:
        with open(config_path, "rb") as handle:
            payload = tomllib.load(handle)
    except (OSError, tomllib.TOMLDecodeError) as exc:
        return {
            "available": False,
            "config_path": config_path,
            "servers": [],
            "error": f"config_invalid: {exc}",
        }

    raw = payload.get("mcp_servers")
    servers = []
    if isinstance(raw, dict):
        for name in sorted(raw):
            servers.append(_server_entry(name, raw[name]))
    return {
        "available": True,
        "config_path": config_path,
        "servers": servers,
        "error": None,
    }
