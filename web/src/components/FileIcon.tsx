import { cn } from "../lib/utils";
import { FOLDER_ICON, FOLDER_OPEN_ICON, fileIconUrl } from "../lib/fileIcons";

/** 文件类型图标：统一走 Material Icon Theme，尺寸与行高对齐。 */
export function FileIcon({
  path,
  size = 14,
  className,
}: {
  path: string;
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={fileIconUrl(path)}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("shrink-0 select-none", className)}
    />
  );
}

/** 文件夹图标；展开状态用 Material Icon Theme 的 folder-open。 */
export function FolderIcon({
  open = false,
  size = 14,
  className,
}: {
  open?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={open ? FOLDER_OPEN_ICON : FOLDER_ICON}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("shrink-0 select-none", className)}
    />
  );
}
