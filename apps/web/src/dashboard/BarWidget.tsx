import { formatShare, formatUsd } from "../format";
import { seriesColor } from "./palette";
import type { ShareRow } from "./ShareWidget";

/**
 * Виджет «полоса и строки»: доли одной полосой, под ней каждая строка
 * поимённо. Для разрезов, где строк мало и все они нужны целиком —
 * стабильность, вид Источника, Источники.
 */
export function BarWidget({
  title,
  hint,
  rows,
  empty = "Холдингов нет.",
}: {
  title: string;
  hint?: string;
  rows: ShareRow[];
  empty?: string;
}) {
  return (
    <section className="panel widget">
      <h2>{title}</h2>
      {hint !== undefined && <p className="hint">{hint}</p>}

      {rows.length === 0 ? (
        <p className="empty">{empty}</p>
      ) : (
        <>
          <div className="bar">
            {rows.map((row, rank) => (
              <span key={row.key} style={{ width: `${row.share * 100}%`, background: seriesColor(rank) }} />
            ))}
          </div>
          <ul className="rows">
            {rows.map((row, rank) => (
              <li key={row.key}>
                <i className="dot" style={{ background: seriesColor(rank) }} />
                <RowTitle row={row} />
                <span className="value">{formatUsd(row.valueUsd)}</span>
                <span className="share">{formatShare(row.share)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Название строки: ссылкой в панель, если строке есть что раскрыть. */
export function RowTitle({ row }: { row: ShareRow }) {
  const inner = (
    <>
      <span className="symbol">{row.title}</span>
      {row.sub !== undefined && <span className="where">{row.sub}</span>}
    </>
  );
  return row.href === undefined ? (
    <span className="row-link">{inner}</span>
  ) : (
    <a className="row-link" href={row.href}>
      {inner}
    </a>
  );
}
