export interface ReviewComment {
  id: string;
  line: number;
  label: string;
  text: string;
  createdAt: number;
}

const PREFIX = "bitlink.review.comments.v1:";

export function reviewCommentsKey(dataDir: string, taskId: string, attemptNo: number | null) {
  return `${PREFIX}${dataDir}:${taskId}:${attemptNo ?? "none"}`;
}

export function loadReviewComments(key: string): ReviewComment[] {
  if (!key) return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => ({
        id: String(item.id ?? ""),
        line: Number(item.line ?? 0),
        label: String(item.label ?? ""),
        text: String(item.text ?? ""),
        createdAt: Number(item.createdAt ?? 0),
      }))
      .filter((item) => item.id && item.text.trim());
  } catch {
    return [];
  }
}

export function saveReviewComments(key: string, comments: ReviewComment[]) {
  if (!key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(comments));
  } catch {
    // 隐私模式或配额不足时仍允许评论，只是不承诺刷新后恢复
  }
}

export function newReviewComment(line: number, label: string, text: string): ReviewComment {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return { id, line, label, text, createdAt: Date.now() };
}

/** 把行内评论拼成可直接粘进打回原因的多行文本。 */
export function summarizeReviewComments(comments: ReviewComment[]): string {
  return comments
    .slice()
    .sort((left, right) => left.line - right.line)
    .map((comment) => `${comment.label || `diff 第 ${comment.line + 1} 行`}：${comment.text}`)
    .join("\n");
}
