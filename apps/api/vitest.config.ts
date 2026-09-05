import { defineConfig } from "vitest/config";
import swc from "unplugin-swc";

/**
 * Nest строит внедрение зависимостей на метаданных типов, которые esbuild
 * не эмитит вовсе. Поэтому тесты компилируются SWC — иначе контроллер
 * с зависимостью в конструкторе не соберётся, а ошибка будет выглядеть
 * как «Nest can't resolve dependencies».
 */
export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
