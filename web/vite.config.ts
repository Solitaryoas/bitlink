import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      // 开发时后端是 `bitlink serve`，SSE 也要走代理，否则 EventSource 跨域
      "/api": { target: "http://127.0.0.1:8788", changeOrigin: true },
    },
  },
});
