/** 一个指挥会话的元信息；消息本体存在 Chat 自己的 localStorage 里（按 (项目, 会话) 分键）。 */
export interface ConversationMeta {
  id: string;
  title: string;
  createdAt: number;
  lastUsedAt: number;
}

const CONVS_PREFIX = "bitlink.convs.v1:";
const ACTIVE_PREFIX = "bitlink.conv.active.v1:";

export function conversationsKey(project: { data_dir: string } | null) {
  return project ? `${CONVS_PREFIX}${project.data_dir}` : "";
}

function activeKey(project: { data_dir: string } | null) {
  return project ? `${ACTIVE_PREFIX}${project.data_dir}` : "";
}

/** 默认会话 id 用空串，兼容改造前按项目单会话存的旧记录。 */
const DEFAULT_CONV: ConversationMeta = { id: "", title: "默认会话", createdAt: 0, lastUsedAt: 0 };

export function loadConversations(project: { data_dir: string } | null): {
  list: ConversationMeta[];
  active: string;
} {
  if (!project) return { list: [], active: "" };
  let stored: ConversationMeta[] = [];
  let wanted = "";
  try {
    const raw = window.localStorage.getItem(conversationsKey(project));
    if (raw) {
      const parsed = JSON.parse(raw) as { list?: ConversationMeta[]; active?: string };
      if (Array.isArray(parsed.list)) {
        stored = parsed.list.filter(
          (c): c is ConversationMeta => Boolean(c && typeof c.id === "string" && typeof c.title === "string"),
        );
      }
      if (typeof parsed.active === "string") wanted = parsed.active;
    }
    const activeOnly = window.localStorage.getItem(activeKey(project));
    if (activeOnly) wanted = activeOnly;
  } catch {
    stored = [];
    wanted = "";
  }
  const list = stored.some((c) => c.id === "") ? stored : [DEFAULT_CONV, ...stored];
  // 默认会话永远排在最前，其余按最近使用倒序
  list.sort((a, b) => {
    if (a.id === "") return -1;
    if (b.id === "") return 1;
    return b.lastUsedAt - a.lastUsedAt;
  });
  return { list, active: list.some((c) => c.id === wanted) ? wanted : (list[0]?.id ?? "") };
}

export function saveConversations(
  project: { data_dir: string } | null,
  list: ConversationMeta[],
  active: string,
) {
  if (!project) return;
  try {
    window.localStorage.setItem(conversationsKey(project), JSON.stringify({ list, active }));
    window.localStorage.setItem(activeKey(project), active);
  } catch {
    /* 配额不足时仍可对话，只是记不住会话清单 */
  }
}

/** 根据首条消息给会话起个标题：压空白、截断。 */
export function titleFromText(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 22 ? `${clean.slice(0, 22)}…` : clean || "新会话";
}

export function newConversationMeta(id: string): ConversationMeta {
  return { id, title: "新会话", createdAt: Date.now(), lastUsedAt: Date.now() };
}
