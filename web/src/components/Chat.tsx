import { useEffect, useRef, useState } from "react";

import { cn } from "../lib/utils";
import type { ProjectEntry } from "../lib/api";
import { Button } from "./ui/button";

/**
 * 对话页：把 `POST /api/chat` 的 SSE 事件流渲染成"消息气泡 + 工具卡片"。
 *
 * 后端发的是 dsh headless 的原生事件（session / status / tool_call /
 * tool_result / text / final / error），这里按 type 分别处理：
 * - text：逐段拼到当前助手消息里（真流式）
 * - tool_call / tool_result：按 callId 配成一张工具卡片，状态 运行中→完成/失败
 * - final：本轮结束，解除"生成中"
 * 用 fetch + ReadableStream 读 SSE（EventSource 只能 GET，这里要 POST 带消息体）。
 */

type ToolStatus = "running" | "completed" | "error";

interface ToolCard {
  callId: string;
  tool: string;
  input: unknown;
  status: ToolStatus;
  result?: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: ToolCard[];
  error?: string;
  done: boolean;
}

const TOOL_LABEL: Record<string, string> = {
  pwsh: "运行命令",
  read: "读文件",
  write: "写文件",
  edit: "改文件",
  glob: "查找文件",
  grep: "搜索内容",
  skill: "加载技能",
  web_search: "联网搜索",
  web_fetch: "抓取网页",
};

function toolTitle(tool: string) {
  return TOOL_LABEL[tool] ?? tool;
}

/** 从工具 input 里抽一行最能说明"在干什么"的摘要。 */
function toolSummary(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const obj = input as Record<string, unknown>;
  if (typeof obj.command === "string") return obj.command;
  if (typeof obj.file_path === "string") return obj.file_path;
  if (typeof obj.path === "string") return obj.path;
  if (typeof obj.pattern === "string") return obj.pattern;
  if (typeof obj.query === "string") return obj.query;
  if (typeof obj.name === "string") return obj.name;
  return "";
}

let seq = 0;
function nextId() {
  seq += 1;
  return `m${Date.now()}-${seq}`;
}

