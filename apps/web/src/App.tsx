import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildSnapshot, createPriceCache } from "@crypto-tracker/domain/buildSnapshot";
import { byAddress, byAsset, bySource, bySourceKind, byStability } from "@crypto-tracker/domain/slices";
import type { AddressRow, StabilitySlice } from "@crypto-tracker/domain/slices";
import { PERP_DEX_IDS } from "@crypto-tracker/domain/types";
import type { Snapshot } from "@crypto-tracker/domain/types";
import { applyWatchlist, relabel } from "@crypto-tracker/domain/watchlist";
import type { Watchlist } from "@crypto-tracker/domain/watchlist";
import { config, isUsingExampleConfig, referenceOverrides } from "./config";
import { AddressesModal } from "./AddressesModal";
import {
  loadPreviousWatchlist,
  loadServerImport,
  loadWatchlist,
  saveServerImport,
  saveWatchlist,
} from "./watchlistStore";
import type { ServerImport } from "./watchlistImport";
import { httpTransport } from "./transport";
import { formatAgo, formatShare, formatSnapshotMoment, formatUsd } from "./format";
import { TotalCard } from "./dashboard/TotalCard";
import { ShareWidget } from "./dashboard/ShareWidget";
import { TreemapWidget } from "./dashboard/TreemapWidget";
import { BarWidget } from "./dashboard/BarWidget";
import type { ShareRow } from "./dashboard/ShareWidget";
import { Drawer } from "./dashboard/Drawer";
import { ThemeToggle } from "./dashboard/ThemeToggle";
import { ADDRESSES_ROUTE, addressesRoute, drawerRoute, parseAddresses, parseDrawer } from "./dashboard/routes";
import { addressSub, addressTitle, assetIdentityByKey, assetSub, labelNudge, nameList, plural, sourceSub } from "./dashboard/rowModel";
import { foldSources } from "./dashboard/fold";
import { useNow } from "./ui/useNow";
import { toast } from "./ui/toast";
import { useTheme } from "./theme";
import { useDashboardGapCheck } from "./dashboard/devChecks";
import { Tooltip } from "./ui/Tooltip";
import { Toaster } from "./ui/toast";
import "./styles.css";

const priceCache = createPriceCache();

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
  // Все флаги, а не перечень букв: забытый в нём декс не пересобирал бы Снимок
  // при включении галочки.
  const dexes = PERP_DEX_IDS.filter((dex) => list.perpDexes[dex]).join(",");
  return `${addresses}#${dexes}`;
}

/** Сколько ждать после правки Списка, прежде чем идти в сеть за новым Снимком. */
const REFRESH_DEBOUNCE_MS = 400;

/** Тултип и тост — по одному на страницу, над любым её состоянием. */
export function App() {
  return (
    <>
      <Portfolio />
      <Tooltip />
      <Toaster />
    </>
  );
}

