import { createContext, Fragment, useContext, useEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import type { AddressRow, AssetPlace, AssetRow, Slice, SourceRow } from "@crypto-tracker/domain/slices";
import { formatShare, formatUsd } from "../format";
import { CopyAddress } from "../ui/CopyAddress";
import { useDialog } from "../ui/useDialog";
import { foldSources, foldTail } from "./fold";
import type { Folded } from "./fold";
import { seriesColor } from "./palette";
import { addressesRoute, drawerRoute, HOME_ROUTE } from "./routes";
import type { DrawerTarget } from "./routes";
import {
  addressSub,
  addressTitle,
  assetSub,
  isDust,
  kindTitle,
  nameList,
  plural,
  singleAddress,
  sourceSub,
  sourceTitles,
  splitDust,
} from "./rowModel";
import { Dust, FormSection, PanelList, PanelRow, placesAmount, placesValue } from "./PanelRows";

export type DrawerSlices = {
  source: Slice<SourceRow>;
  asset: Slice<AssetRow>;
  address: Slice<AddressRow>;
  /** Ключ Актива в Источнике → строка разреза по Активу: символ ведёт в её панель. */
  assetIdentity: Map<string, string>;
};

/** Полоса форм возвращается, только если вторая форма весит хотя бы процент строки. */
const FORMS_BAR_MIN_SHARE = 0.01;

/** Крестик живёт в шапке каждой панели, а фокус на него ставит сама панель. */
const CloseRef = createContext<RefObject<HTMLAnchorElement | null> | undefined>(undefined);

/**
 * Боковая панель детализации. Одна на все разрезы: что бы ни открыли —
 * Актив, Источник, Адрес или хвост «Остальные», — дашборд остаётся на месте,
 * а панель отвечает, из чего строка набралась. Закрывается крестиком,
 * клавишей Escape и кликом мимо; всё это — переход на главную.
 */
export function Drawer({ target, slices }: { target: DrawerTarget; slices: DrawerSlices }) {
  const close = useRef<HTMLAnchorElement>(null);
  const panel = useRef<HTMLElement>(null);
  useDialog(close);

  // Переход между панелями внутри открытой — символ, крошка, строка хвоста —
  // открывает новую панель сверху; нажатая ссылка исчезла, и фокус уходит
  // на крестик, а не в никуда.
  const key = JSON.stringify(target);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (panel.current !== null) {
      panel.current.scrollTop = 0;
    }
    close.current?.focus();
  }, [key]);

  return (
    <div className="drawer-root">
      <a className="scrim" href={HOME_ROUTE} aria-label="Закрыть панель" tabIndex={-1} />
      <aside ref={panel} className="drawer" role="dialog" aria-modal="true" aria-label="Панель детализации">
        <CloseRef.Provider value={close}>
          <Body target={target} slices={slices} />
        </CloseRef.Provider>
      </aside>
    </div>
  );
}

