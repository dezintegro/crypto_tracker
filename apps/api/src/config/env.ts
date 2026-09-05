/**
 * Переменные окружения читаются один раз и на старте: сервер, поднявшийся
 * без ключа шифрования, обнаружил бы это только в момент сохранения ключа
 * Bybit — то есть в самый неудачный момент.
 */
export type Env = {
  databaseUrl: string;
  apiToken: string;
  credentialsKey: Buffer;
  port: number;
  /**
   * Кому браузер разрешит обращаться к API. Пустой список означает, что
   * из браузера к серверу не ходят вовсе, — это законное состояние: фронт
   * этапа считает Портфель сам, и обращение к API у него ровно одно.
   */
  allowedOrigins: string[];
};

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`Не задана переменная окружения ${name}`);
  }
  return value;
}

/**
 * Ключ шифрования — ровно 32 байта для AES-256-GCM, в hex. Проверяется здесь,
 * а не при первом использовании: короткий ключ означает, что сервер поднят
 * неправильно, и узнать об этом надо на старте.
 */
export function readCredentialsKey(name = "CREDENTIALS_ENCRYPTION_KEY"): Buffer {
  const raw = required(name);
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error(`${name} должен быть 32 байтами в hex (64 знака), получено ${raw.length}`);
  }
  return Buffer.from(raw, "hex");
}

export function readEnv(): Env {
  return {
    databaseUrl: required("DATABASE_URL"),
    apiToken: required("API_TOKEN"),
    credentialsKey: readCredentialsKey(),
    port: Number(process.env.PORT ?? 3001),
    allowedOrigins: readOrigins(),
  };
}

/**
 * Список через запятую. Звёздочка не поддерживается намеренно: заголовок
 * Authorization требует поимённого разрешения, а «всем можно» на сервере
 * с картой чужих денег — не то умолчание, которое стоит делать удобным.
 */
function readOrigins(name = "ALLOWED_ORIGINS"): string[] {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return [];
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
}
