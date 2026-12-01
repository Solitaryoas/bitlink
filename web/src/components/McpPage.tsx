import { useCallback, useEffect, useState } from "react";

import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

interface McpServer {
  name: string;
  command: string | null;
  args: string[];
  env_keys: string[];
  url: string | null;
  invalid: boolean;
}

interface McpSnapshot {
  available: boolean;
  config_path: string;
  servers: McpServer[];
  error: string | null;
}

/** MCP 页：只读展示 Codex 配置里的服务器，改配置仍需编辑 config.toml 并重启 Codex。 */
export function McpPage() {
  const [data, setData] = useState<McpSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fetch("/api/mcp")
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || payload.error || `HTTP ${response.status}`);
        return payload as McpSnapshot;
      })
      .then((payload) => {
        if (alive) setData(payload);
      })
      .catch((exc: Error) => {
        if (alive) {
          setError(exc.message);
          setData(null);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshKey]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-[15px] font-semibold text-[color:var(--color-ink)]">MCP 服务器</h1>
            <Badge tone="neutral">只读</Badge>
          </div>
          <p className="mt-0.5 text-[12px] text-[color:var(--color-muted)]">
            agent 通过 Codex 配置加载 MCP；这里只展示，改动请编辑配置文件后重启 Codex。
          </p>
        </div>
        <Button variant="ghost" className="ml-auto" onClick={refresh} disabled={loading}>
          {loading ? "读取中…" : "刷新"}
        </Button>
      </div>

      {data && (
        <div className="mt-2 max-w-[880px] truncate rounded-[8px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel-2)] px-2.5 py-1.5 font-mono text-[11px] text-[color:var(--color-muted)]" title={data.config_path}>
          {data.config_path}
        </div>
      )}

      {error && (
        <div className="mt-4 rounded-[12px] border border-rose-500/30 bg-rose-500/10 px-3.5 py-3 text-[12px] text-rose-600 dark:text-rose-300">
          读取 MCP 配置失败：{error}
        </div>
      )}

      {!error && loading && !data && (
        <p className="mt-4 text-[12px] text-[color:var(--color-muted)]">正在读取 MCP 配置…</p>
      )}

      {!error && data && !data.available && (
        <div className="mt-4 max-w-[880px] rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-3.5 py-4">
          <p className="text-[13px] font-medium text-[color:var(--color-ink)]">还没有可用的 MCP 配置</p>
          <p className="mt-1 text-[12px] leading-5 text-[color:var(--color-muted)]">
            {data.error === "config_missing"
              ? "配置文件不存在。用 codex mcp add 或直接编辑 config.toml 添加 [mcp_servers.*]。"
              : data.error || "配置文件无法解析。"}
          </p>
        </div>
      )}

      {!error && data && data.available && data.servers.length === 0 && (
        <div className="mt-4 max-w-[880px] rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-3.5 py-4">
          <p className="text-[13px] font-medium text-[color:var(--color-ink)]">尚未配置 MCP 服务器</p>
          <p className="mt-1 text-[12px] leading-5 text-[color:var(--color-muted)]">
            在 config.toml 里添加 [mcp_servers.名称] 后刷新本页。
          </p>
        </div>
      )}

      {!error && data && data.servers.length > 0 && (
        <ul className="mt-3 max-w-[880px] space-y-2">
          {data.servers.map((server) => (
            <li
              key={server.name}
              className="rounded-[12px] border border-[color:var(--color-edge)] bg-[color:var(--color-panel)] px-3.5 py-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium text-[color:var(--color-ink)]">{server.name}</span>
                {server.url ? <Badge tone="accent">HTTP</Badge> : <Badge tone="neutral">stdio</Badge>}
                {server.invalid && <Badge tone="red">配置异常</Badge>}
              </div>
              {server.command && (
                <div className="mt-1 break-all font-mono text-[12px] text-[color:var(--color-muted)]">
                  {server.command}
                  {server.args.length > 0 ? ` ${server.args.join(" ")}` : ""}
                </div>
              )}
              {server.url && (
                <div className="mt-1 break-all font-mono text-[12px] text-[color:var(--color-muted)]">{server.url}</div>
              )}
              {server.env_keys.length > 0 && (
                <div className="mt-1 text-[11px] text-[color:var(--color-faint)]">
                  环境变量：{server.env_keys.join(", ")}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
