import { useLayoutEffect, useRef, useState } from "react";
import { formatShare, formatUsd } from "../format";
import { SERIES_COLORS, seriesColor, tailColor } from "./palette";
import { squarify } from "./treemapLayout";

export type TreemapRow = {
  key: string;
  title: string;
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
const HEIGHT = 340;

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
      row: { key: "others", title: `Остальные · ${tail.length}`, valueUsd: tailValue, share: tailShare, href: view.othersHref },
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
          <p className="hint">Площадь плитки — доля в Портфеле</p>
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
            const roomy = rect.w >= 72 && rect.h >= 44;
            const tall = rect.h >= 64;
            const Tile = item.row.href === undefined ? "div" : "a";
            return (
              <Tile
                key={item.row.key}
                className="tile"
                href={item.row.href}
                title={`${item.row.title} — ${formatUsd(item.row.valueUsd)} · ${formatShare(item.row.share)}`}
                style={{
                  left: rect.x + 1,
                  top: rect.y + 1,
                  width: Math.max(rect.w - 2, 0),
                  height: Math.max(rect.h - 2, 0),
                  background: item.color,
                }}
              >
                {roomy && (
                  <span className="tile-label">
                    <b>{item.row.title}</b>
                    {tall && (
                      <span>
                        {formatUsd(item.row.valueUsd)} · {formatShare(item.row.share)}
                      </span>
                    )}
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
