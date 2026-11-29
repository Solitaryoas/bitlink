import type { TaskStatus } from "./api";

/**
 * 人工干预动作允许的起始状态。
 *
 * 必须与后端 `bitlink/actions.py` 的 CANCELLABLE/RETRYABLE/REJECTABLE 逐项一致：
 * 前端只决定「按钮显不显示」，真正的裁决永远在服务端——两处不一致，
 * 就会出现点了才报 409 的按钮，比不显示按钮更糟。
 */
export const CANCELABLE = new Set<TaskStatus>(["ready", "running", "review", "failed", "blocked"]);
export const RETRYABLE = new Set<TaskStatus>(["failed", "blocked", "review"]);
export const REJECTABLE = new Set<TaskStatus>(["ready", "blocked", "failed", "review"]);
export const APPROVABLE = new Set<TaskStatus>(["review"]);
