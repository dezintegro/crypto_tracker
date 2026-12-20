import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { pagesBuildProblems } from "./src/pagesGuard";

/**
 * Домен подключается ИСХОДНЫМ кодом, а не сборкой: правка в packages/domain
 * должна подхватываться горячей перезагрузкой, иначе разработка фронта
 * начинает требовать пересборки чужого пакета. Сервер, наоборот, потребляет
 * собранный dist — ему горячая перезагрузка не нужна, а точка входа обязана
 * быть настоящим модулем.
 */
const domainSrc = fileURLToPath(new URL("../../packages/domain/src", import.meta.url));

// Корень проекта переехал в apps/web, а .env остался в корне репозитория:
// ключи — настройка всего трекера, а не одного приложения, и раздваивать
// их файл значило бы искать, в котором из двух лежит нужный.
const envDir = fileURLToPath(new URL("../..", import.meta.url));
const configLocalPath = fileURLToPath(new URL("./src/config.local.ts", import.meta.url));

export default defineConfig(({ mode }) => {
  if (mode === "pages") {
    // loadEnv читает и .env в корне, и окружение процесса — то же, что увидит
    // сборка. Значения в сообщение не попадают: оно может осесть в логах.
    const env = loadEnv(mode, envDir, "");
    const problems = pagesBuildProblems({
      hasLocalConfig: existsSync(configLocalPath),
      env: { ...env, ...process.env },
    });
    if (problems.length > 0) {
      throw new Error(
        "Сборка для Pages запрещена:\n" +
          problems.map((problem) => `  - ${problem}`).join("\n") +
          "\nУберите перечисленное и повторите: публичная сборка не должна содержать секреты и личные данные.",
      );
    }
  }

  return {
    envDir,
    ...(mode === "pages" ? { base: "/crypto_tracker/" } : {}),
    plugins: [react()],
    resolve: {
      alias: [{ find: /^@crypto-tracker\/domain\/(.*)$/, replacement: `${domainSrc}/$1.ts` }],
    },
    test: {
      globals: true,
      environment: "node",
    },
  };
});
