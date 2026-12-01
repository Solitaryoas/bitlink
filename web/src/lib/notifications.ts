import type { ProjectEntry, Task } from "./api";
import { asksForAttention } from "./inbox";

/**
 * 桌面通知：浏览器把 Web Notification 交给 Windows 通知中心，Chrome/Edge 上
 * 会以系统 toast 呈现。限制也要说清楚——页面关闭后收不到，没有服务端推送。
 */

const STORAGE_KEY = "bitlink.notify";

export type NotifyState = "unsupported" | "off" | "on" | "denied";

function supported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

function storedEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function remember(enabled: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    /* 隐私模式下不持久化，本次会话仍然可用 */
  }
}

export function notifyState(): NotifyState {
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (storedEnabled() && Notification.permission === "granted") return "on";
  return "off";
}

/** 用户点铃铛时调用：只在这里申请权限，避免一进页面就弹系统授权框。 */
export async function enableNotifications(): Promise<NotifyState> {
  if (!supported()) return "unsupported";
  const permission =
    Notification.permission === "granted"
      ? "granted"
      : await Notification.requestPermission();
  if (permission !== "granted") {
    remember(false);
    return permission === "denied" ? "denied" : "off";
  }
  remember(true);
  return "on";
}

export function disableNotifications() {
  remember(false);
}

/** 新任务进入收件箱时的系统通知；点击回到页面并打开该任务。 */
export function notifyTask(project: ProjectEntry, task: Task, onOpen: () => void) {
  if (!supported() || Notification.permission !== "granted" || !storedEnabled()) return;
  try {
    const note = new Notification(`BitLink · ${project.name}`, {
      body: `${task.title}\n${asksForAttention(task)}`,
      tag: task.id,
    });
    note.onclick = () => {
      window.focus();
      onOpen();
      note.close();
    };
  } catch {
    /* 某些环境（无通知服务）会抛，静默忽略 */
  }
}
