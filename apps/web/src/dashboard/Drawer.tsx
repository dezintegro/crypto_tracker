import { useEffect } from "react";
import type { ReactNode } from "react";
import type { AddressRow, AssetRow, Slice, SourceRow } from "@crypto-tracker/domain/slices";
import { formatShare, formatUsd } from "../format";
import { foldTail } from "./fold";
import { seriesColor } from "./palette";
import { drawerRoute, HOME_ROUTE } from "./routes";
import type { DrawerTarget } from "./routes";
import { AddressLabel, AssetForms, kindTitle, Places, placesAmount, shortAddress, sourceTitles } from "./details";

export type DrawerSlices = {
  source: Slice<SourceRow>;
  asset: Slice<AssetRow>;
  address: Slice<AddressRow>;
};

/**
 * Боковая панель детализации. Одна на все разрезы: что бы ни открыли —
 * Актив, Источник, Адрес или хвост «Остальные», — дашборд остаётся на месте,
 * а панель отвечает, из чего строка набралась. Закрывается крестиком,
 * клавишей Escape и кликом мимо; всё это — переход на главную.
 */
export function Drawer({ target, slices }: { target: DrawerTarget; slices: DrawerSlices }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        window.location.hash = HOME_ROUTE;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="drawer-root">
      <a className="scrim" href={HOME_ROUTE} aria-label="Закрыть панель" />
      <aside className="drawer" role="dialog" aria-modal="true">
        <Body target={target} slices={slices} />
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
        return <Missing crumbs={["По Активу"]} what="Такого Актива в Снимке нет." />;
      }
      return <AssetBody row={row} inTail={rows.indexOf(row) >= foldTail(rows).top.length} />;
    }
    case "asset-others": {
      const folded = foldTail(slices.asset.rows);
      return (
        <OthersBody
          crumbs={["По Активу"]}
          valueUsd={folded.others.valueUsd}
          share={folded.others.share}
          count={folded.others.rows.length}
          noun="Активов"
          items={folded.others.rows.map((row) => ({
            key: row.identity,
            title: row.symbol,
            sub: row.forms.length > 1 ? `${row.forms.length} формы` : sourceTitles(row.places),
            valueUsd: row.valueUsd,
            share: row.share,
            href: drawerRoute({ kind: "asset", identity: row.identity }),
          }))}
        />
      );
    }
    case "source": {
      const rows = slices.source.rows;
      const row = rows.find((candidate) => candidate.sourceId === target.sourceId);
      if (row === undefined) {
        return <Missing crumbs={["По Источнику"]} what="Такого Источника в Снимке нет." />;
      }
      return <SourceBody row={row} inTail={rows.indexOf(row) >= foldTail(rows).top.length} />;
    }
    case "source-others": {
      const folded = foldTail(slices.source.rows);
      return (
        <OthersBody
          crumbs={["По Источнику"]}
          valueUsd={folded.others.valueUsd}
          share={folded.others.share}
          count={folded.others.rows.length}
          noun="Источников"
          items={folded.others.rows.map((row) => ({
            key: row.sourceId,
            title: row.title,
            sub: kindTitle(row.kind),
            valueUsd: row.valueUsd,
            share: row.share,
            href: drawerRoute({ kind: "source", sourceId: row.sourceId }),
          }))}
        />
      );
    }
    case "address": {
      const rows = slices.address.rows;
      const row = rows.find((candidate) => candidate.key === target.key);
      if (row === undefined) {
        return <Missing crumbs={["По Адресу"]} what="Такого Адреса в Снимке нет." />;
      }
      return <AddressBody row={row} inTail={rows.indexOf(row) >= foldTail(rows).top.length} />;
    }
    case "address-others": {
      const folded = foldTail(slices.address.rows);
      return (
        <OthersBody
          crumbs={["По Адресу"]}
          valueUsd={folded.others.valueUsd}
          share={folded.others.share}
          count={folded.others.rows.length}
          noun="Адресов"
          items={folded.others.rows.map((row) => ({
            key: row.key,
            title: row.wallet ?? (row.address === undefined ? row.title : shortAddress(row.address)),
            sub: row.sourceKind !== undefined ? kindTitle(row.sourceKind) : row.wallet !== undefined && row.address !== undefined ? shortAddress(row.address) : undefined,
            valueUsd: row.valueUsd,
            share: row.share,
            href: drawerRoute({ kind: "address", key: row.key }),
          }))}
        />
      );
    }
  }
}

// ─────────── Общие части панели ───────────

function Head({ crumbs, current }: { crumbs: ReactNode[]; current: ReactNode }) {
  return (
    <div className="crumbs">
      {crumbs.map((crumb, index) => (
        <span key={index} className="crumb">
          {crumb}
          <span className="sep">/</span>
        </span>
      ))}
      <b>{current}</b>
      <a className="close" href={HOME_ROUTE} aria-label="Закрыть">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M3 3l8 8M11 3l-8 8" />
        </svg>
      </a>
    </div>
  );
}

function Hero({ valueUsd, line }: { valueUsd: number; line: ReactNode }) {
  return (
    <div className="drawer-hero">
      <p className="total">{formatUsd(valueUsd)}</p>
      <p className="hint">{line}</p>
    </div>
  );
}

function Missing({ crumbs, what }: { crumbs: ReactNode[]; what: string }) {
  return (
    <>
      <Head crumbs={crumbs} current="—" />
      <p className="empty">{what}</p>
    </>
  );
}

/** Крошка «Остальные» появляется, только если строка спрятана в хвосте. */
function tailCrumb(inTail: boolean, href: string): ReactNode[] {
  return inTail ? [<a href={href}>Остальные</a>] : [];
}

