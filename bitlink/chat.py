"""对话页后端：把 `dsh headless --json` 的 NDJSON 事件转成 SSE 推给前端。

设计要点：
- 一轮对话 = 一次 `dsh headless` 子进程。用 `--session-id` 把同一段对话的多轮
  串起来（dsh 会沿用会话历史）；首轮先由 `--session-id <新 id>` 自建。
- 工作目录（cwd）= 用户选中的项目仓库，跟 Orca 一样"对着项目干活"。
- 事件逐行透传：session / status / tool_call / tool_result / text / final，
  前端据 type 分别渲染气泡、工具卡片、状态条。
- `--approval-policy never`：dsh headless 是非交互一次性模式，没有从 stdin 读
  yes/no 的通道，所以这里不做"点 Allow 才放行"的真审批；越界由 dsh 自己处理。
"""

import json
import os
import subprocess
import threading
import uuid

# 一轮对话里，用户消息 → 助手回复；同一个 conversation 串多次 dsh 调用。
_ACTIVE = {}
_LOCK = threading.Lock()


def _dsh_env():
    """dsh 子进程的环境：沿用当前进程，但去掉会影响权限模式的变量。"""
    env = {k: v for k, v in os.environ.items() if k != "DSH_PERMISSION_MODE"}
    env.setdefault("PYTHONUTF8", "1")
    return env


def _patch_yaml(provider, model):
    """给 dsh 的 --patch 覆盖默认模型（避开需要 key 的 deepseek-official）。"""
    return (
        "- id: agent-default-model\n"
        "  name: '@deepseek-ai/dsh-agent-default-model'\n"
        "  config:\n"
        "    provider: %s\n"
        "    model: %s\n" % (provider, model)
    )


def resolve_dsh():
    """找到 dsh 启动器。Windows 上是 dsh.cmd（Popen 必须拿完整路径 + 扩展名）。"""
    import shutil

    found = shutil.which("dsh")
    if found:
        return found
    # 常见安装位置兜底（DSH 桌面版自带 CLI）
    for candidate in (
        r"D:\Develop\deepseek-harness\resources\runtime\cli\bin\dsh.cmd",
    ):
        if os.path.isfile(candidate):
            return candidate
    return "dsh"


def build_command(config, cwd, session_id, user_text):
    """构造 `dsh headless` 命令行（不经 shell，直接 argv）。"""
    chat_cfg = (config or {}).get("chat") or {}
    dsh = chat_cfg.get("dsh") or resolve_dsh()
    provider = chat_cfg.get("provider") or "magpie"
    model = chat_cfg.get("model") or "workbuddy/deepseek-v4.1-flash"
    policy = chat_cfg.get("approval_policy") or "never"

    # --patch 需要一个文件；写到临时目录，不污染项目仓库。
    patch_path = os.path.join(_scratch_dir(cwd), "model-patch-%s.yml" % (session_id or uuid.uuid4()))
    argv = [
        dsh,
        "--patch", patch_path,
        "--profile", "headless",
        "--json",
        "--approval-policy", policy,
    ]
    # dsh 的 --session-id 只能续一个已存在的会话；首轮必须省略，等 session 事件给出 id。
    if session_id:
        argv += ["--session-id", session_id]
    argv.append(user_text)
    return {
        "argv": argv,
        "patch_path": patch_path,
        "patch_text": _patch_yaml(provider, model),
        "cwd": cwd,
    }


def _scratch_dir(cwd):
    """对话的临时目录：放 patch 文件，不污染项目仓库。"""
    home = os.environ.get("LOCALAPPDATA") or os.environ.get("HOME") or os.getcwd()
    path = os.path.join(home, "BitLink", "_chat")
    os.makedirs(path, exist_ok=True)
    return path


def new_session_id():
    return "session-%s" % uuid.uuid4()


def run_turn(config, cwd, session_id, user_text, emit):
    """跑一轮对话，把每个 NDJSON 事件回调 emit(dict)。返回 final 事件或 None。

    事件流最后一定有 {"type":"final",...}；出错时 emit 一条 {"type":"error"}。
    """
    cmd = build_command(config, cwd, session_id, user_text)
    with open(cmd["patch_path"], "w", encoding="utf-8", newline="\n") as handle:
        handle.write(cmd["patch_text"])

    timeout = ((config or {}).get("chat") or {}).get("timeout_seconds") or 600
    final = None
    resolved_session = session_id
    try:
        proc = subprocess.Popen(
            cmd["argv"],
            cwd=cmd["cwd"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            stdin=subprocess.DEVNULL,
            env=_dsh_env(),
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
    except OSError as exc:
        emit({"type": "error", "message": "无法启动 dsh：%s" % exc})
        return None, session_id

    def _drain_stderr():
        for line in proc.stderr:
            line = line.rstrip("\n")
            if line and "ModuleLoader" not in line and line.strip().startswith("at "):
                continue
            if line:
                emit({"type": "stderr", "text": line})

    stderr_thread = threading.Thread(target=_drain_stderr, daemon=True)
    stderr_thread.start()

    timer = threading.Timer(timeout, proc.kill)
    timer.start()
    try:
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                emit({"type": "stderr", "text": line})
                continue
            if event.get("type") == "session":
                resolved_session = event.get("sessionId") or resolved_session
            if event.get("type") == "final":
                final = event
            emit(event)
        proc.wait()
    finally:
        timer.cancel()
        stderr_thread.join(timeout=2)

    if final is None:
        emit({"type": "error", "message": "dsh 未返回 final 事件（退出码 %s）" % proc.returncode})
    return final, resolved_session


def conversation_key(project_path):
    return os.path.normcase(os.path.realpath(os.path.abspath(project_path)))
