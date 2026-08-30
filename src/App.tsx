import { useCallback, useEffect, useMemo, useState } from "react";
import { buildSnapshot, createPriceCache } from "./domain/buildSnapshot";
import { byAddress, byAsset, bySource, bySourceKind, byStability } from "./domain/slices";
import type {
  AddressRow,
  AssetPlace,
  AssetRow,
  Slice,
  SourceKindRow,
  SourceRow,
  StabilitySlice,
} from "./domain/slices";
import type { Snapshot } from "./domain/types";
import { config, isUsingExampleConfig } from "./config";
import { httpTransport } from "./transport";
import { formatAmount, formatMoment, formatShare, formatUsd } from "./format";
import { toDecimalNumber } from "./domain/decimal";
import "./styles.css";

const priceCache = createPriceCache();

/** Разрезы, которые не помещаются на главный экран, живут вкладками. */
type Tab = "source" | "asset" | "address";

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
            address: byAddress(snapshot),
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
              <button
                type="button"
                role="tab"
                aria-selected={tab === "address"}
                onClick={() => setTab("address")}
              >
                По Адресу
              </button>
            </div>
            <div className="tabpanel" role="tabpanel">
              {tab === "source" ? (
                <Sources slice={slices.source} />
              ) : tab === "asset" ? (
                <Assets slice={slices.asset} />
              ) : (
                <Addresses slice={slices.address} />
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

/**
 * Разрез 3: стоимость каждого Источника, с раскрытием до Адресов. Один
 * Источник читает все Адреса своей Сети сразу, поэтому без раскрытия холодный
 * и торговый Кошелёк в одной Сети читались бы одной слипшейся строкой.
 */
function Sources({ slice }: { slice: Slice<SourceRow> }) {
  if (slice.rows.length === 0) {
    return <p className="empty">Холдингов нет.</p>;
  }

  return (
    <div>
      {slice.rows.map((row) => (
        <details className="fold no-amount" key={row.sourceId}>
          <summary>
            <span>
              <span className="symbol">{row.title}</span>{" "}
              <span className="kind-tag">{kindTitle(row.kind)}</span>
            </span>
            <span className="value">{formatUsd(row.valueUsd)}</span>
            <span className="share">{formatShare(row.share)}</span>
          </summary>

          <Places places={row.places} />
        </details>
      ))}
    </div>
  );
}

/**
 * Раскрытие строки: из чего она набралась. Адрес виден в каждой строке —
 * гранулярность нужна во всех разрезах, а не только во вкладке «По Адресу».
 */
function Places({ places }: { places: AssetPlace[] }) {
  return (
    <table className="places">
      <tbody>
        {places.map((place) => (
          // Ключ несёт и Адрес: один Актив одной Сети лежит на нескольких
          // Адресах владельца, и без Адреса строки были бы неразличимы.
          <tr key={`${place.sourceId}:${place.assetKey}:${place.address ?? ""}`}>
            <td>
              {place.sourceTitle} <span className="kind-tag">{kindTitle(place.sourceKind)}</span>
              {/* Адрес виден в каждой строке раскрытия, а не только во вкладке «По Адресу». */}
              <AddressLabel address={place.address} wallet={place.wallet} />
            </td>
            <td className="amount">
              {formatAmount(place.amount, place.decimals)} {place.symbol}
            </td>
            <td className="value">
              {place.valueUsd === undefined ? "без цены" : formatUsd(place.valueUsd)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Разрез 5: стоимость каждого Адреса. Строка — про Адрес, а не про пару
 * Адрес—Источник: один EVM-Адрес во всех шести Сетях даёт одну строку,
 * а в каких Сетях он набрался, видно в раскрытии.
 */
function Addresses({ slice }: { slice: Slice<AddressRow> }) {
  if (slice.rows.length === 0) {
    return <p className="empty">Холдингов нет.</p>;
  }

  return (
    <div>
      {slice.rows.map((row) => (
        <details className="fold no-amount" key={row.key}>
          <summary>
            <span>
              {row.wallet === undefined ? (
                // Без ярлыка строка подписана самим Адресом; у группы
                // Источников без Адреса — её честным названием.
                <span className="symbol" title={row.address}>
                  {row.address === undefined ? row.title : shortAddress(row.address)}
                </span>
              ) : (
                <>
                  <span className="symbol">{row.wallet}</span>
                  <AddressLabel address={row.address} />
                </>
              )}
              {row.hasUnpriced && <span className="tag">часть без цены</span>}
            </span>
            <span className="value">{formatUsd(row.valueUsd)}</span>
            <span className="share">{formatShare(row.share)}</span>
          </summary>

          {/* Где Адрес набрался: одна строка разреза собрана из шести Сетей. */}
          <p className="in-sources">
            {row.sources
              .map((source) => `${source.title} — ${formatUsd(source.valueUsd)}`)
              .join(" · ")}
          </p>

          <table className="places">
            <tbody>
              {row.assets.map((asset) => (
                <tr key={asset.identity}>
                  <td>
                    <span className="symbol">{asset.symbol}</span>
                    <span className="where">
                      {asset.places.map((place) => place.sourceTitle).join(", ")}
                    </span>
                    {asset.hasUnpriced && <span className="tag">часть без цены</span>}
                  </td>
                  <td className="amount">{placesAmount(asset.places, asset.symbol)}</td>
                  <td className="value">{formatUsd(asset.valueUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}
    </div>
  );
}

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
function placesAmount(places: AssetPlace[], symbol: string): string {
  const total = places.reduce(
    (sum, place) => sum + toDecimalNumber(place.amount, place.decimals),
    0,
  );
  return `${total.toLocaleString("ru-RU", { maximumFractionDigits: 6 })} ${symbol}`;
}

/**
 * Разрез 4: один Актив из нескольких Источников — одной строкой. Складывается
 * стоимость: она в Базовой валюте и общая. Количества показываются по местам,
 * каждое со своим числом знаков (подробности — в slices.ts).
 */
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
        <details className="fold" key={row.identity}>
          <summary>
            <span>
              <span className="symbol">{row.symbol}</span>
              {ambiguous.has(row.symbol) && (
                <span className="where">{row.places.map((place) => place.sourceTitle).join(", ")}</span>
              )}
              {row.stable && <span className="tag">стабильный</span>}
              {row.hasUnpriced && <span className="tag">часть без цены</span>}
            </span>
            <span className="amount">{placesAmount(row.places, row.symbol)}</span>
            <span className="value">{formatUsd(row.valueUsd)}</span>
            <span className="share">{formatShare(row.share)}</span>
          </summary>

          <Places places={row.places} />
        </details>
      ))}
    </div>
  );
}

/**
 * Чем подписан Адрес: сокращённой записью — начало и конец, — потому что две
 * строки шестнадцатеричных цифр целиком неразличимы на глаз. Полный Адрес
 * остаётся доступен в title. Рядом стоит ярлык Кошелька, если владелец его
 * дал: он подписывает Адрес, а не заменяет его. У биржи Адреса нет вовсе,
 * и подписи тоже.
 */
function AddressLabel({ address, wallet }: { address?: string; wallet?: string }) {
  if (address === undefined) {
    return wallet === undefined ? null : <span className="where">{wallet}</span>;
  }
  return (
    <span className="where" title={address}>
      {shortAddress(address)}
      {wallet !== undefined && <span className="wallet"> · {wallet}</span>}
    </span>
  );
}

/** Сокращение Адреса до начала и конца. Полная запись остаётся в title. */
function shortAddress(address: string): string {
  return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

function percent(share: number): string {
  return `${share * 100}%`;
}

function kindTitle(kind: SourceRow["kind"]): string {
  return kind === "onchain" ? "он-чейн" : kind === "perp-dex" ? "перп-декс" : "биржа";
}
