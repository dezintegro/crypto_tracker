import { useState } from "react";
import type { ReactNode } from "react";
import { formatShare, formatUsd } from "../format";
import { foldTail } from "./fold";
import { seriesColor } from "./palette";
import { Donut } from "./Donut";
import { nameList } from "./rowModel";
import { OTHERS_KEY, Rows } from "./Rows";
import type { ShareRow } from "./Rows";

export type { ShareRow } from "./Rows";

/** Любой ранг за верхушкой красится серым. */
const SERIES_TAIL = Number.MAX_SAFE_INTEGER;

/**
 * Виджет «верхушка разреза»: донат с числом в центре и первые строки
 * поимённо, хвост — одной строкой «Остальные». Наведение на сектор
 * подсвечивает строку, наведение на строку — сектор: донат и список
 * читаются как одно.
 */
export function ShareWidget({
  title,
  hint,
  rows,
  center,
  caption,
  othersHref,
  footer,
  empty = "Холдингов нет.",
}: {
  title: string;
  hint?: string;
  rows: ShareRow[];
  center: ReactNode;
  caption?: ReactNode;
  othersHref: string;
  /** Под строками, внутри карточки: подсказка, которая к ним относится. */
  footer?: ReactNode;
  empty?: string;
}) {
  const [hotKey, setHotKey] = useState<string | undefined>(undefined);
  const folded = foldTail(rows);
  const hasOthers = folded.others.rows.length > 0;
  const othersSub = nameList(folded.others.rows.map((row) => row.title));

  const segments = folded.top.map((row, rank) => ({
    key: row.key,
    tip: `${row.title} — ${formatUsd(row.valueUsd)} · ${formatShare(row.share)}${row.sub ? `|k:${row.sub}` : ""}`,
    share: row.share,
    color: seriesColor(rank),
    href: row.href,
  }));
  if (hasOthers) {
    segments.push({
      key: OTHERS_KEY,
      tip: `Остальные — ${formatUsd(folded.others.valueUsd)} · ${formatShare(folded.others.share)}|k:${othersSub}`,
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
          <Donut segments={segments} center={center} caption={caption} hotKey={hotKey} onHot={setHotKey} />
          <Rows
            rows={folded.top}
            others={
              hasOthers
                ? {
                    count: folded.others.rows.length,
                    valueUsd: folded.others.valueUsd,
                    share: folded.others.share,
                    sub: othersSub,
                    href: othersHref,
                  }
                : undefined
            }
            hotKey={hotKey}
            onHot={setHotKey}
          />
        </>
      )}
      {footer}
    </section>
  );
}
