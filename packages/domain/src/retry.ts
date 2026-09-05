export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Повторяет попытку с нарастающей задержкой. Источник объявляется недоступным
 * только после исчерпания попыток: разовый таймаут публичного узла не должен
 * портить Снимок.
 */
export async function withRetry<T>(
  attempt: () => Promise<T>,
  options: { attempts: number; baseDelayMs: number; sleep: Sleep },
): Promise<T> {
  let lastError: unknown;

  for (let tryNumber = 0; tryNumber < options.attempts; tryNumber += 1) {
    try {
      return await attempt();
    } catch (cause) {
      lastError = cause;
      if (tryNumber < options.attempts - 1) {
        await options.sleep(options.baseDelayMs * 2 ** tryNumber);
      }
    }
  }

  throw lastError;
}

/** Общий предельный срок: зависший Источник не должен подвешивать сборку. */
export function withDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("истёк общий предельный срок сборки Снимка"));
      return;
    }
    const onAbort = () => reject(new Error("истёк общий предельный срок сборки Снимка"));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
