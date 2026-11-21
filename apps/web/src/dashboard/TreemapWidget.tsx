import { useLayoutEffect, useRef, useState } from "react";
import { formatShare, formatUsd } from "../format";
import { SERIES_COLORS, seriesColor, tailColor } from "./palette";
import { squarify } from "./treemapLayout";
import { nameList } from "./rowModel";

export type TreemapRow = {
  key: string;
  title: string;
  /** Подпись строки — вторая строка тултипа плитки. */
  sub?: string;
  valueUsd: number;
  share: number;
  href?: string;
};

export type TreemapView = {
  id: string;
  title: string;
  rows: TreemapRow[];
  othersHref: string;
};

/**
 * Плитки мельче этой доли по отдельности нечитаемы — ни подписи, ни площади.
 * Они складываются в одну плитку «Остальные», которая раскрывается.
 */
export const TREEMAP_MIN_SHARE = 0.01;

/** Высота карты. Ширина берётся от контейнера. */
const HEIGHT = 320;

/**
 * Что помещается в плитку: имя, затем число, затем доля. Пороги подобраны
 * по кеглю подписи — ниже них текст обрезался бы на полуслове.
 */
const LABEL_MIN = { w: 56, h: 28 };
const VALUE_MIN = { w: 70, h: 46 };
const SHARE_MIN_W = 130;

/**
 * Тримап с переключением между разрезами: площадь плитки — доля в Портфеле.
 * Цвета те же, что у доната того же разреза: первая плитка первого цвета,
 * хвост серый.
 */
export function TreemapWidget({ views }: { views: TreemapView[] }) {
  const [viewId, setViewId] = useState(views[0]?.id);
  const view = views.find((candidate) => candidate.id === viewId) ?? views[0];

  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) {
      return;
    }
    const measure = (): void => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  if (view === undefined) {
    return null;
  }

  const shown = view.rows.filter((row) => row.share >= TREEMAP_MIN_SHARE);
  const tail = view.rows.filter((row) => row.share < TREEMAP_MIN_SHARE);
  const tailValue = tail.reduce((sum, row) => sum + row.valueUsd, 0);
  const tailShare = tail.reduce((sum, row) => sum + row.share, 0);

  // Ранг нужен для цвета: он совпадает с местом строки в разрезе, поэтому
  // берётся из исходного порядка, а не из порядка плиток.
  const items = shown.map((row, rank) => ({ row, rank, color: rank < SERIES_COLORS ? seriesColor(rank) : tailColor(rank) }));
  if (tail.length > 0) {
    items.push({
      row: {
        key: "others",
        title: `Остальные · ${tail.length}`,
        sub: nameList(tail.map((row) => row.title)),
        valueUsd: tailValue,
        share: tailShare,
        href: view.othersHref,
      },
      rank: items.length,
      color: "var(--series-other)",
    });
  }

  const tiles = width > 0 ? squarify(items, (item) => item.row.valueUsd, { x: 0, y: 0, w: width, h: HEIGHT }) : [];

  return (
    <section className="panel widget">
      <div className="widget-head">
        <div>
          <h2>Карта Портфеля</h2>
          <p className="hint">Площадь плитки — доля в Портфеле. Плитки мельче процента собраны в «Остальные»</p>
        </div>
        <div className="segmented" role="tablist">
          {views.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              role="tab"
              aria-selected={candidate.id === view.id}
              onClick={() => setViewId(candidate.id)}
            >
              {candidate.title}
            </button>
          ))}
        </div>
      </div>

      {view.rows.length === 0 ? (
        <p className="empty">Холдингов нет.</p>
      ) : (
        <div className="treemap" ref={box} style={{ height: HEIGHT }}>
          {tiles.map(({ item, rect }) => {
            const labeled = rect.w >= LABEL_MIN.w && rect.h >= LABEL_MIN.h;
            const valued = rect.w >= VALUE_MIN.w && rect.h >= VALUE_MIN.h;
            const Tile = item.row.href === undefined ? "div" : "a";
            return (
              <Tile
                key={item.row.key}
                className="tile"
                data-dim={item.rank >= SERIES_COLORS || item.row.key === "others"}
                href={item.row.href}
                data-tip={`${item.row.title} — ${formatUsd(item.row.valueUsd)} · ${formatShare(item.row.share)}|k:${item.row.sub ?? "Открыть панель"}`}
                style={{
                  left: rect.x + 1,
                  top: rect.y + 1,
                  width: Math.max(rect.w - 2, 0),
                  height: Math.max(rect.h - 2, 0),
                  background: item.color,
                }}
              >
                {labeled && <b>{item.row.title}</b>}
                {valued && (
                  <span>
                    {formatUsd(item.row.valueUsd)}
                    {rect.w >= SHARE_MIN_W && ` · ${formatShare(item.row.share)}`}
                  </span>
                )}
              </Tile>
            );
          })}
        </div>
      )}
    </section>
  );
}
