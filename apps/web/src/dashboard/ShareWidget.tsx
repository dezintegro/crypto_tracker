import type { ReactNode } from "react";
import { formatShare, formatUsd } from "../format";
import { foldTail } from "./fold";
import { seriesColor } from "./palette";
import { Donut } from "./Donut";
import { RowTitle } from "./BarWidget";

/** Строка любого разреза, пригодная для виджета долей. */
export type ShareRow = {
  key: string;
  title: string;
  /** Подпись рядом с названием: формы, стабильность, Источники. */
  sub?: ReactNode;
  valueUsd: number;
  share: number;
  /** Куда ведёт строка. Строке без раскрытия ссылка не нужна. */
  href?: string;
};

/**
 * Виджет «верхушка разреза»: донат с числом в центре и первые строки
 * поимённо, хвост — одной строкой «Остальные». Не знает, что за разрез
 * перед ним: Источники и Активы показываются им одинаково.
 */
export function ShareWidget({
  title,
  hint,
  rows,
  center,
  caption,
  othersHref,
  empty = "Холдингов нет.",
}: {
  title: string;
  hint?: string;
  rows: ShareRow[];
  center: ReactNode;
  caption?: ReactNode;
  othersHref: string;
  empty?: string;
}) {
  const folded = foldTail(rows);
  const hasOthers = folded.others.rows.length > 0;

  const segments = folded.top.map((row, rank) => ({
    key: row.key,
    title: `${row.title} — ${formatUsd(row.valueUsd)} · ${formatShare(row.share)}`,
    share: row.share,
    color: seriesColor(rank),
    href: row.href,
  }));
  if (hasOthers) {
    segments.push({
      key: "others",
      title: `Остальные — ${formatUsd(folded.others.valueUsd)} · ${formatShare(folded.others.share)}`,
      share: folded.others.share,
      color: seriesColor(SERIES_TAIL),
      href: othersHref,
    });
  }

  return (
    <section className="panel widget">
      <h2>{title}</h2>
      {hint !== undefined && <p className="hint">{hint}</p>}

      {rows.length === 0 ? (
        <p className="empty">{empty}</p>
      ) : (
        <>
          <Donut segments={segments} center={center} caption={caption} />
          <ul className="rows">
            {folded.top.map((row, rank) => (
              <li key={row.key}>
                <i className="dot" style={{ background: seriesColor(rank) }} />
                <RowTitle row={row} />
                <span className="value">{formatUsd(row.valueUsd)}</span>
                <span className="share">{formatShare(row.share)}</span>
              </li>
            ))}
            {hasOthers && (
              <li>
                <i className="dot" style={{ background: seriesColor(SERIES_TAIL) }} />
                <a className="row-link others" href={othersHref}>
                  Остальные <span className="count">{folded.others.rows.length}</span>
                </a>
                <span className="value">{formatUsd(folded.others.valueUsd)}</span>
                <span className="share">{formatShare(folded.others.share)}</span>
              </li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}

/** Любой ранг за верхушкой красится серым. */
const SERIES_TAIL = Number.MAX_SAFE_INTEGER;
