"""对话页后端：把 `dsh headless --json` 的 NDJSON 事件转成 SSE 推给前端。

设计要点：
- 一轮对话 = 一次 `dsh headless` 子进程。用 `--session-id` 把同一段对话的多轮
  串起来（dsh 会沿用会话历史）；首轮先由 `--session-id <新 id>` 自建。
- 工作目录（cwd）= 用户选中的项目仓库，跟 Orca 一样"对着项目干活"。
- 事件逐行透传：session / status / tool_call / tool_result / text / final，
  前端据 type 分别渲染气泡、工具卡片、状态条。
- `--permission-mode`：dsh 有三档权限预设（read-only / workspace-write /
  danger-full-access），用户可在 composer 里选；配合 `--approval-policy` 决定越界行为。
  仍没有从 stdin 读 yes/no 的通道，所以不做"点 Allow 才放行"的真审批。
- 模型：用户可在 composer 里选（覆盖 --patch 的 agent-default-model）。
- 附件：dsh headless 没有传图参数，但 agent 有 `read_image`/`read` 工具，会把任务文本
  里出现的文件路径自己读进来；因此附件就是"上传到项目内临时目录 + 把路径写进任务文本"。
"""

import json
import os
import signal
import subprocess
import threading
import uuid
from datetime import datetime, timezone

# 一轮对话里，用户消息 → 助手回复；同一个 conversation 串多次 dsh 调用。
_ACTIVE = {}
_LOCK = threading.Lock()


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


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


PERMISSION_MODES = ("read-only", "workspace-write", "danger-full-access")
DEFAULT_PERMISSION_MODE = "workspace-write"


def build_command(config, cwd, session_id, user_text, model=None,
                  permission_mode=None, extra_dirs=None):
    """构造 `dsh headless` 命令行（不经 shell，直接 argv）。

    model：覆盖模型（形如 "provider/model" 或只给 model 名，只给名时沿用配置 provider）。
    permission_mode：三档之一，非法或空则用默认 workspace-write。
    extra_dirs：额外的物理绝对目录（--add-dir，常用来授权 worktree 之外的 .git 等）。
    """
    chat_cfg = (config or {}).get("chat") or {}
    dsh = chat_cfg.get("dsh") or resolve_dsh()
    provider = chat_cfg.get("provider") or "magpie"
    default_model = chat_cfg.get("model") or "workbuddy/deepseek-v4.1-flash"
    policy = chat_cfg.get("approval_policy") or "never"

    # model 是 magpie 下的模型 id（如 workbuddy/deepseek-v4.1-flash），provider 固定来自配置。
    chosen_model = (model.strip() if isinstance(model, str) and model.strip() else default_model)
    chosen_provider = provider
    mode = permission_mode if permission_mode in PERMISSION_MODES else DEFAULT_PERMISSION_MODE

    # --patch 需要一个文件；写到临时目录，不污染项目仓库。
    patch_path = os.path.join(_scratch_dir(cwd), "model-patch-%s.yml" % (session_id or uuid.uuid4()))
    argv = [
        dsh,
        "--patch", patch_path,
        "--profile", "headless",
        "--json",
        "--permission-mode", mode,
        "--approval-policy", policy,
    ]
    for extra in extra_dirs or ():
        if extra:
            argv += ["--add-dir", str(extra)]
    # dsh 的 --session-id 只能续一个已存在的会话；首轮必须省略，等 session 事件给出 id。
    if session_id:
        argv += ["--session-id", session_id]
    argv.append(user_text)
    return {
        "argv": argv,
        "patch_path": patch_path,
        "patch_text": _patch_yaml(chosen_provider, chosen_model),
        "cwd": cwd,
        "model": chosen_model,
        "permission_mode": mode,
    }




def _scratch_dir(cwd):
    """对话的临时目录：放 patch 文件，不污染项目仓库。"""
    home = os.environ.get("LOCALAPPDATA") or os.environ.get("HOME") or os.getcwd()
    path = os.path.join(home, "BitLink", "_chat")
    os.makedirs(path, exist_ok=True)
    return path


