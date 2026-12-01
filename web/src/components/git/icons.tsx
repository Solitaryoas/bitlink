/**
 * 右侧边栏动作图标：统一用 Lucide（ISC，2px 描边、圆头圆角）。
 *
 * 文件/文件夹类型图标仍走 Material Icon Theme（见 FileIcon.tsx），
 * 这里只负责工具栏、菜单与状态提示这类动作图标。
 */
import {
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Cloud,
  CloudUpload,
  Copy,
  Ellipsis,
  ExternalLink,
  Eye,
  File,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  GitMerge,
  Link,
  Minus,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  SquareTerminal,
  Tag,
  TriangleExclamationPoint,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";

const ICONS = {
  branch: GitBranch,
  cloud: Cloud,
  "cloud-up": CloudUpload,
  refresh: RefreshCw,
  check: Check,
  more: Ellipsis,
  "chevron-right": ChevronRight,
  "chevron-down": ChevronDown,
  "chevron-up": ChevronUp,
  plus: Plus,
  minus: Minus,
  undo: Undo2,
  file: File,
  commit: GitCommitHorizontal,
  panel: PanelRight,
  terminal: SquareTerminal,
  search: Search,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  "arrow-left": ArrowLeft,
  warning: TriangleExclamationPoint,
  x: X,
  tag: Tag,
  copy: Copy,
  external: ExternalLink,
  eye: Eye,
  stash: Archive,
  split: GitCompareArrows,
  clock: Clock,
  folder: Folder,
  merge: GitMerge,
  link: Link,
} satisfies Record<string, LucideIcon>;

export type GitIconName = keyof typeof ICONS;

export function GitIcon({
  name,
  className,
  strokeWidth = 2,
}: {
  name: GitIconName;
  className?: string;
  strokeWidth?: number;
}) {
  const Icon = ICONS[name];
  return (
    <Icon
      className={cn("size-3.5 shrink-0", className)}
      strokeWidth={strokeWidth}
      aria-hidden="true"
    />
  );
}
