import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { applyWatchlist, relabel } from "./domain/watchlist";
import type { Watchlist } from "./domain/watchlist";
import { config, isUsingExampleConfig, referenceOverrides } from "./config";
import { AddressesPage } from "./AddressesPage";
import { loadPreviousWatchlist, loadWatchlist, saveWatchlist } from "./watchlistStore";
import { httpTransport } from "./transport";
import { formatAmount, formatMoment, formatShare, formatUsd } from "./format";
import { toDecimalNumber } from "./domain/decimal";
import "./styles.css";

const priceCache = createPriceCache();

/** Разрезы, которые не помещаются на главный экран, живут вкладками. */
type Tab = "source" | "asset" | "address";

const ADDRESSES_ROUTE = "#/addresses";

/**
 * Две страницы — дашборд и Адреса — различаются хэшем. Роутер ради двух
 * экранов был бы дороже самой задачи, а хэш переживает перезагрузку
 * и работает без сервера.
 */
function useRoute(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const listen = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", listen);
    return () => window.removeEventListener("hashchange", listen);
  }, []);
  return hash;
}

/**
 * Что именно нужно пойти и прочитать. Ярлыки Кошельков сюда не входят:
 * ярлык подписывает Адрес и ни на один остаток не влияет, поэтому его
 * правка не должна стоить похода в сеть.
 */
function readingKey(list: Watchlist): string {
  const addresses = list.entries
    .map((entry) => `${entry.family}:${entry.address}:${entry.perp === true ? "p" : ""}`)
    .join("|");
  return `${addresses}#${list.perpDexes.hyperliquid ? "h" : ""}${list.perpDexes.lighter ? "l" : ""}`;
}