def new_session_id():
    return "session-%s" % uuid.uuid4()


def _terminate_process(proc):
    """结束一轮 dsh 及其工具子进程；Windows 必须杀整棵进程树。"""
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=False,
            )
        else:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except (OSError, subprocess.TimeoutExpired):
        try:
            proc.kill()
        except OSError:
            pass


def active_turns():
    """当前进程里正在跑（或刚登记还没拉起进程）的对话轮次，供会话页只读展示。"""
    with _LOCK:
        entries = list(_ACTIVE.values())
    turns = []
    for entry in entries:
        proc = entry.get("process")
        turns.append(
            {
                "turn_id": entry.get("turn_id"),
                "project_path": entry.get("project_path"),
                "session_id": entry.get("session_id"),
                "model": entry.get("model"),
                "permission_mode": entry.get("permission_mode"),
                "started_at": entry.get("started_at"),
                "last_event_at": entry.get("last_event_at") or entry.get("started_at"),
                "pid": getattr(proc, "pid", None),
                "running": proc is not None and proc.poll() is None,
            }
        )
    return turns


def stop_turn(cwd, turn_id):
    """按项目 + 前端生成的 turn id 停止一轮；没有对应活动轮时返回 False。"""
    if not turn_id:
        return False
    key = (conversation_key(cwd), turn_id)
    with _LOCK:
        entry = _ACTIVE.get(key)
        if entry is None:
            return False
        entry["cancelled"].set()
        proc = entry.get("process")
    # 不持锁杀进程，避免 taskkill 等待时阻塞其它对话的启动与结束。
    if proc is not None:
        _terminate_process(proc)
    return True


def run_turn(config, cwd, session_id, user_text, emit, model=None,
             permission_mode=None, extra_dirs=None, turn_id=None):
    """登记并运行一轮对话；turn_id 让停止端点能精确找到这一轮的进程。"""
    turn_id = turn_id or uuid.uuid4().hex
    key = (conversation_key(cwd), turn_id)
    entry = {
        "process": None,
        "cancelled": threading.Event(),
        "turn_id": turn_id,
        "project_path": cwd,
        "session_id": session_id,
        "model": model,
        "permission_mode": permission_mode,
        "started_at": _now_iso(),
        "last_event_at": _now_iso(),
    }
    with _LOCK:
        if key in _ACTIVE:
            emit({"type": "error", "message": "重复的对话轮次 id"})
            return None, session_id
        _ACTIVE[key] = entry
    try:
        final, resolved = _run_turn(
            config, cwd, session_id, user_text, emit, model=model,
            permission_mode=permission_mode, extra_dirs=extra_dirs, entry=entry,
        )
        if entry["cancelled"].is_set():
            emit({"type": "cancelled", "message": "已停止本轮生成"})
            final = None
        return final, resolved
    finally:
        with _LOCK:
            if _ACTIVE.get(key) is entry:
                _ACTIVE.pop(key, None)


