import { useCallback, useEffect, useMemo, useState } from "react";
import { buildSnapshot, createPriceCache } from "./domain/buildSnapshot";
import { byAsset, bySource, bySourceKind, byStability } from "./domain/slices";
import type { AssetRow, Slice, SourceKindRow, SourceRow, StabilitySlice } from "./domain/slices";
import type { Snapshot } from "./domain/types";
import { config, isUsingExampleConfig } from "./config";
import { httpTransport } from "./transport";
import { formatAmount, formatMoment, formatShare, formatUsd } from "./format";
import { toDecimalNumber } from "./domain/decimal";
import "./styles.css";

const priceCache = createPriceCache();

/** Разрезы, которые не помещаются на главный экран, живут вкладками. */
type Tab = "source" | "asset";

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("source");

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

  // Разрезы — чистые функции над готовым Снимком: пересчитывать их
  // на каждую перерисовку незачем, а запросов они не делают вовсе.
  const slices = useMemo(
    () =>
      snapshot === undefined
        ? undefined
        : {
            stability: byStability(snapshot),
            sourceKind: bySourceKind(snapshot),
            source: bySource(snapshot),
            asset: byAsset(snapshot),
          },
    [snapshot],
  );

  return (
    <div className="app" data-busy={isLoading} aria-busy={isLoading}>
      <header className="top">
        <div>
          <h1>Портфель</h1>
          <p className="at">
            {snapshot === undefined
              ? isLoading
                ? "Собираю Снимок…"
                : "Снимка ещё нет"
              : `Снимок собран ${formatMoment(snapshot.at)}`}
          </p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={isLoading}>
          {isLoading ? "Обновляю…" : "Обновить"}
        </button>
      </header>

      {/* До первого Снимка суммы нет вовсе: ноль здесь читался бы как ответ. */}
      <p className="total">{snapshot === undefined ? "—" : formatUsd(snapshot.totalValueUsd)}</p>

      <div className="notes">
        {isUsingExampleConfig && (
          <p className="note">
            Используется пример конфигурации. Скопируйте <code>src/config.example.ts</code> в{" "}
            <code>src/config.local.ts</code> и впишите свой Адрес.
          </p>
        )}

        {error !== undefined && (
          <p className="alert" role="alert">
            Не удалось собрать Снимок: {error}
          </p>
        )}

        {/* Полнота неотделима от суммы: неполный Снимок не показывается полным. */}
        {snapshot !== undefined && snapshot.unavailableSources.length > 0 && (
          <p className="alert" role="alert">
            Данные неполные: не ответили{" "}
            {snapshot.unavailableSources.map((source) => source.title).join(", ")}. Показанная
            сумма занижена.
          </p>
        )}

        {snapshot !== undefined && snapshot.unpricedAssets.length > 0 && (
          <p className="alert" role="alert">
            Без цены: {unpricedLabel(snapshot.unpricedAssets)}. Эти Активы есть в Портфеле,
            но в сумму не вошли.
          </p>
        )}
      </div>

      {slices !== undefined && (
        <>
          <div className="panels">
            <Stability slice={slices.stability} />
            <SourceKinds slice={slices.sourceKind} />
          </div>

          <section className="tabs">
            <div className="tablist" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "source"}
                onClick={() => setTab("source")}
              >
                По Источнику
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "asset"}
                onClick={() => setTab("asset")}
              >
                По Активу
              </button>
            </div>
            <div className="tabpanel" role="tabpanel">
              {tab === "source" ? (
                <Sources slice={slices.source} />
              ) : (
                <Assets slice={slices.asset} />
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

/** Разрез 1: сколько средств под рыночным риском. */
function Stability({ slice }: { slice: StabilitySlice }) {
  return (
    <section className="panel">
      <h2>Стабильные и волатильные</h2>
      <p className="hint">Какая доля средств под рыночным риском</p>

      <div className="bar">
        {slice.rows.map((row) => (
          <span key={row.group} className={row.group} style={{ width: percent(row.share) }} />
        ))}
      </div>

      <ul className="rows">
        {slice.rows.map((row) => (
          <li key={row.group}>
            <i className={`dot ${row.group}`} />
            <span>{row.title}</span>
            <span className="value">{formatUsd(row.valueUsd)}</span>
            <span className="share">{formatShare(row.share)}</span>
          </li>
        ))}
      </ul>

      {/* Отвязавшийся Актив остаётся в стабильной категории: иначе разбивка
          перестанет быть сопоставимой ровно тогда, когда она важнее всего. */}
      {slice.depegged.length > 0 && (
        <div className="depeg" role="alert">
          Отвязка от доллара — Актив остаётся в стабильной категории:
          <ul>
            {slice.depegged.map((depeg) => (
              <li key={depeg.assetKey}>
                {depeg.symbol} в {depeg.sourceTitles.join(", ")} — по {formatUsd(depeg.priceUsd)} (
                {formatShare(depeg.deviation)} от доллара), в нём {formatUsd(depeg.valueUsd)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Разрез 2: сколько под своими ключами против чужих площадок. */
function SourceKinds({ slice }: { slice: Slice<SourceKindRow> }) {
  return (
    <section className="panel">
      <h2>По виду Источника</h2>
      <p className="hint">Сколько под моими ключами против чужих площадок</p>

      <div className="bar">
        {slice.rows.map((row) => (
          <span key={row.kind} className={`kind-${row.kind}`} style={{ width: percent(row.share) }} />
        ))}
      </div>

      <ul className="rows">
        {slice.rows.map((row) => (
          <li key={row.kind}>
            <i className={`dot kind-${row.kind}`} />
            <span>{row.title}</span>
            <span className="value">{formatUsd(row.valueUsd)}</span>
            <span className="share">{formatShare(row.share)}</span>
          </li>
        ))}
      </ul>

      {slice.rows.length === 0 && <p className="empty">Холдингов нет.</p>}
    </section>
  );
}

/** Разрез 3: стоимость каждого Источника. */
function Sources({ slice }: { slice: Slice<SourceRow> }) {
  if (slice.rows.length === 0) {
    return <p className="empty">Холдингов нет.</p>;
  }

  return (
    <table>
      <thead>
        <tr>
          <th>Источник</th>
          <th className="num">Стоимость</th>
          <th className="num">Доля</th>
        </tr>
      </thead>
      <tbody>
        {slice.rows.map((row) => (
          <tr key={row.sourceId}>
            <td>
              {row.title} <span className="kind-tag">{kindTitle(row.kind)}</span>
            </td>
            <td className="num">{formatUsd(row.valueUsd)}</td>
            <td className="num">{formatShare(row.share)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Разрез 4: один Актив из нескольких Источников — одной строкой. Складывается
 * стоимость: она в Базовой валюте и общая. Количества показываются по местам,
 * каждое со своим числом знаков (подробности — в slices.ts).
 */
/**
 * Активы без цены перечисляются не полностью: спотовая пыль перп-декса даёт
 * их полторы сотни, и полный список утопил бы предупреждение. Число названо
 * целиком — умолчания нет, есть сокращение.
 */
const UNPRICED_SHOWN = 8;

function unpricedLabel(symbols: string[]): string {
  if (symbols.length <= UNPRICED_SHOWN) {
    return symbols.join(", ");
  }
  return `${symbols.slice(0, UNPRICED_SHOWN).join(", ")} и ещё ${symbols.length - UNPRICED_SHOWN}`;
}

/**
 * Количество Актива в строке. Считается на границе отображения: у одного
 * и того же Актива в разных Источниках может быть разное число знаков
 * (у USDC на Hyperliquid их восемь, а в Сетях шесть), поэтому складывать
 * минимальные единицы напрямую нельзя, а привести к числу для показа — можно.
 */
function totalAmount(row: AssetRow): string {
  const total = row.places.reduce(
    (sum, place) => sum + toDecimalNumber(place.amount, place.decimals),
    0,
  );
  return `${total.toLocaleString("ru-RU", { maximumFractionDigits: 6 })} ${row.symbol}`;
}

function Assets({ slice }: { slice: Slice<AssetRow> }) {
  // Один и тот же symbol может стоять у разных Активов: USDT на Ethereum —
  // эмиссия Tether, а на BSC — расписка Binance-Peg со своей котировкой.
  // Такие строки подписываются Источниками, иначе они неразличимы.
  const seen = new Map<string, number>();
  for (const row of slice.rows) {
    seen.set(row.symbol, (seen.get(row.symbol) ?? 0) + 1);
  }
  const ambiguous = new Set([...seen].filter(([, count]) => count > 1).map(([symbol]) => symbol));

  if (slice.rows.length === 0) {
    return <p className="empty">Холдингов нет.</p>;
  }

  return (
    <div>
      {slice.rows.map((row) => (
        <details className="asset" key={row.identity}>
          <summary>
            <span>
              <span className="symbol">{row.symbol}</span>
              {ambiguous.has(row.symbol) && (
                <span className="where">{row.places.map((place) => place.sourceTitle).join(", ")}</span>
              )}
              {row.stable && <span className="tag">стабильный</span>}
              {row.hasUnpriced && <span className="tag">часть без цены</span>}
            </span>
            <span className="amount">{totalAmount(row)}</span>
            <span className="value">{formatUsd(row.valueUsd)}</span>
            <span className="share">{formatShare(row.share)}</span>
          </summary>

          <table className="places">
            <tbody>
              {row.places.map((place) => (
                <tr key={`${place.sourceId}:${place.assetKey}`}>
                  <td>
                    {place.sourceTitle} <span className="kind-tag">{kindTitle(place.sourceKind)}</span>
                  </td>
                  <td className="amount">
                    {formatAmount(place.amount, place.decimals)} {row.symbol}
                  </td>
                  <td className="value">
                    {place.valueUsd === undefined ? "без цены" : formatUsd(place.valueUsd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}
    </div>
  );
}

function percent(share: number): string {
  return `${share * 100}%`;
}

function kindTitle(kind: SourceRow["kind"]): string {
  return kind === "onchain" ? "он-чейн" : kind === "perp-dex" ? "перп-декс" : "биржа";
}