/** Сколько ждать после правки Списка, прежде чем идти в сеть за новым Снимком. */
const REFRESH_DEBOUNCE_MS = 400;

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("source");
  const route = useRoute();

  const [stored, setStored] = useState(() => loadWatchlist(config));
  const [canPersist, setCanPersist] = useState(true);
  // Список до последней правки: неверное движение отменяется, а не
  // восстанавливается по памяти.
  const [previous, setPrevious] = useState<Watchlist | undefined>(() => loadPreviousWatchlist());

  const effectiveConfig = useMemo(() => applyWatchlist(config, stored.list), [stored.list]);
  // Читалка берёт конфигурацию из ссылки: пересобирать refresh на каждую
  // правку Списка незачем, а устаревшее замыкание прочитало бы старые Адреса.
  const configRef = useRef(effectiveConfig);
  configRef.current = effectiveConfig;

  // Сборка Снимка может начаться, пока не закончилась предыдущая: Адрес
  // завели вторым подряд. Ответ обгоняющей сборки не должен затирать более
  // свежую — иначе на экране окажется сумма для уже неверного Списка.
  const run = useRef(0);

  const refresh = useCallback(async () => {
    const id = (run.current += 1);
    setIsLoading(true);
    setError(undefined);
    try {
      const built = await buildSnapshot(configRef.current, httpTransport, { priceCache });
      if (id === run.current) {
        setSnapshot(built);
      }
    } catch (cause) {
      if (id === run.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (id === run.current) {
        setIsLoading(false);
      }
    }
  }, []);

  // Правка Списка сама пересобирает Снимок: сумма отвечает тому Списку,
  // который виден, а не тому, который был при загрузке страницы.
  const key = readingKey(stored.list);
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), REFRESH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [refresh, key]);

  const changeWatchlist = useCallback((list: Watchlist) => {
    setStored((was) => {
      setPrevious(was.list);
      return { ...was, list, seeded: false };
    });
    setCanPersist(saveWatchlist(list));
  }, []);

  // Ярлыки Кошельков берутся из Списка, а не из Снимка: переименование
  // Кошелька видно сразу и не стоит похода в сеть — ярлык подписывает Адрес
  // и ни на один остаток не влияет (CONTEXT.md, «Кошелёк»).
  const shown = useMemo(
    () => (snapshot === undefined ? undefined : relabel(snapshot, stored.list)),
    [snapshot, stored.list],
  );

  // Разрезы — чистые функции над готовым Снимком: пересчитывать их
  // на каждую перерисовку незачем, а запросов они не делают вовсе.
  const slices = useMemo(
    () =>
      shown === undefined
        ? undefined
        : {
            stability: byStability(shown),
            sourceKind: bySourceKind(shown),
            source: bySource(shown),
            asset: byAsset(shown),
            address: byAddress(shown),
          },
    [shown],
  );

  if (route === ADDRESSES_ROUTE) {
    return (
      <AddressesPage
        list={stored.list}
        previous={previous}
        dropped={stored.dropped}
        canPersist={canPersist}
        onChange={changeWatchlist}
        onBack={() => {
          window.location.hash = "#/";
        }}
      />
    );
  }

  return (
    <div className="app" data-busy={isLoading} aria-busy={isLoading}>
      <header className="top">
        <div>
          <h1>Портфель</h1>
          <p className="at">
            {shown === undefined
              ? isLoading
                ? "Собираю Снимок…"
                : "Снимка ещё нет"
              : `Снимок собран ${formatMoment(shown.at)}`}
          </p>
        </div>
        <div className="actions">
          <a className="button" href={ADDRESSES_ROUTE}>
            Адреса
            <span className="count">{stored.list.entries.length}</span>
          </a>
          <button type="button" onClick={() => void refresh()} disabled={isLoading}>
            {isLoading ? "Обновляю…" : "Обновить"}
          </button>
        </div>
      </header>

      {/* До первого Снимка суммы нет вовсе: ноль здесь читался бы как ответ. */}
      <p className="total">{shown === undefined ? "—" : formatUsd(shown.totalValueUsd)}</p>

      <div className="notes">
        {/* Пустой Список — это не поломка, а состояние свежего браузера:
            считать нечего, и сказать об этом надо прямо. */}
        {stored.list.entries.length === 0 && (
          <p className="note">
            Ни одного Адреса не отслеживается.{" "}
            <a href={ADDRESSES_ROUTE}>Заведите Адрес</a>, чтобы было что считать.
            {isUsingExampleConfig && " Файл конфигурации сейчас — пример из репозитория."}
          </p>
        )}

        {/* Подменённая справочная таблица не обновляется вместе с репозиторием:
            новый Актив до Портфеля не доедет, а средства на нём просто
            не будут считаться при формально полном Снимке. */}
        {referenceOverrides.length > 0 && (
          <p className="note">
            Личная конфигурация подменяет справочные таблицы:{" "}
            {referenceOverrides.join(", ")}. Новые Активы из репозитория в них
            не попадут — удалите поле из <code>src/config.local.ts</code>, если
            подмена больше не нужна.
          </p>
        )}

        {error !== undefined && (
          <p className="alert" role="alert">
            Не удалось собрать Снимок: {error}
          </p>
        )}

        {/* Полнота неотделима от суммы: неполный Снимок не показывается полным. */}
        {shown !== undefined && shown.unavailableSources.length > 0 && (
          <p className="alert" role="alert">
            Данные неполные: не ответили{" "}
            {shown.unavailableSources.map((source) => source.title).join(", ")}. Показанная
            сумма занижена.
          </p>
        )}

        {shown !== undefined && shown.unpricedAssets.length > 0 && (
          <p className="alert" role="alert">
            Без цены: {unpricedLabel(shown.unpricedAssets)}. Эти Активы есть в Портфеле,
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
        <PlaceRows places={places} />
      </tbody>
    </table>
  );
}

/** Те же строки без обёртки: разрез по Активу вставляет между ними формы. */
function PlaceRows({ places }: { places: AssetPlace[] }) {
  return (
    <>
      {places.map((place) => (
          // Ключ несёт и Адрес: один Актив одной Сети лежит на нескольких
          // Адресах владельца, и без Адреса строки были бы неразличимы.
          <tr key={`${place.sourceId}:${place.assetKey}:${place.address ?? ""}`}>
            <td>
              {place.sourceTitle} <span className="kind-tag">{kindTitle(place.sourceKind)}</span>
              {/* Счёт внутри Источника: у Hyperliquid спот и перпы — разные
                  леджеры, и без подписи две строки на одном Адресе с одним
                  символом были бы неотличимы. */}
              {place.account !== undefined && (
                <>
                  {" "}
                  <span className="kind-tag">{place.account}</span>
                </>
              )}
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
    </>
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
                      {sourceTitles(asset.places)}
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
 * Разрез 4: Базовый актив — одной строкой. Складывается стоимость, а вместе
 * с ней и количество: Базовый актив объявлен так, что одна единица любой
 * его формы равна одной его единице (см. Asset.base). Поэтому 11,9 SOL
 * плюс 7,66 WSOL — это ровно 19,56 SOL.
 *
 * Внутри строки формы не смешиваются: у каждой своя котировка, и просадка
 * мостовой эмиссии видна отдельным подытогом. Одна форма — обычный случай,
 * и лишнего уровня тогда не появляется.
 */
function Assets({ slice }: { slice: Slice<AssetRow> }) {
  // Один и тот же symbol может стоять у разных строк: доллар обеспечения
  // перп-счёта и USD ручного ввода. Такие строки подписываются Источниками,
  // иначе они неразличимы.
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
                <span className="where">{sourceTitles(row.places)}</span>
              )}
              {row.stable && <span className="tag">стабильный</span>}
              {row.hasUnpriced && <span className="tag">часть без цены</span>}
            </span>
            <span className="amount">{placesAmount(row.places, row.symbol)}</span>
            <span className="value">{formatUsd(row.valueUsd)}</span>
            <span className="share">{formatShare(row.share)}</span>
          </summary>

          {row.forms.length === 1 ? (
            <Places places={row.places} />
          ) : (
            <table className="places">
              <tbody>
                {row.forms.map((form) => (
                  <Fragment key={form.identity}>
                    <tr className="form">
                      <td>
                        <span className="symbol">{form.symbol}</span>
                        <span className="where">{sourceTitles(form.places)}</span>
                      </td>
                      <td className="amount">{placesAmount(form.places, form.symbol)}</td>
                      <td className="value">{formatUsd(form.valueUsd)}</td>
                    </tr>
                    <PlaceRows places={form.places} />
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
        </details>
      ))}
    </div>
  );
}

/**
 * Источники, в которых лежит Актив, — перечислением и без повторов. Мест
 * в одном Источнике бывает несколько: один Актив на двух Адресах владельца
 * в одной Сети — это две записи, но Источник у них один, и называть его
 * дважды значит показывать «BNB Smart Chain, BNB Smart Chain».
 */
function sourceTitles(places: AssetPlace[]): string {
  return [...new Set(places.map((place) => place.sourceTitle))].join(", ");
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