export function Chat({ project }: { project: ProjectEntry | null }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // 切项目就清空对话（不同项目是不同的 dsh 会话）
    setMessages([]);
    setNotice("");
  }, [project?.path]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages]);

  const updateLast = (mutate: (msg: ChatMessage) => ChatMessage) => {
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const copy = prev.slice();
      copy[copy.length - 1] = mutate(copy[copy.length - 1]);
      return copy;
    });
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    if (!project) {
      setNotice("先选一个项目，对话要对着一个项目目录干活");
      return;
    }
    setNotice("");
    setDraft("");
    setBusy(true);
    setMessages((prev) => [
      ...prev,
      { id: nextId(), role: "user", text, tools: [], done: true },
      { id: nextId(), role: "assistant", text: "", tools: [], done: false },
    ]);

    let failure = "";
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: project.data_dir, text }),
      });
      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail || `HTTP ${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      // SSE：块之间用空行分隔；逐块解析 event:/data:
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sep = buffer.indexOf("\n\n");
        while (sep >= 0) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          handleBlock(block);
          sep = buffer.indexOf("\n\n");
        }
      }
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    } finally {
      updateLast((msg) => ({
        ...msg,
        done: true,
        tools: msg.tools.map((tool) =>
          tool.status === "running" ? { ...tool, status: "error" as ToolStatus } : tool,
        ),
        error: failure ? failure : msg.error,
      }));
      setBusy(false);
    }
  };

  const handleBlock = (block: string) => {
    let dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }
    applyEvent(event);
  };

  const applyEvent = (event: Record<string, unknown>) => {
    const type = event.type as string;
    if (type === "text") {
      const piece = (event.text as string) ?? "";
      updateLast((msg) => ({ ...msg, text: msg.text + piece }));
    } else if (type === "tool_call") {
      const card: ToolCard = {
        callId: String(event.callId ?? nextId()),
        tool: String(event.tool ?? "tool"),
        input: event.input,
        status: "running",
      };
      updateLast((msg) => ({ ...msg, tools: [...msg.tools, card] }));
    } else if (type === "tool_result") {
      const callId = String(event.callId ?? "");
      const ok = (event.status as string) !== "error";
      const result = typeof event.result === "string" ? event.result : JSON.stringify(event.result ?? "");
      updateLast((msg) => ({
        ...msg,
        tools: msg.tools.map((tool) =>
          tool.callId === callId ? { ...tool, status: ok ? "completed" : "error", result } : tool,
        ),
      }));
    } else if (type === "error") {
      updateLast((msg) => ({ ...msg, error: String(event.message ?? "出错了") }));
    }
    // session / status / final / stderr 不再单独展示
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  if (!project) {
    return (
      <div className="grid flex-1 place-items-center text-[13px] text-[color:var(--color-muted)]">
        没有可展示的项目
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-[760px] flex-col gap-4">
          {messages.length === 0 && (
            <div className="mt-10 text-center text-[13px] text-[color:var(--color-faint)]">
              对着 <span className="font-medium text-[color:var(--color-muted)]">{project.name}</span> 聊点什么，
              agent 会在这个项目目录里读文件、跑命令。
            </div>
          )}
          {messages.map((msg) => (
            <MessageRow key={msg.id} msg={msg} />
          ))}
        </div>
      </div>

      {notice && (
        <div className="mx-auto w-full max-w-[760px] px-4 pb-1 text-[12px] text-rose-500">{notice}</div>
      )}

      <div className="shrink-0 border-t border-[color:var(--color-edge)] px-4 py-3">
        <div className="mx-auto flex max-w-[760px] items-end gap-2">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            rows={1}
            placeholder={busy ? "正在生成…" : "输入消息，Enter 发送，Shift+Enter 换行"}
            className="max-h-[160px] min-h-[40px] flex-1 resize-none rounded-lg border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-3 py-2.5 text-[13px] leading-5 text-[color:var(--color-ink)] outline-none focus:border-[color:var(--color-accent)]"
          />
          <Button onClick={() => void send()} disabled={busy || !draft.trim()}>
            {busy ? "生成中" : "发送"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function MessageRow({ msg }: { msg: ChatMessage }) {
  if (msg.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-[color:var(--color-accent)] px-3.5 py-2 text-[13px] leading-6 text-[color:var(--color-accent-ink)]">
          {msg.text}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {msg.tools.map((tool) => (
        <ToolLine key={tool.callId} tool={tool} />
      ))}
      {msg.text && (
        <div className="whitespace-pre-wrap break-words text-[13px] leading-7 text-[color:var(--color-ink)]">
          {msg.text}
          {!msg.done && <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-[color:var(--color-accent)] align-middle" />}
        </div>
      )}
      {msg.error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-500">
          {msg.error}
        </div>
      )}
    </div>
  );
}

function ToolLine({ tool }: { tool: ToolCard }) {
  const [open, setOpen] = useState(false);
  const dot =
    tool.status === "running"
      ? "bg-amber-500 animate-pulse"
      : tool.status === "error"
        ? "bg-rose-500"
        : "bg-emerald-500";
  const verb =
    tool.status === "running" ? "正在" : tool.status === "error" ? "失败" : "完成";
  const summary = toolSummary(tool.input);
  return (
    <div className="rounded-lg border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2,var(--color-panel))]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left"
      >
        <span className={cn("size-1.5 shrink-0 rounded-full", dot)} />
        <span className="text-[12px] font-medium text-[color:var(--color-ink)]">
          {verb} {toolTitle(tool.tool)}
        </span>
        {summary && (
          <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-faint)]">
            {summary}
          </code>
        )}
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className={cn("shrink-0 text-[color:var(--color-faint)] transition-transform", open && "rotate-90")}
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
      {open && (
        <div className="border-t border-[color:var(--color-edge)] px-3 py-2">
          {summary && (
            <pre className="mb-1.5 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px] text-[color:var(--color-muted)]">
              {summary}
            </pre>
          )}
          {tool.result !== undefined && (
            <pre className="max-h-[240px] overflow-auto whitespace-pre-wrap break-words rounded bg-black/5 p-2 font-mono text-[11px] leading-5 text-[color:var(--color-muted)] dark:bg-white/5">
              {tool.result || "(空)"}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
