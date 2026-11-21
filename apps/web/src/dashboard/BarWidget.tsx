import { formatShare, formatUsd } from "../format";
import type { Folded } from "./fold";
import { seriesColor } from "./palette";
import { nameList } from "./rowModel";
import { OTHERS_KEY, Rows } from "./Rows";
import type { ShareRow } from "./Rows";

/** Любой ранг за верхушкой красится серым. */
const SERIES_TAIL = Number.MAX_SAFE_INTEGER;

/**
 * Виджет «полоса и строки»: доли одной полосой, под ней строки поимённо.
 * Для разрезов, где строк мало, — вид Источника, Источники. С `fold`
 * мелкие строки складываются в «Остальные N» с раскрытием в панели.
 */
export function BarWidget({
  title,
  hint,
  rows,
  fold,
  othersHref,
  empty = "Холдингов нет.",
}: {
  title: string;
  hint?: string;
  rows: ShareRow[];
  fold?: (rows: ShareRow[]) => Folded<ShareRow>;
  othersHref?: string;
  empty?: string;
}) {
  const folded = fold?.(rows);
  const top = folded?.top ?? rows;
  const tail = folded?.others;
  const hasOthers = tail !== undefined && tail.rows.length > 0 && othersHref !== undefined;
  const othersSub = tail === undefined ? "" : nameList(tail.rows.map((row) => row.title));

  return (
    <section className="panel widget">
      <h2>{title}</h2>
      {hint !== undefined && <p className="hint">{hint}</p>}

      {rows.length === 0 ? (
        <p className="empty">{empty}</p>
      ) : (
        <>
          <div className="bar">
            {top.map((row, rank) => (
              <span
                key={row.key}
                style={{ width: `${row.share * 100}%`, background: seriesColor(rank) }}
                data-tip={`${row.title} — ${formatUsd(row.valueUsd)} · ${formatShare(row.share)}${row.sub ? `|k:${row.sub}` : ""}`}
              />
            ))}
            {hasOthers && (
              <span
                key={OTHERS_KEY}
                style={{ width: `${tail.share * 100}%`, background: seriesColor(SERIES_TAIL) }}
                data-tip={`Остальные — ${formatUsd(tail.valueUsd)} · ${formatShare(tail.share)}|k:${othersSub}`}
              />
            )}
          </div>
          <Rows
            rows={top}
            others={
              hasOthers
                ? { count: tail.rows.length, valueUsd: tail.valueUsd, share: tail.share, sub: othersSub, href: othersHref }
                : undefined
            }
          />
        </>
      )}
    </section>
  );
}
