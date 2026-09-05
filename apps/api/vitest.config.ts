import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import swc from "unplugin-swc";

/**
 * Nest строит внедрение зависимостей на метаданных типов, которые esbuild
 * не эмитит вовсе. Поэтому тесты компилируются SWC — иначе контроллер
 * с зависимостью в конструкторе не соберётся, а ошибка будет выглядеть
 * как «Nest can't resolve dependencies».
 */
/**
 * Домен подключается ИСХОДНЫМ кодом, как и во фронте: иначе прогон тестов
 * требовал бы сначала собрать соседний пакет, и забытая пересборка выглядела
 * бы как «модуль не найден». Собранный dist нужен только боевому серверу.
 */
const domainSrc = fileURLToPath(new URL("../../packages/domain/src", import.meta.url));

export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  resolve: {
    alias: [{ find: /^@crypto-tracker\/domain\/(.*)$/, replacement: `${domainSrc}/$1.ts` }],
  },
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
    globalSetup: ["./vitest.globalSetup.ts"],
    // Один процесс на все файлы: контейнер базы один, и параллельные наборы
    // тестов затирали бы друг другу строки.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
