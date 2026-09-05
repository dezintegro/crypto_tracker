import { execFileSync } from "node:child_process";
import { createServer } from "node:net";

/**
 * Тесты сервера идут против НАСТОЯЩЕГО Postgres, а не против подмены:
 * проверять надо ровно то, что отличает базу от объекта в памяти —
 * уникальность, каскады и точность NUMERIC. Контейнер поднимается свой,
 * одноразовый: тест не должен зависеть от того, что у разработчика уже
 * запущено, и не должен портить его данные.
 */
const IMAGE = "postgres:17-alpine";
const NAME = `crypto-tracker-test-${process.pid}`;

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("Не удалось занять свободный порт"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

export async function setup(): Promise<void> {
  const port = await freePort();
  docker([
    "run", "-d", "--rm", "--name", NAME,
    "-e", "POSTGRES_PASSWORD=test",
    "-e", "POSTGRES_USER=test",
    "-e", "POSTGRES_DB=test",
    "-p", `${port}:5432`,
    IMAGE,
  ]);

  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      docker(["exec", NAME, "pg_isready", "-U", "test"]);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres для тестов не поднялся за минуту");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  const url = `postgresql://test:test@localhost:${port}/test`;
  process.env.DATABASE_URL = url;
  // Токен едет в заголовке HTTP, а тот принимает только latin-1.
  process.env.API_TOKEN ??= "test-token-do-not-reuse";
  process.env.CREDENTIALS_ENCRYPTION_KEY ??= "0".repeat(64);

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "ignore",
  });
}

export function teardown(): void {
  try {
    docker(["rm", "-f", NAME]);
  } catch {
    // Контейнер мог не подняться вовсе — тогда убирать нечего.
  }
}
