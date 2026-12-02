import { useCallback, useEffect, useState } from "react";

/** 主题模式：跟随系统 / 强制浅色 / 强制深色 */
export type ThemeMode = "system" | "light" | "dark";

const STORAGE_KEY = "bitlink.theme";

export function readMode(): ThemeMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === "light" || value === "dark") return value;
  } catch {
    // 隐私模式下 localStorage 不可用，按跟随系统处理
  }
  return "system";
}

function systemDark() {
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;
}

export function isDark(mode: ThemeMode) {
  return mode === "dark" || (mode === "system" && systemDark());
}

/** 把模式写到 <html>：.dark 类驱动所有令牌与 dark: 分支 */
export function applyMode(mode: ThemeMode) {
  const root = document.documentElement;
  root.classList.toggle("dark", isDark(mode));
  root.dataset.theme = mode;
}

export function nextMode(mode: ThemeMode): ThemeMode {
  if (mode === "system") return "light";
  if (mode === "light") return "dark";
  return "system";
}

export const MODE_LABEL: Record<ThemeMode, string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
};

/** 顶栏三态开关：切换即持久化；跟随系统时监听系统主题变化 */
export function useThemeMode() {
  const [mode, setMode] = useState<ThemeMode>(() => readMode());

  useEffect(() => {
    applyMode(mode);
  }, [mode]);

  useEffect(() => {
    if (mode !== "system" || typeof matchMedia === "undefined") return;
    const query = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyMode("system");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [mode]);

  const cycle = useCallback(() => {
    setMode((current) => {
      const next = nextMode(current);
      try {
        if (next === "system") localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // 存不了就只在本次会话生效
      }
      return next;
    });
  }, []);

  return { mode, cycle };
}