// ─────────── Актив ───────────

function AssetBody({ row, inTail }: { row: AssetRow; inTail: boolean }) {
  const sources = new Set(row.places.map((place) => place.sourceId)).size;
  return (
    <>
      <Head crumbs={["По Активу", ...tailCrumb(inTail, drawerRoute({ kind: "asset-others" }))]} current={row.symbol} />
      <Hero
        valueUsd={row.valueUsd}
        line={
          <>
            {placesAmount(row.places, row.symbol)} · {formatShare(row.share)} Портфеля · {plural(row.forms.length, "форма", "формы", "форм")} ·{" "}
            {plural(sources, "Источник", "Источника", "Источников")}
            {row.stable && <span className="tag">стабильный</span>}
            {row.hasUnpriced && <span className="tag">часть без цены</span>}
          </>
        }
      />

      {/* Формы одной строкой сравниваются по доле: просадка мостовой
          эмиссии видна и здесь, и в подытогах ниже. */}
      {row.forms.length > 1 && (
        <>
          <div className="bar">
            {row.forms.map((form, rank) => (
              <span key={form.identity} style={{ width: `${(form.valueUsd / row.valueUsd) * 100}%`, background: seriesColor(rank) }} />
            ))}
          </div>
          <div className="legend">
            {row.forms.map((form, rank) => (
              // Формы одного symbol (USDT на Ethereum и мостовой USDT на Base)
              // различимы только Источниками — подпись ими обязательна.
              <span key={form.identity}>
                <i style={{ background: seriesColor(rank) }} />
                {form.symbol} <b>{formatUsd(form.valueUsd)}</b>
                <span className="where">{sourceTitles(form.places)}</span>
              </span>
            ))}
          </div>
        </>
      )}

      <AssetForms row={row} />
    </>
  );
}

// ─────────── Источник ───────────

function SourceBody({ row, inTail }: { row: SourceRow; inTail: boolean }) {
  const assets = new Set(row.places.map((place) => place.assetKey)).size;
  return (
    <>
      <Head crumbs={["По Источнику", ...tailCrumb(inTail, drawerRoute({ kind: "source-others" }))]} current={row.title} />
      <Hero
        valueUsd={row.valueUsd}
        line={
          <>
            {formatShare(row.share)} Портфеля · {plural(assets, "Актив", "Актива", "Активов")}
            <span className="tag">{kindTitle(row.kind)}</span>
          </>
        }
      />
      <Places places={row.places} />
    </>
  );
}

// ─────────── Адрес ───────────

function AddressBody({ row, inTail }: { row: AddressRow; inTail: boolean }) {
  const current =
    row.wallet !== undefined ? (
      <>
        {row.wallet}
        <AddressLabel address={row.address} />
      </>
    ) : row.address === undefined ? (
      row.title
    ) : (
      <span title={row.address}>{shortAddress(row.address)}</span>
    );

  return (
    <>
      <Head crumbs={["По Адресу", ...tailCrumb(inTail, drawerRoute({ kind: "address-others" }))]} current={current} />
      <Hero
        valueUsd={row.valueUsd}
        line={
          <>
            {formatShare(row.share)} Портфеля · {plural(row.sources.length, "Источник", "Источника", "Источников")}
            {/* У биржи Адреса нет: строка подписана ею самой, и это сказано прямо. */}
            {row.sourceKind !== undefined && <span className="tag">{kindTitle(row.sourceKind)}</span>}
            {row.hasUnpriced && <span className="tag">часть без цены</span>}
          </>
        }
      />

      {/* Где Адрес набрался: одна строка разреза собрана из шести Сетей. */}
      <p className="in-sources">
        {row.sources.map((source) => `${source.title} — ${formatUsd(source.valueUsd)}`).join(" · ")}
      </p>

      <table className="places">
        <tbody>
          {row.assets.map((asset) => (
            <tr key={asset.identity}>
              <td>
                <a className="symbol" href={drawerRoute({ kind: "asset", identity: asset.identity })}>
                  {asset.symbol}
                </a>
                <span className="where">{sourceTitles(asset.places)}</span>
                {asset.hasUnpriced && <span className="tag">часть без цены</span>}
              </td>
              <td className="amount">{placesAmount(asset.places, asset.symbol)}</td>
              <td className="value">{formatUsd(asset.valueUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

// ─────────── Хвост разреза ───────────

type OthersItem = { key: string; title: string; sub?: string; valueUsd: number; share: number; href: string };

function OthersBody({
  crumbs,
  valueUsd,
  share,
  count,
  noun,
  items,
}: {
  crumbs: ReactNode[];
  valueUsd: number;
  share: number;
  count: number;
  noun: string;
  items: OthersItem[];
}) {
  return (
    <>
      <Head crumbs={crumbs} current={<>Остальные <span className="count">{count}</span></>} />
      <Hero valueUsd={valueUsd} line={`${formatShare(share)} Портфеля · ${count} ${noun} за верхушкой разреза`} />
      <ul className="rows">
        {items.map((item) => (
          <li key={item.key} className="no-dot">
            <a className="row-link" href={item.href}>
              <span className="symbol">{item.title}</span>
              {item.sub !== undefined && <span className="where">{item.sub}</span>}
            </a>
            <span className="value">{formatUsd(item.valueUsd)}</span>
            <span className="share">{formatShare(item.share)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Русское согласование числительного: 1 форма, 2 формы, 5 форм. */
function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word =
    mod10 === 1 && mod100 !== 11 ? one : mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20) ? few : many;
  return `${count} ${word}`;
}