function Body({ target, slices }: { target: DrawerTarget; slices: DrawerSlices }) {
  switch (target.kind) {
    case "asset": {
      const rows = slices.asset.rows;
      const row = rows.find((candidate) => candidate.identity === target.identity);
      if (row === undefined) {
        return <Missing crumb="По Активу" what="Такого Актива в Снимке нет." />;
      }
      return <AssetBody row={row} inTail={inTail(rows, row, foldTail)} />;
    }
    case "asset-others": {
      const folded = foldTail(slices.asset.rows);
      return (
        <OthersBody
          crumb="По Активу"
          folded={folded}
          noun={["Актив", "Актива", "Активов"]}
          rows={folded.others.rows.map((row) => (
            <PanelRow
              key={row.identity}
              name={<a href={drawerRoute({ kind: "asset", identity: row.identity })}>{row.symbol}</a>}
              sub={assetSub(row)}
              valueUsd={row.valueUsd}
              share={row.share}
            />
          ))}
        />
      );
    }
    case "source": {
      const rows = slices.source.rows;
      const row = rows.find((candidate) => candidate.sourceId === target.sourceId);
      if (row === undefined) {
        return <Missing crumb="По Источнику" what="Такого Источника в Снимке нет." />;
      }
      return <SourceBody row={row} inTail={inTail(rows, row, foldSources)} slices={slices} />;
    }
    case "source-others": {
      const folded = foldSources(slices.source.rows);
      return (
        <OthersBody
          crumb="По Источнику"
          folded={folded}
          noun={["Источник", "Источника", "Источников"]}
          rows={folded.others.rows.map((row) => (
            <PanelRow
              key={row.sourceId}
              name={<a href={drawerRoute({ kind: "source", sourceId: row.sourceId })}>{row.title}</a>}
              sub={sourceSub(row)}
              valueUsd={row.valueUsd}
              share={row.share}
            />
          ))}
        />
      );
    }
    case "address": {
      const rows = slices.address.rows;
      const row = rows.find((candidate) => candidate.key === target.key);
      if (row === undefined) {
        return <Missing crumb="По Адресу" what="Такого Адреса в Снимке нет." />;
      }
      return <AddressBody row={row} inTail={inTail(rows, row, foldTail)} />;
    }
    case "address-others": {
      const folded = foldTail(slices.address.rows);
      return (
        <OthersBody
          crumb="По Адресу"
          folded={folded}
          noun={["Адрес", "Адреса", "Адресов"]}
          rows={folded.others.rows.map((row) => {
            const title = addressTitle(row);
            return (
              <PanelRow
                key={row.key}
                name={
                  <a className={title.mono ? "mono" : undefined} href={drawerRoute({ kind: "address", key: row.key })}>
                    {title.text}
                  </a>
                }
                sub={addressSub(row)}
                valueUsd={row.valueUsd}
                share={row.share}
              />
            );
          })}
        />
      );
    }
  }
}

function inTail<Row extends { valueUsd: number; share: number }>(
  rows: Row[],
  row: Row,
  fold: (rows: Row[]) => Folded<Row>,
): boolean {
  return fold(rows).others.rows.includes(row);
}

// ─────────── Общие части панели ───────────

/**
 * Шапка прилипает при прокрутке: крошка разреза, текущее имя, крестик.
 * Крошка не выглядит ссылкой, если никуда не ведёт.
 */
function Head({ crumb, othersHref, current }: { crumb: string; othersHref?: string; current: ReactNode }) {
  const close = useContext(CloseRef);
  return (
    <div className="head">
      <span>{crumb}</span>
      {othersHref !== undefined && (
        <>
          <span className="sep">/</span>
          <a href={othersHref}>Остальные</a>
        </>
      )}
      <span className="sep">/</span>
      <span className="now">{current}</span>
      <a ref={close} className="close" href={HOME_ROUTE} aria-label="Закрыть">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M3 3l8 8M11 3l-8 8" />
        </svg>
      </a>
    </div>
  );
}

