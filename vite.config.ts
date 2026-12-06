import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";
import { fileURLToPath } from "node:url";

// 不用 __dirname：Vite 之後的設定檔載入方式不支援，Cloudflare 建置時會印出一堆警告
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    cloudflare(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "web/src",
      filename: "sw.ts",
      registerType: "prompt",
      injectRegister: false,
      manifest: false, // 自己寫在 web/public/manifest.webmanifest
      injectManifest: { globPatterns: ["**/*.{js,css,html,svg,png,wasm,webmanifest}"], maximumFileSizeToCacheInBytes: 5 * 1024 * 1024 },
    }),
  ],
  root: ".",
  publicDir: "web/public",
  resolve: { alias: { "@": here("./web/src"), "@shared": here("./shared") } },
  build: { outDir: "dist" },
});
