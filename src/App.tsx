import { useCallback, useEffect, useState } from "react";
import { buildSnapshot, createPriceCache } from "./domain/buildSnapshot";
import type { Snapshot } from "./domain/types";
import { config, isUsingExampleConfig } from "./config";
import { httpTransport } from "./transport";
import { formatUsd } from "./format";

const priceCache = createPriceCache();

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setError(undefined);
    try {
      setSnapshot(await buildSnapshot(config, httpTransport, { priceCache }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <main>
      <h1>Портфель</h1>

      {isUsingExampleConfig && (
        <p role="note">
          Используется пример конфигурации. Скопируйте <code>src/config.example.ts</code> в{" "}
          <code>src/config.local.ts</code> и впишите свой Адрес.
        </p>
      )}

      <button type="button" onClick={() => void refresh()} disabled={isLoading}>
        {isLoading ? "Обновляю…" : "Обновить"}
      </button>

      {error !== undefined && <p role="alert">Не удалось собрать Снимок: {error}</p>}

      {snapshot !== undefined && (
        <>
          <p>{formatUsd(snapshot.totalValueUsd)}</p>

          {snapshot.unpricedAssets.length > 0 && (
            <p role="alert">
              Без цены: {snapshot.unpricedAssets.join(", ")}. Эти Активы есть в Портфеле, но
              в сумму не вошли.
            </p>
          )}

          {snapshot.unavailableSources.length > 0 && (
            <p role="alert">
              Данные неполные: не ответили{" "}
              {snapshot.unavailableSources.map((source) => source.title).join(", ")}. Показанная
              сумма занижена.
            </p>
          )}

          <p>Снимок собран {snapshot.at.toLocaleString("ru-RU")}</p>
        </>
      )}
    </main>
  );
}