def _run_turn(config, cwd, session_id, user_text, emit, model=None,
            permission_mode=None, extra_dirs=None, entry=None):
    """跑一轮对话，把每个 NDJSON 事件回调 emit(dict)。返回 (final, resolved_session)。

    正常结束有 {"type":"final",...}；主动停止由 run_turn 补 cancelled；出错时 emit error。
    model / permission_mode / extra_dirs 透传给 build_command。
    """
    cmd = build_command(config, cwd, session_id, user_text, model=model,
                        permission_mode=permission_mode, extra_dirs=extra_dirs)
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
            start_new_session=(os.name != "nt"),
        )
    except OSError as exc:
        emit({"type": "error", "message": "无法启动 dsh：%s" % exc})
        return None, session_id

    with _LOCK:
        entry["process"] = proc
    # 停止请求可能恰好先于 Popen 到达，注册进程后补做一次取消。
    if entry["cancelled"].is_set():
        _terminate_process(proc)

    def _drain_stderr():
        for line in proc.stderr:
            line = line.rstrip("\n")
            if line and "ModuleLoader" not in line and line.strip().startswith("at "):
                continue
            if line:
                emit({"type": "stderr", "text": line})

    stderr_thread = threading.Thread(target=_drain_stderr, daemon=True)
    stderr_thread.start()

    timer = threading.Timer(timeout, _terminate_process, args=(proc,))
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
                if entry is not None:
                    entry["session_id"] = resolved_session
            if event.get("type") == "final":
                final = event
            if entry is not None:
                entry["last_event_at"] = _now_iso()
            emit(event)
        proc.wait()
    except BaseException:
        # SSE 客户端断开等异常不能让 agent 和它的工具继续孤儿运行。
        _terminate_process(proc)
        proc.wait()
        raise
    finally:
        timer.cancel()
        stderr_thread.join(timeout=2)

    if final is None and not entry["cancelled"].is_set():
        emit({"type": "error", "message": "dsh 未返回 final 事件（退出码 %s）" % proc.returncode})
    return final, resolved_session


def conversation_key(project_path):
    return os.path.normcase(os.path.realpath(os.path.abspath(project_path)))


# 精选可选的模型（来自本机 magpie 网关 `dsh --profile headless --dump-config` 的 magpie
# providers 段）。这里只放常用、支持 image 输入的；完整列表可用 dump-config 查。
CURATED_MODELS = (
    ("workbuddy/deepseek-v4.1-flash", "DeepSeek-V4.1-Flash"),
    ("workbuddy/deepseek-v4-pro", "DeepSeek-V4-Pro"),
    ("workbuddy/auto", "Auto"),
    ("workbuddy/glm-5.4", "GLM-5.4"),
    ("workbuddy/glm-5.3", "GLM-5.3"),
    ("workbuddy/kimi-k3.1-pro", "Kimi-K3.1-Pro"),
    ("workbuddy/minimax-m3.1-flash", "MiniMax-M3.1-Flash"),
    ("workbuddy/hy4std", "Hy4"),
    ("wfagent/Qwen3.8-Flash-Next", "Qwen3.8-Flash-Next"),
)


def available_models(config=None):
    """给前端列模型下拉用：[{id, label, default}]。默认项来自配置。"""
    chat_cfg = (config or {}).get("chat") or {}
    default = chat_cfg.get("model") or "workbuddy/deepseek-v4.1-flash"
    models = []
    seen = set()
    for mid, label in CURATED_MODELS:
        models.append({"id": mid, "label": label, "default": mid == default})
        seen.add(mid)
    if default not in seen:
        models.insert(0, {"id": default, "label": default, "default": True})
    return models


def compose_user_text(text, attachments=None):
    """把附件路径拼进任务文本，让 agent 用 read_image / read 自己读。

    dsh headless 没有传图参数，但 agent 的工具能读文本里出现的绝对路径。这里把
    附件以"请先读取以下文件"的自然语言 + 绝对路径列表附在用户消息前面。
    """
    text = text or ""
    paths = [p for p in (attachments or []) if p]
    if not paths:
        return text
    lines = ["（用户附带了 %d 个文件，请先用你的读取工具逐个读取它们再回答）：" % len(paths)]
    lines += ["- %s" % p for p in paths]
    lines.append("")
    lines.append(text)
    return "\n".join(lines)


def scratch_dir_for(project_path):
    """项目的对话临时目录（附件等），在 <BitLink home>/_chat/<hash> 下，不污染仓库。"""
    import hashlib

    digest = hashlib.sha1(conversation_key(project_path).encode("utf-8")).hexdigest()[:12]
    path = os.path.join(_scratch_dir(project_path), digest)
    os.makedirs(path, exist_ok=True)
    return path
