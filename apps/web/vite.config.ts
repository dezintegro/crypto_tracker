import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Домен подключается ИСХОДНЫМ кодом, а не сборкой: правка в packages/domain
 * должна подхватываться горячей перезагрузкой, иначе разработка фронта
 * начинает требовать пересборки чужого пакета. Сервер, наоборот, потребляет
 * собранный dist — ему горячая перезагрузка не нужна, а точка входа обязана
 * быть настоящим модулем.
 */
const domainSrc = fileURLToPath(new URL("../../packages/domain/src", import.meta.url));

export default defineConfig({
  // Корень проекта переехал в apps/web, а .env остался в корне репозитория:
  // ключи — настройка всего трекера, а не одного приложения, и раздваивать
  // их файл значило бы искать, в котором из двух лежит нужный.
  envDir: fileURLToPath(new URL("../..", import.meta.url)),
  plugins: [react()],
  resolve: {
    alias: [{ find: /^@crypto-tracker\/domain\/(.*)$/, replacement: `${domainSrc}/$1.ts` }],
  },
  test: {
    globals: true,
    environment: "node",
  },
});