function Portfolio() {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const route = useRoute();
  const [theme, setTheme] = useTheme();

  const [stored, setStored] = useState(() => loadWatchlist(config));
  const [canPersist, setCanPersist] = useState(true);
  // Список до последней правки: неверное движение отменяется, а не
  // восстанавливается по памяти.
  const [previous, setPrevious] = useState<Watchlist | undefined>(() => loadPreviousWatchlist());
  // Состоялся ли переезд Списка на сервер (ADR-0009). Хранилище знает об этом
  // одно место — watchlistStore, как и о самом Списке.
  const [serverImport, setServerImport] = useState<ServerImport | undefined>(() =>
    loadServerImport(),
  );

  const effectiveConfig = useMemo(() => applyWatchlist(config, stored.list), [stored.list]);
  // Читалка берёт конфигурацию из ссылки: пересобирать refresh на каждую
  // правку Списка незачем, а устаревшее замыкание прочитало бы старые Адреса.
  const configRef = useRef(effectiveConfig);
  configRef.current = effectiveConfig;

  // Сборка Снимка может начаться, пока не закончилась предыдущая: Адрес
  // завели вторым подряд. Ответ обгоняющей сборки не должен затирать более
  // свежую — иначе на экране окажется сумма для уже неверного Списка.
  const run = useRef(0);

  // Ручная пересборка подтверждается тостом; пересборка по правке Списка —
  // нет: владелец её не просил, и тост о ней был бы шумом.
  const refresh = useCallback(async (options: { manual?: boolean } = {}) => {
    const id = (run.current += 1);
    setIsLoading(true);
    setError(undefined);
    try {
      const built = await buildSnapshot(configRef.current, httpTransport, { priceCache });
      if (id === run.current) {
        setSnapshot(built);
        if (options.manual === true) {
          toast("Снимок пересобран");
        }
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

  const markImported = useCallback((mark: ServerImport) => {
    saveServerImport(mark);
    setServerImport(mark);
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
        : (() => {
            const asset = byAsset(shown);
            return {
              stability: byStability(shown),
              sourceKind: bySourceKind(shown),
              source: bySource(shown),
              asset,
              address: byAddress(shown),
              assetIdentity: assetIdentityByKey(asset.rows),
            };
          })(),
    [shown],
  );

  // Самопроверка зазоров главной в режиме разработки; в сборке ничего не делает.
  useDashboardGapCheck([slices, error, stored.list.entries.length, route]);

  const now = useNow();

  const drawer = parseDrawer(route);
  const addresses = parseAddresses(route);

  return (
    <div className="app" data-busy={isLoading} aria-busy={isLoading}>
      <header className="top">
        <h1>Портфель</h1>
        <div className="actions">
          <a className="button" href={ADDRESSES_ROUTE}>
            Адреса
            <span className="count">{stored.list.entries.length}</span>
          </a>
          <button
            type="button"
            className="refresh"
            onClick={() => void refresh({ manual: true })}
            disabled={isLoading}
            data-tip={
              shown === undefined
                ? "k:Собрать Снимок по всем Адресам"
                : `Снимок собран ${formatSnapshotMoment(shown.at)}|k:Пересобрать Снимок по всем Адресам`
            }
          >
            {isLoading && <span className="spin" aria-hidden="true" />}
            Обновить
            {!isLoading && <span className="ago">{shown === undefined ? "Снимка ещё нет" : formatAgo(shown.at, now)}</span>}
          </button>
          <ThemeToggle theme={theme} onChange={setTheme} />
        </div>
      </header>

      {/* Колонка сама расставляет зазоры между блоками: см. .dashboard в styles.css. */}
      <div className="dashboard">
      {/* Прошлого Снимка пока нет — разница появится вместе с историей (этап 2). */}
      <TotalCard valueUsd={shown?.totalValueUsd} at={shown?.at} busy={isLoading} />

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
          <div className="grid2">
            <Stability
              slice={slices.stability}
              names={{
                stable: nameList(slices.asset.rows.filter((row) => row.stable).map((row) => row.symbol)),
                volatile: nameList(slices.asset.rows.filter((row) => !row.stable).map((row) => row.symbol)),
              }}
            />
            <BarWidget
              title="По виду Источника"
              hint="Под моими ключами против чужих площадок"
              rows={slices.sourceKind.rows.map((row) => {
                const sources = slices.source.rows.filter((source) => source.kind === row.kind);
                return {
                  key: row.kind,
                  title: row.title,
                  sub:
                    row.kind === "onchain"
                      ? plural(sources.length, "Сеть", "Сети", "Сетей")
                      : nameList(sources.map((source) => source.title)),
                  valueUsd: row.valueUsd,
                  share: row.share,
                };
              })}
            />
          </div>

          <TreemapWidget
            views={[
              { id: "asset", title: "По Активу", rows: assetRows(slices.asset.rows), othersHref: drawerRoute({ kind: "asset-others" }) },
              { id: "address", title: "По Адресу", rows: addressRows(slices.address.rows), othersHref: drawerRoute({ kind: "address-others" }) },
              { id: "source", title: "По Источнику", rows: sourceRows(slices.source.rows), othersHref: drawerRoute({ kind: "source-others" }) },
            ]}
          />

          <div className="grid2">
            <ShareWidget
              title="По Активу"
              hint="Обёртки и мостовые расписки — в одной строке с монетой"
              rows={assetRows(slices.asset.rows)}
              center={slices.asset.rows.length}
              caption="Активов"
              othersHref={drawerRoute({ kind: "asset-others" })}
            />
            <ShareWidget
              title="По Адресу"
              hint="Что лежит на каждом Кошельке и площадке"
              rows={addressRows(slices.address.rows)}
              center={slices.address.rows.length}
              caption="Адресов"
              othersHref={drawerRoute({ kind: "address-others" })}
              footer={<LabelNudge entries={stored.list.entries} />}
            />
          </div>

          <BarWidget
            title="По Источнику"
            hint="В какой Сети или на какой площадке лежит"
            rows={sourceRows(slices.source.rows)}
            fold={foldSources}
            othersHref={drawerRoute({ kind: "source-others" })}
          />

          {drawer !== undefined && <Drawer target={drawer} slices={slices} />}
        </>
      )}
      </div>

      {/* Модалка Адресов — поверх главной и вне колонки: зазоры колонки её не касаются.
          Снимка может ещё не быть — тогда строки Адресов без стоимости. */}
      {addresses !== undefined && (
        <AddressesModal
          list={stored.list}
          previous={previous}
          dropped={stored.dropped}
          canPersist={canPersist}
          serverImport={serverImport}
          focus={addresses.focus}
          rows={slices?.address.rows}
          onChange={changeWatchlist}
          onImported={markImported}
        />
      )}
    </div>
  );
}

/** Строки разреза по Активу в виде, общем для доната и тримапа. */
function assetRows(rows: ReturnType<typeof byAsset>["rows"]): ShareRow[] {
  return rows.map((row) => ({
    key: row.identity,
    title: row.symbol,
    sub: assetSub(row),
    valueUsd: row.valueUsd,
    share: row.share,
    href: drawerRoute({ kind: "asset", identity: row.identity }),
  }));
}

/**
 * Строки разреза по Адресу: ярлыком Кошелька, если он есть, иначе
 * сокращённым Адресом моноширинным — полный Адрес тогда в тултипе.
 */
function addressRows(rows: AddressRow[]): ShareRow[] {
  return rows.map((row) => {
    const name = addressTitle(row);
    return {
      key: row.key,
      title: name.text,
      mono: name.mono,
      sub: addressSub(row),
      ...(name.mono && row.address !== undefined ? { tip: row.address } : {}),
      valueUsd: row.valueUsd,
      share: row.share,
      href: drawerRoute({ kind: "address", key: row.key }),
    };
  });
}

function sourceRows(rows: ReturnType<typeof bySource>["rows"]): ShareRow[] {
  return rows.map((row) => ({
    key: row.sourceId,
    title: row.title,
    sub: sourceSub(row),
    valueUsd: row.valueUsd,
    share: row.share,
    href: drawerRoute({ kind: "source", sourceId: row.sourceId }),
  }));
}

/**
 * Подсказка под Адресами: ярлыки Кошельков есть, но без неё к ним ничто
 * не ведёт. Видна, пока есть Адреса без ярлыка.
 */
function LabelNudge({ entries }: { entries: Watchlist["entries"] }) {
  const nudge = labelNudge(entries);
  if (nudge === undefined) {
    return null;
  }
  return (
    <p className="nudge">
      {nudge.text} <a href={addressesRoute("first")}>{nudge.link}</a>, и строки станут читаться словами.
    </p>
  );
}

/** Разрез 1: сколько средств под рыночным риском. */
function Stability({ slice, names }: { slice: StabilitySlice; names: Record<StabilitySlice["rows"][number]["group"], string> }) {
  return (
    <section className="panel widget">
      <h2>Стабильные и волатильные</h2>
      <p className="hint">Какая доля средств под рыночным риском</p>

      <div className="bar">
        {slice.rows.map((row) => (
          <span
            key={row.group}
            className={row.group}
            style={{ width: percent(row.share) }}
            data-tip={`${row.title} — ${formatUsd(row.valueUsd)} · ${formatShare(row.share)}|k:${names[row.group]}`}
          />
        ))}
      </div>

      <div className="stats">
        {slice.rows.map((row) => (
          <div key={row.group} className="stat">
            <div className="stat-label">
              <i className={`dot ${row.group}`} />
              {row.title}
            </div>
            <div className="stat-value">{formatShare(row.share)}</div>
            <div className="stat-sub">{formatUsd(row.valueUsd)}</div>
          </div>
        ))}
      </div>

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

function percent(share: number): string {
  return `${share * 100}%`;
}
