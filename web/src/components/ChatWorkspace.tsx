import { useCallback, useEffect, useState } from "react";

import { Chat } from "./Chat";
import type { ProjectEntry } from "../lib/api";
import { loadConversations, saveConversations, titleFromText } from "./conversations";

/**
 * 对话工作区：只负责「当前项目 + 当前会话」的对话本体。
 *
 * 会话清单在 `Sidebar` 的项目行下管理（新建/切换/重命名/删除都写 localStorage），
 * 这里订阅 `bitlink:conversations` 事件读取当前项目选中的会话 id，
 * 然后把 `<Chat>` 按会话 id 渲染——切换会话即切换独立的 dsh 上下文。
 */
export function ChatWorkspace({ project }: { project: ProjectEntry | null }) {
  const [active, setActive] = useState<string>(() => loadConversations(project).active);

  const sync = useCallback(() => {
    setActive(loadConversations(project).active);
  }, [project]);

  // 切换项目：重建当前会话
  useEffect(() => {
    setActive(loadConversations(project).active);
  }, [project?.data_dir]);

  // 侧栏改会话清单后同步；同时 cross-tab 也靠 storage 事件
  useEffect(() => {
    const bump = () => sync();
    window.addEventListener("bitlink:conversations", bump);
    window.addEventListener("storage", bump);
    return () => {
      window.removeEventListener("bitlink:conversations", bump);
      window.removeEventListener("storage", bump);
    };
  }, [sync]);

  if (!project) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Chat project={null} />
      </div>
    );
  }

  // 首条消息自动命名会话（仅当仍是「新会话/默认会话」这类占位名）
  const maybeRename = (text: string) => {
    const { list, active: current } = loadConversations(project);
    const conv = list.find((c) => c.id === current);
    if (!conv) return;
    if (conv.title === "新会话" || conv.title === "默认会话") {
      const title = titleFromText(text);
      const next = list.map((c) => (c.id === current ? { ...c, title } : c));
      saveConversations(project, next, current);
      try {
        window.dispatchEvent(new Event("bitlink:conversations"));
      } catch {
        /* ignore */
      }
    }
  };

  const convs = loadConversations(project);
  const current = convs.list.some((c) => c.id === active) ? active : (convs.list[0]?.id ?? "");

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[color:var(--color-surface)]" data-testid="chat-workspace">
      <Chat
        key={current || "default"}
        project={project}
        conversationId={current}
        onFirstMessage={maybeRename}
      />
    </div>
  );
}
