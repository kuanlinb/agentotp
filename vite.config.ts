import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";
import path from "node:path";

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
  resolve: { alias: { "@": path.resolve(__dirname, "web/src"), "@shared": path.resolve(__dirname, "shared") } },
  build: { outDir: "dist" },
});
