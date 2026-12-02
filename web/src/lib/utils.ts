import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/*
 * 自定义字号（text-micro/meta/ui/...）不在 tailwind-merge 的默认字号表里，
 * 会被当成文字颜色，与同元素的 text-[color:...] 冲突后整条字号被丢掉。
 * 这里把它们声明为字号，避免 Badge 等组件继承外层 15px 正文大小。
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [
        { text: ["micro", "meta", "ui", "title", "body", "lg", "heading", "display"] },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatTime(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

/** 列表和卡片用的相对时间；超过一周回落为绝对时间。 */
export function formatRelativeTime(value?: string | null) {
  if (!value) return "—";
  const at = Date.parse(value);
  if (Number.isNaN(at)) return value;
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 10) return "刚刚";
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return formatTime(value);
}

export function formatDuration(started?: string | null, ended?: string | null) {
  if (!started) return "—";
  const from = new Date(started).getTime();
  const to = ended ? new Date(ended).getTime() : Date.now();
  if (Number.isNaN(from) || Number.isNaN(to)) return "—";
  const seconds = Math.max(0, Math.round((to - from) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

export function parseBlockedBy(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string" && raw.trim()) {
    const text = raw.trim();
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // 不是 JSON：继续按 worker 的 dependency:<id>:blocked 格式解析
    }
    const dependencies = text
      .split(/[,;]/)
      .map((part) => part.trim().match(/^dependency:([0-9a-zA-Z-]+)/i)?.[1])
      .filter(Boolean);
    if (dependencies.length > 0) return dependencies as string[];
  }
  return [];
}

/** 把 worker 的 `dependency:<id>:blocked` 原始原因转成一句人话。 */
export function formatBlockReason(raw?: string | null): string {
  if (!raw) return "";
  const match = raw.match(/^dependency:([0-9a-zA-Z-]+)(?::([a-z_]+))?$/i);
  if (!match) return raw;
  const id = match[1];
  const short = id.length > 10 ? `${id.slice(0, 8)}…` : id;
  return `依赖 ${short} 尚未完成`;
}

/** 尝试阶段的中文名；未知值原样返回，避免后端新增阶段时显示空白。 */
export function formatPhase(phase?: string | null): string {
  if (!phase) return "—";
  const labels: Record<string, string> = {
    exec: "执行",
    running: "执行中",
    completed: "等待复审",
    reviewing: "复审中",
    passed: "已通过",
    rejected: "复审打回",
    failed: "执行失败",
    interrupted: "已中断",
    cancelled: "已取消",
  };
  return labels[phase] ?? phase;
}
