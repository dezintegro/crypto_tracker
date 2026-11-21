import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildSnapshot, createPriceCache } from "@crypto-tracker/domain/buildSnapshot";
import { byAddress, byAsset, bySource, bySourceKind, byStability } from "@crypto-tracker/domain/slices";
import type { AddressRow, StabilitySlice } from "@crypto-tracker/domain/slices";
import { PERP_DEX_IDS } from "@crypto-tracker/domain/types";
import type { Snapshot } from "@crypto-tracker/domain/types";
import { applyWatchlist, relabel } from "@crypto-tracker/domain/watchlist";
import type { Watchlist } from "@crypto-tracker/domain/watchlist";
import { config, isUsingExampleConfig, referenceOverrides } from "./config";
import { AddressesPage } from "./AddressesPage";
import {
  loadPreviousWatchlist,
  loadServerImport,
  loadWatchlist,
  saveServerImport,
  saveWatchlist,
} from "./watchlistStore";
import type { ServerImport } from "./watchlistImport";
import { httpTransport } from "./transport";
import { formatMoment, formatShare, formatUsd } from "./format";
import { TotalCard } from "./dashboard/TotalCard";
import { ShareWidget } from "./dashboard/ShareWidget";
import { TreemapWidget } from "./dashboard/TreemapWidget";
import { BarWidget } from "./dashboard/BarWidget";
import type { ShareRow } from "./dashboard/ShareWidget";
import { Drawer } from "./dashboard/Drawer";
import { ThemeToggle } from "./dashboard/ThemeToggle";
import { ADDRESSES_ROUTE, drawerRoute, parseDrawer } from "./dashboard/routes";
import { kindTitle, shortAddress, sourceTitles } from "./dashboard/details";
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
        : {
            stability: byStability(shown),
            sourceKind: bySourceKind(shown),
            source: bySource(shown),
            asset: byAsset(shown),
            address: byAddress(shown),
          },
    [shown],
  );

  // Самопроверка зазоров главной в режиме разработки; в сборке ничего не делает.
  useDashboardGapCheck([slices, error, stored.list.entries.length, route]);

  if (route === ADDRESSES_ROUTE) {
    return (
      <AddressesPage
        list={stored.list}
        previous={previous}
        dropped={stored.dropped}
        canPersist={canPersist}
        serverImport={serverImport}
        onChange={changeWatchlist}
        onImported={markImported}
        onBack={() => {
          window.location.hash = "#/";
        }}
      />
    );
  }

  const drawer = parseDrawer(route);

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
          <ThemeToggle theme={theme} onChange={setTheme} />
          <a className="button" href={ADDRESSES_ROUTE}>
            Адреса
            <span className="count">{stored.list.entries.length}</span>
          </a>
          <button type="button" onClick={() => void refresh()} disabled={isLoading}>
            {isLoading ? "Обновляю…" : "Обновить"}
          </button>
        </div>
      </header>

      {/* Колонка сама расставляет зазоры между блоками: см. .dashboard в styles.css. */}
      <div className="dashboard">
      {/* Прошлого Снимка пока нет — разница появится вместе с историей (этап 2). */}
      <TotalCard valueUsd={shown?.totalValueUsd} busy={isLoading} />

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
            <Stability slice={slices.stability} />
            <BarWidget
              title="По виду Источника"
              hint="Под моими ключами против чужих площадок"
              rows={slices.sourceKind.rows.map((row) => ({
                key: row.kind,
                title: row.title,
                valueUsd: row.valueUsd,
                share: row.share,
              }))}
            />
          </div>

          <TreemapWidget
            views={[
              { id: "asset", title: "По Активу", rows: assetRows(slices.asset.rows), othersHref: drawerRoute({ kind: "asset-others" }) },
              { id: "address", title: "По Адресу", rows: addressRows(slices.address.rows), othersHref: drawerRoute({ kind: "address-others" }) },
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
              hint="Что лежит на каждом Кошельке и бирже"
              rows={addressRows(slices.address.rows)}
              center={slices.address.rows.length}
              caption="Адресов"
              othersHref={drawerRoute({ kind: "address-others" })}
            />
          </div>

          <BarWidget
            title="По Источнику"
            hint="В какой Сети или на какой площадке лежит"
            rows={slices.source.rows.map((row) => ({
              key: row.sourceId,
              title: row.title,
              sub: kindTitle(row.kind),
              valueUsd: row.valueUsd,
              share: row.share,
              href: drawerRoute({ kind: "source", sourceId: row.sourceId }),
            }))}
          />

          {drawer !== undefined && <Drawer target={drawer} slices={slices} />}
        </>
      )}
      </div>
    </div>
  );
}

/** Строки разреза по Активу в виде, общем для доната и тримапа. */
function assetRows(rows: ReturnType<typeof byAsset>["rows"]): ShareRow[] {
  return rows.map((row) => ({
    key: row.identity,
    title: row.symbol,
    sub: assetSub(row.forms.length, row.stable, row.hasUnpriced, sourceTitles(row.places)),
    valueUsd: row.valueUsd,
    share: row.share,
    href: drawerRoute({ kind: "asset", identity: row.identity }),
  }));
}

/**
 * Строки разреза по Адресу. Подписаны Кошельком, если он есть, иначе
 * сокращённым Адресом; у биржи Адреса нет — она подписана собой и помечена.
 */
function addressRows(rows: AddressRow[]): ShareRow[] {
  return rows.map((row) => ({
    key: row.key,
    title: row.wallet ?? (row.address === undefined ? row.title : shortAddress(row.address)),
    sub: [
      row.wallet !== undefined && row.address !== undefined ? shortAddress(row.address) : undefined,
      row.sourceKind !== undefined ? kindTitle(row.sourceKind) : undefined,
      row.hasUnpriced ? "часть без цены" : undefined,
    ]
      .filter((part) => part !== undefined)
      .join(" · ") || undefined,
    valueUsd: row.valueUsd,
    share: row.share,
    href: drawerRoute({ kind: "address", key: row.key }),
  }));
}

/**
 * Подпись строки Актива: сколько форм, стабилен ли, есть ли часть без цены.
 * Один и тот же symbol может стоять у разных строк — доллар обеспечения
 * перп-счёта и USD ручного ввода, — и без подписи Источниками они неразличимы;
 * подпись Источниками ставится всегда, когда форм одна: это дешевле, чем
 * искать одноимённые строки.
 */
function assetSub(forms: number, stable: boolean, hasUnpriced: boolean, sources: string): string {
  const parts: string[] = [];
  parts.push(forms > 1 ? `${forms} формы` : sources);
  if (stable) {
    parts.push("стабильный");
  }
  if (hasUnpriced) {
    parts.push("часть без цены");
  }
  return parts.join(" · ");
}

/** Разрез 1: сколько средств под рыночным риском. */
function Stability({ slice }: { slice: StabilitySlice }) {
  return (
    <section className="panel widget">
      <h2>Стабильные и волатильные</h2>
      <p className="hint">Какая доля средств под рыночным риском</p>

      <div className="bar">
        {slice.rows.map((row) => (
          <span key={row.group} className={row.group} style={{ width: percent(row.share) }} />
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