/** Имя крупно с тегом рядом, сумма, под ней одна короткая строка. */
function Hero({
  title,
  tags = [],
  valueUsd,
  meta,
}: {
  title?: ReactNode;
  tags?: ReactNode[];
  valueUsd: number;
  meta: ReactNode[];
}) {
  return (
    <div className="hero">
      {title !== undefined && (
        <div className="title">
          {title}
          {tags}
        </div>
      )}
      <p className="sum">{formatUsd(valueUsd)}</p>
      <div className="meta">
        {meta.map((part, index) => (
          <Fragment key={index}>
            {index > 0 && <span className="dotsep">·</span>}
            {part}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function Tag({ children, tip }: { children: ReactNode; tip?: string }) {
  return (
    <span className="tag" data-tip={tip}>
      {children}
    </span>
  );
}

const STABLE_TIP = "Курс держится у доллара|k:Считается в стабильной части Портфеля";
const KIND_TIPS: Partial<Record<SourceRow["kind"], string>> = {
  "perp-dex": "Читается по Адресу без ключей",
};

function Missing({ crumb, what }: { crumb: string; what: string }) {
  return (
    <>
      <Head crumb={crumb} current="—" />
      <div className="drawer-body">
        <p className="empty">{what}</p>
      </div>
    </>
  );
}

/** Подпись Места Адресом: ярлык Кошелька словом, иначе сам Адрес с копированием. */
function PlaceAddress({ place }: { place: AssetPlace }) {
  if (place.address === undefined) {
    return place.wallet === undefined ? null : <>{place.wallet}</>;
  }
  return place.wallet === undefined ? (
    <CopyAddress address={place.address} />
  ) : (
    <>
      <span className="wallet">{place.wallet}</span> · <CopyAddress address={place.address} />
    </>
  );
}

function placeKey(place: AssetPlace): string {
  // Ключ несёт и Адрес: один Актив одной Сети лежит на нескольких Адресах.
  return `${place.sourceId}:${place.assetKey}:${place.address ?? ""}:${place.account ?? ""}`;
}

// ─────────── Актив ───────────

/** Строка Места в панели Актива: Сеть или площадка, под ней Адрес. */
function AssetPlaceRow({ place }: { place: AssetPlace }) {
  return (
    <PanelRow
      name={place.account === undefined ? place.sourceTitle : `${place.sourceTitle} · ${place.account}`}
      sub={<PlaceAddress place={place} />}
      valueUsd={place.valueUsd}
      amount={placesAmount([place], place.symbol)}
    />
  );
}

function AssetBody({ row, inTail }: { row: AssetRow; inTail: boolean }) {
  const isKept = (place: AssetPlace): boolean => !isDust(place.valueUsd, row.valueUsd);
  const dust = splitDust(row.places, (place) => place.valueUsd, row.valueUsd);
  const second = row.forms[1];
  // Секции форм нужны, только когда вторая форма — не пыль: иначе секция
  // из одной строки на копейку разделяла бы то, что и так одно.
  const sectioned = second !== undefined && !isDust(second.valueUsd, row.valueUsd);
  const showBar = second !== undefined && row.valueUsd > 0 && second.valueUsd / row.valueUsd >= FORMS_BAR_MIN_SHARE;
  const shownForms = row.forms.filter((form) => form.places.some(isKept));
  const hiddenForms = row.forms.length - shownForms.length;

  const tags = [
    row.stable && (
      <Tag key="stable" tip={STABLE_TIP}>
        стабильный
      </Tag>
    ),
    row.hasUnpriced && <Tag key="unpriced">часть без цены</Tag>,
  ];

  return (
    <>
      <Head
        crumb="По Активу"
        othersHref={inTail ? drawerRoute({ kind: "asset-others" }) : undefined}
        current={row.symbol}
      />
      <div className="drawer-body">
        <Hero
          title={row.symbol}
          tags={tags}
          valueUsd={row.valueUsd}
          meta={[`${formatShare(row.share)} Портфеля`, placesAmount(row.places, row.symbol)]}
        />

        {showBar && (
          <div className="bar">
            {row.forms.map((form, rank) => (
              <span
                key={form.identity}
                style={{ width: `${(form.valueUsd / row.valueUsd) * 100}%`, background: seriesColor(rank) }}
                data-tip={`${form.symbol} · ${sourceTitles(form.places)}`}
              />
            ))}
          </div>
        )}

        {sectioned ? (
          <div>
            {row.forms.map((form, rank) => {
              const places = form.places.filter(isKept);
              if (places.length === 0) {
                return null;
              }
              return (
                <Fragment key={form.identity}>
                  <FormSection
                    color={seriesColor(rank)}
                    symbol={form.symbol}
                    where={sourceTitles(places)}
                    valueUsd={placesValue(places)}
                    amount={placesAmount(places, form.symbol)}
                  />
                  <PanelList indented>
                    {places.map((place) => (
                      <AssetPlaceRow key={placeKey(place)} place={place} />
                    ))}
                  </PanelList>
                </Fragment>
              );
            })}
          </div>
        ) : (
          <PanelList>
            {dust.kept.map((place) => (
              <AssetPlaceRow key={placeKey(place)} place={place} />
            ))}
          </PanelList>
        )}

        {dust.dust.length > 0 && (
          <Dust
            summary={`Ещё ${plural(dust.dust.length, "Место", "Места", "Мест")}${
              hiddenForms > 0 ? ` в ${plural(hiddenForms, "форме", "формах", "формах")}` : ""
            }`}
            valueUsd={dust.dustValueUsd}
          >
            {row.forms.length > 1
              ? row.forms.map((form) => {
                  const places = form.places.filter((place) => !isKept(place));
                  if (places.length === 0) {
                    return null;
                  }
                  return (
                    <Fragment key={form.identity}>
                      <FormSection
                        color={seriesColor(row.forms.indexOf(form))}
                        symbol={form.symbol}
                        where={sourceTitles(places)}
                        valueUsd={placesValue(places)}
                        amount={placesAmount(places, form.symbol)}
                      />
                      <PanelList indented>
                        {places.map((place) => (
                          <AssetPlaceRow key={placeKey(place)} place={place} />
                        ))}
                      </PanelList>
                    </Fragment>
                  );
                })
              : (
                  <PanelList>
                    {dust.dust.map((place) => (
                      <AssetPlaceRow key={placeKey(place)} place={place} />
                    ))}
                  </PanelList>
                )}
          </Dust>
        )}
      </div>
    </>
  );
}

// ─────────── Источник ───────────

function SourceBody({ row, inTail, slices }: { row: SourceRow; inTail: boolean; slices: DrawerSlices }) {
  const account = singleAddress(row.places);
  const split = splitDust(row.places, (place) => place.valueUsd, row.valueUsd);

  const placeRow = (place: AssetPlace) => {
    const identity = slices.assetIdentity.get(place.assetKey);
    const stable = slices.asset.rows.find((candidate) => candidate.identity === identity)?.stable === true;
    const sub: ReactNode[] = [];
    if (place.valueUsd !== undefined && row.valueUsd > 0) {
      sub.push(`${formatShare(place.valueUsd / row.valueUsd)} Источника`);
    }
    // Адрес в строке — только если он не один на весь Источник: один
    // поднят в строку под суммой и не повторяется.
    if (account === undefined && (place.address !== undefined || place.wallet !== undefined)) {
      sub.push(<PlaceAddress place={place} />);
    }
    if (place.account !== undefined) {
      sub.push(place.account);
    }
    if (stable) {
      sub.push("стабильный");
    }
    return (
      <PanelRow
        key={placeKey(place)}
        name={identity === undefined ? place.symbol : <a href={drawerRoute({ kind: "asset", identity })}>{place.symbol}</a>}
        sub={sub.map((part, index) => (
          <Fragment key={index}>
            {index > 0 && " · "}
            {part}
          </Fragment>
        ))}
        valueUsd={place.valueUsd}
        amount={placesAmount([place], place.symbol)}
      />
    );
  };

  return (
    <>
      <Head
        crumb="По Источнику"
        othersHref={inTail ? drawerRoute({ kind: "source-others" }) : undefined}
        current={row.title}
      />
      <div className="drawer-body">
        <Hero
          title={row.title}
          tags={[
            <Tag key="kind" tip={KIND_TIPS[row.kind]}>
              {kindTitle(row.kind)}
            </Tag>,
          ]}
          valueUsd={row.valueUsd}
          meta={[
            `${formatShare(row.share)} Портфеля`,
            ...(account === undefined
              ? []
              : [
                  <>
                    счёт <CopyAddress address={account} />
                  </>,
                ]),
          ]}
        />
        <PanelList>{split.kept.map(placeRow)}</PanelList>
        {split.dust.length > 0 && (
          <Dust summary={`Ещё ${plural(split.dust.length, "Место", "Места", "Мест")}`} valueUsd={split.dustValueUsd}>
            <PanelList>{split.dust.map(placeRow)}</PanelList>
          </Dust>
        )}
      </div>
    </>
  );
}

// ─────────── Адрес ───────────

function AddressBody({ row, inTail }: { row: AddressRow; inTail: boolean }) {
  const kinds = new Set(row.sources.map((source) => source.kind));
  const kind = row.sourceKind ?? (kinds.size === 1 ? [...kinds][0] : undefined);
  const name = addressTitle(row);

  const title =
    row.wallet === undefined && row.address !== undefined ? (
      <span className="title-address">
        <CopyAddress address={row.address} />
      </span>
    ) : (
      name.text
    );

  const meta: ReactNode[] = [`${formatShare(row.share)} Портфеля`];
  if (row.address !== undefined) {
    meta.push(
      row.wallet === undefined ? (
        <a href={addressesRoute(row.address)} data-tip="Откроет Адреса с курсором в поле ярлыка">
          Дать ярлык Кошельку
        </a>
      ) : (
        <CopyAddress address={row.address} />
      ),
    );
  }

  // Места каждого Актива делятся на видимые и пыль по стоимости всего Адреса:
  // строка Актива показывает только видимые, копейки уходят в одну строку.
  const assets = row.assets.map((asset) => ({
    asset,
    ...splitDust(asset.places, (place) => place.valueUsd, row.valueUsd),
  }));
  const dust = assets.flatMap((one) => one.dust);
  const dustValue = assets.reduce((sum, one) => sum + one.dustValueUsd, 0);

  return (
    <>
      <Head
        crumb="По Адресу"
        othersHref={inTail ? drawerRoute({ kind: "address-others" }) : undefined}
        current={<span className={name.mono ? "mono" : undefined}>{name.text}</span>}
      />
      <div className="drawer-body">
        <Hero
          title={title}
          tags={[
            kind !== undefined && (
              <Tag key="kind" tip={KIND_TIPS[kind]}>
                {kindTitle(kind)}
              </Tag>
            ),
            row.hasUnpriced && <Tag key="unpriced">часть без цены</Tag>,
          ]}
          valueUsd={row.valueUsd}
          meta={meta}
        />

        {/* Где Адрес набрался: одна строка разреза собрана из нескольких Сетей. */}
        <div className="chips" aria-label="В каких Сетях">
          {row.sources.map((source, rank) => (
            <span key={source.sourceId}>
              <i
                style={{
                  background: isDust(source.valueUsd, row.valueUsd) ? "var(--series-other)" : seriesColor(rank),
                }}
              />
              {source.title} <b>{formatUsd(source.valueUsd)}</b>
            </span>
          ))}
        </div>

        <PanelList>
          {assets
            .filter((one) => one.kept.length > 0)
            .map(({ asset, kept }) => (
              <PanelRow
                key={asset.identity}
                name={<a href={drawerRoute({ kind: "asset", identity: asset.identity })}>{asset.symbol}</a>}
                sub={[nameList(kept.map((place) => place.sourceTitle)), asset.stable ? "стабильный" : ""]
                  .filter((part) => part !== "")
                  .join(" · ")}
                valueUsd={placesValue(kept)}
                amount={placesAmount(kept, asset.symbol)}
              />
            ))}
        </PanelList>

        {dust.length > 0 && (
          <Dust
            summary={`Ещё ${plural(dust.length, "Место", "Места", "Мест")} на ${nameList(dust.map((place) => place.sourceTitle))}`}
            valueUsd={dustValue}
          >
            <PanelList>
              {dust.map((place) => (
                <PanelRow
                  key={placeKey(place)}
                  name={place.symbol}
                  sub={place.account === undefined ? place.sourceTitle : `${place.sourceTitle} · ${place.account}`}
                  valueUsd={place.valueUsd}
                  amount={placesAmount([place], place.symbol)}
                />
              ))}
            </PanelList>
          </Dust>
        )}
      </div>
    </>
  );
}

// ─────────── Хвост разреза ───────────

function OthersBody<Row extends { valueUsd: number; share: number }>({
  crumb,
  folded,
  noun,
  rows,
}: {
  crumb: string;
  folded: Folded<Row>;
  noun: [string, string, string];
  rows: ReactNode[];
}) {
  const count = folded.others.rows.length;
  return (
    <>
      <Head
        crumb={crumb}
        current={
          <>
            Остальные <span className="count">{count}</span>
          </>
        }
      />
      <div className="drawer-body">
        <Hero
          valueUsd={folded.others.valueUsd}
          meta={[`${formatShare(folded.others.share)} Портфеля`, `${plural(count, ...noun)} за верхушкой разреза`]}
        />
        <PanelList>{rows}</PanelList>
      </div>
    </>
  );
}
