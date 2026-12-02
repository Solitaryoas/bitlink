import { useRef, useState } from "react";

import { cn } from "../../lib/utils";
import type { ProjectEntry } from "../../lib/api";
import type { ToolCard } from "../chatStorage";
import { Markdown } from "../Markdown";
import { CopyButton } from "../ui/copy-button";
import type { TurnNode } from "./model";

/** 单轮详情：完整提问、回答、思考、工具过程与分支/追问入口。 */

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

function toolSummary(input: unknown) {
  if (!input || typeof input !== "object") return "";
  const obj = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "path", "pattern", "query", "name"]) {
    if (typeof obj[key] === "string") return String(obj[key]);
  }
  return "";
}

const STATUS_LABEL: Record<string, string> = {
  done: "已完成",
  streaming: "生成中",
  interrupted: "已中断",
  failed: "失败",
  cancelled: "已停止",
  queued: "排队中",
  empty: "待回复",
};

function ToolLine({ tool }: { tool: ToolCard }) {
  const [open, setOpen] = useState(false);
  const summary = toolSummary(tool.input);
  const running = tool.status === "running";
  return (
    <div className="rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left"
      >
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            running
              ? "animate-pulse bg-[color:var(--color-accent)]"
              : tool.status === "error"
                ? "bg-[color:var(--color-danger)]"
                : "bg-transparent",
          )}
        />
        <span className="shrink-0 text-ui text-[color:var(--color-ink)]">
          {TOOL_LABEL[tool.tool] ?? tool.tool}
        </span>
        {summary && (
          <code className="min-w-0 flex-1 truncate font-mono text-micro text-[color:var(--color-faint)]">
            {summary}
          </code>
        )}
        <span className="ml-auto shrink-0 text-micro text-[color:var(--color-faint)]">
          {running ? "运行中" : tool.status === "error" ? "失败" : "完成"}
        </span>
      </button>
      {open && (
        <div className="border-t border-[color:var(--color-edge)] px-2.5 py-2">
          {summary && (
            <pre className="mb-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-[6px] bg-[color:var(--color-hover)] p-2 font-mono text-micro leading-5 text-[color:var(--color-muted)]">
              {summary}
            </pre>
          )}
          {tool.result !== undefined && (
            <pre className="bl-code max-h-[220px] overflow-auto whitespace-pre-wrap break-words p-2">
              {tool.result || "(空)"}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export function TurnDetail({
  node,
  onClose,
  onOpenConversation,
  onBranch,
  onQuote,
}: {
  project: ProjectEntry | null;
  node: TurnNode;
  onClose: () => void;
  onOpenConversation: () => void;
  onBranch: () => void;
  onQuote: (text: string) => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [quote, setQuote] = useState<{ text: string; x: number; y: number } | null>(null);
  const { turn, meta } = node;
  const assistant = turn.assistant;
  const canBranch = Boolean(assistant && assistant.done && !turn.orphan);
  const answer = assistant?.text?.trim() ?? "";

  const readSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      setQuote(null);
      return;
    }
    const text = selection.toString().trim();
    if (!text) {
      setQuote(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const panel = panelRef.current?.getBoundingClientRect();
    if (!panel || rect.width === 0) return;
    setQuote({
      text: text.slice(0, 1200),
      x: Math.min(Math.max(rect.left - panel.left + rect.width / 2, 60), panel.width - 60),
      y: Math.max(rect.top - panel.top - 8, 8),
    });
  };

  return (
    <aside
      ref={panelRef}
      aria-label="轮次详情"
      onMouseUp={readSelection}
      onScroll={() => setQuote(null)}
      className="relative flex h-full w-[340px] shrink-0 flex-col overflow-y-auto border-l border-[color:var(--color-edge)] bg-[color:var(--color-panel)]"
    >
      <header className="sticky top-0 z-10 flex items-start gap-2 border-b border-[color:var(--color-edge)] bg-[color:var(--color-panel)]/95 px-3 py-2 backdrop-blur">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="rounded-full bg-[color:var(--color-hover)] px-1.5 text-micro text-[color:var(--color-muted)]">
              第 {turn.index + 1} 轮
            </span>
            <span className="text-micro text-[color:var(--color-faint)]">{STATUS_LABEL[turn.status]}</span>
          </div>
          <div className="mt-0.5 truncate text-title font-semibold text-[color:var(--color-ink)]">{meta.title}</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭详情"
          className="grid size-7 shrink-0 place-items-center rounded-[6px] text-lg leading-none text-[color:var(--color-faint)] transition-colors hover:bg-[color:var(--color-hover)] hover:text-[color:var(--color-ink)]"
        >
          ×
        </button>
      </header>

      <div className="flex flex-col gap-3 px-3 py-3">
        <section>
          <div className="mb-1 flex items-center gap-1.5 text-micro font-medium text-[color:var(--color-faint)]">
            <span>你</span>
            {turn.user.context && (
              <span className="rounded-full bg-[color:var(--color-accent-tint)] px-1.5 text-micro text-[color:var(--color-accent-deep)]">
                含分支摘要
              </span>
            )}
          </div>
          <div className="whitespace-pre-wrap break-words rounded-[10px] bg-[color:var(--color-hover)] px-3 py-2 text-ui leading-6 text-[color:var(--color-ink)]">
            {turn.user.text || "（无提问内容）"}
          </div>
        </section>

        <section>
          <div className="mb-1 text-micro font-medium text-[color:var(--color-faint)]">助手</div>
          {assistant?.thinking && (
            <details className="mb-2 rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-2.5 py-1.5">
              <summary className="cursor-pointer text-micro text-[color:var(--color-muted)]">思考过程</summary>
              <pre className="mt-1.5 whitespace-pre-wrap break-words font-mono text-micro leading-5 text-[color:var(--color-muted)]">
                {assistant.thinking}
              </pre>
            </details>
          )}
          {answer ? (
            <div className="text-ui leading-6 text-[color:var(--color-ink)]">
              <Markdown text={answer} />
            </div>
          ) : (
            <div className="rounded-[8px] border border-dashed border-[color:var(--color-edge)] px-3 py-3 text-ui text-[color:var(--color-faint)]">
              {turn.status === "streaming"
                ? "正在生成…"
                : turn.status === "queued"
                  ? "消息还在排队，等待当前回答完成。"
                  : "这一轮还没有回复。"}
            </div>
          )}
          {assistant?.error && (
            <div className="mt-2 rounded-[8px] border border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger-tint)] px-2.5 py-1.5 text-micro text-[color:var(--color-danger)]">
              {assistant.error}
            </div>
          )}
          {assistant?.cancelled && (
            <div className="mt-2 text-micro text-[color:var(--color-muted)]">本轮已被你停止。</div>
          )}
          {assistant?.interrupted && (
            <div className="mt-2 text-micro text-[color:var(--color-warning)]">刷新时这一轮还没跑完，已标为中断。</div>
          )}
        </section>

        {assistant && assistant.tools.length > 0 && (
          <section>
            <div className="mb-1 text-micro font-medium text-[color:var(--color-faint)]">工具过程 {assistant.tools.length}</div>
            <div className="flex flex-col gap-1">
              {assistant.tools.map((tool) => <ToolLine key={tool.callId} tool={tool} />)}
            </div>
          </section>
        )}

        {assistant && assistant.cards && assistant.cards.length > 0 && (
          <section>
            <div className="mb-1 text-micro font-medium text-[color:var(--color-faint)]">派发任务卡 {assistant.cards.length}</div>
            <div className="flex flex-col gap-1">
              {assistant.cards.map((card) => (
                <div key={card.id} className="rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-2.5 py-1.5">
                  <div className="text-ui text-[color:var(--color-ink)]">{card.title}</div>
                  <div className="font-mono text-micro text-[color:var(--color-faint)]">
                    {card.id.slice(0, 10)} · {card.status}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      <div className="sticky bottom-0 mt-auto flex flex-wrap items-center gap-1.5 border-t border-[color:var(--color-edge)] bg-[color:var(--color-panel)]/95 px-3 py-2 backdrop-blur">
        <button
          type="button"
          onClick={onOpenConversation}
          className="h-8 rounded-[8px] bg-[color:var(--color-accent-strong)] px-3 text-ui font-medium text-[color:var(--color-accent-ink)] transition-colors hover:bg-[color:var(--color-accent-strong-hover)]"
        >
          在对话中继续
        </button>
        <button
          type="button"
          onClick={onBranch}
          disabled={!canBranch}
          title={canBranch ? "从这一轮开一条新分支" : "等这一轮完成后再分支"}
          className="h-8 rounded-[8px] border border-[color:var(--color-edge)] px-3 text-ui text-[color:var(--color-ink)] transition-colors hover:bg-[color:var(--color-hover)] disabled:pointer-events-none disabled:opacity-50"
        >
          从此回答分支
        </button>
        <CopyButton text={answer} label="复制回答" className="ml-auto" />
      </div>

      {quote && (
        <button
          type="button"
          onClick={() => {
            onQuote(quote.text);
            setQuote(null);
          }}
          style={{ left: quote.x, top: quote.y }}
          className="absolute z-20 -translate-x-1/2 -translate-y-full rounded-full bg-[color:var(--color-ink)] px-2.5 py-1 text-micro text-[color:var(--color-panel)] shadow-popover"
        >
          引用这段追问
        </button>
      )}
    </aside>
  );
}
