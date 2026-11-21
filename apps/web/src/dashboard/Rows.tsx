import type { ReactNode } from "react";
import { formatShare, formatUsd } from "../format";
import { seriesColor } from "./palette";

/** Строка любого разреза в модели строки: имя, подпись, стоимость, доля. */
export type ShareRow = {
  key: string;
  title: string;
  /** Имя моноширинным: сокращённый Адрес без ярлыка. */
  mono?: boolean;
  /** Подпись под именем: где лежит или что внутри. */
  sub?: string;
  /** Главная строка тултипа у имени, если имени мало: полный Адрес. */
  tip?: string;
  valueUsd: number;
  share: number;
  /** Куда ведёт строка. Строке без раскрытия ссылка не нужна. */
  href?: string;
};

/** Хвост разреза одной строкой «Остальные N». */
export type OthersRow = {
  count: number;
  valueUsd: number;
  share: number;
  sub: string;
  href: string;
};

/** Ключ строки «Остальные» в связке строк с секторами и плитками. */
export const OTHERS_KEY = "others";

/** Любой ранг за верхушкой красится серым. */
const SERIES_TAIL = Number.MAX_SAFE_INTEGER;

/**
 * Список строк одной модели: имя жирно, подпись под ним, справа стоимость
 * и доля. Одна высота, ничего не переносится. Наведение подсвечивает строку
 * и на месте доли показывает стрелку «раскрыть»; о наведении узнаёт
 * владелец виджета — чтобы подсветить и сектор доната.
 */
export function Rows({
  rows,
  others,
  hotKey,
  onHot,
}: {
  rows: ShareRow[];
  others?: OthersRow;
  hotKey?: string;
  onHot?: (key: string | undefined) => void;
}) {
  return (
    <ul className="rows" onMouseLeave={() => onHot?.(undefined)}>
      {rows.map((row, rank) => (
        <li key={row.key} data-hot={hotKey === row.key} onMouseEnter={() => onHot?.(row.key)}>
          <i className="dot" style={{ background: seriesColor(rank) }} />
          <RowName title={row.title} mono={row.mono} sub={row.sub} tip={row.tip} href={row.href} />
          <span className="value">{formatUsd(row.valueUsd)}</span>
          <span className="share">{formatShare(row.share)}</span>
          {row.href !== undefined && <Arrow />}
        </li>
      ))}
      {others !== undefined && others.count > 0 && (
        <li className="others" data-hot={hotKey === OTHERS_KEY} onMouseEnter={() => onHot?.(OTHERS_KEY)}>
          <i className="dot" style={{ background: seriesColor(SERIES_TAIL) }} />
          <RowName
            title={
              <>
                Остальные <span className="count">{others.count}</span>
              </>
            }
            sub={others.sub}
            href={others.href}
          />
          <span className="value">{formatUsd(others.valueUsd)}</span>
          <span className="share">{formatShare(others.share)}</span>
          <Arrow />
        </li>
      )}
    </ul>
  );
}

function RowName({
  title,
  mono,
  sub,
  tip,
  href,
}: {
  title: ReactNode;
  mono?: boolean;
  sub?: string;
  tip?: string;
  href?: string;
}) {
  const name = <span className={mono === true ? "name mono" : "name"}>{title}</span>;
  const inner = (
    <>
      {name}
      {sub !== undefined && sub !== "" && <span className="sub">{sub}</span>}
    </>
  );
  if (href === undefined) {
    return <span className="row-main">{inner}</span>;
  }
  return (
    <a className="row-main" href={href} data-tip={tip === undefined ? "k:Открыть панель" : `${tip}|k:Открыть панель`}>
      {inner}
    </a>
  );
}

function Arrow() {
  return (
    <span className="arrow" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <path d="M5 3l4 4-4 4" />
      </svg>
    </span>
  );
}
