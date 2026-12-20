/**
 * Предохранитель сборки для GitHub Pages.
 *
 * Сборка для Pages публична: любой посетитель может открыть её бандл.
 * Ключи CoinGecko и toncenter, адрес и токен API, а также личные Адреса
 * из config.local.ts не должны попасть туда даже случайно. Поэтому режим
 * `--mode pages` падает с понятным сообщением, если что-то из этого задано,
 * а не полагается на внимательность владельца.
 *
 * Чистая функция, чтобы её можно было проверить тестом без запуска Vite.
 */
export const FORBIDDEN_PAGES_ENV = [
  "VITE_COINGECKO_API_KEY",
  "VITE_TONCENTER_API_KEY",
  "VITE_API_URL",
  "VITE_API_TOKEN",
] as const;

export function pagesBuildProblems(input: {
  hasLocalConfig: boolean;
  env: Record<string, string | undefined>;
}): string[] {
  const problems: string[] = [];
  if (input.hasLocalConfig) {
    problems.push(
      "существует apps/web/src/config.local.ts — в нём могут быть личные Адреса и настройки",
    );
  }
  for (const name of FORBIDDEN_PAGES_ENV) {
    const value = input.env[name];
    if (typeof value === "string" && value.trim() !== "") {
      problems.push(
        `задана переменная ${name} — ключи и параметры сервера не должны попадать в публичную сборку`,
      );
    }
  }
  return problems;
}
