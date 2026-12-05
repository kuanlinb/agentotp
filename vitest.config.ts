import { defineConfig } from "vitest/config";

// 單元測試：只測純函式（不載入 Vite 的 app 外掛）
export default defineConfig({
  test: {
    include: ["test/unit/**/*.test.ts"],
    environment: "node",
  },
});
