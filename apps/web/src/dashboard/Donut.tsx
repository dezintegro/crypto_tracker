import type { ReactNode } from "react";

export type DonutSegment = {
  key: string;
  /** Текст тултипа в формате data-tip. */
  tip: string;
  /** Доля от целого: 0.25 — четверть кольца. */
  share: number;
  color: string;
  href?: string;
};

/**
 * Кольцо долей с числом в центре. Сегмент — дуга окружности с pathLength=100,
 * так что штриховая длина равна доле в процентах; между сегментами
 * оставлен зазор цвета фона, чтобы соседние сегменты не сливались.
 *
 * Горячий сегмент (`hotKey`) утолщается, остальные приглушаются: так
 * подсвечивается сектор строки, на которую навели.
 */
export function Donut({
  segments,
  center,
  caption,
  hotKey,
  onHot,
}: {
  segments: DonutSegment[];
  center: ReactNode;
  caption?: ReactNode;
  hotKey?: string;
  onHot?: (key: string | undefined) => void;
}) {
  const GAP = 1.2;
  let offset = 0;
  const arcs = segments
    .filter((segment) => segment.share > 0)
    .map((segment) => {
      const length = Math.max(segment.share * 100 - GAP, 0.4);
      const arc = { ...segment, length, offset };
      offset += segment.share * 100;
      return arc;
    });

  return (
    <div className="donut" data-dim={hotKey !== undefined}>
      <svg viewBox="0 0 140 140" role="img" aria-label="Доли" onMouseLeave={() => onHot?.(undefined)}>
        <g transform="rotate(-90 70 70)">
          {arcs.map((arc) => {
            const circle = (
              <circle
                cx="70"
                cy="70"
                r="54"
                fill="none"
                stroke={arc.color}
                strokeWidth="14"
                pathLength="100"
                strokeDasharray={`${arc.length} ${100 - arc.length}`}
                strokeDashoffset={-(arc.offset + GAP / 2)}
                data-tip={arc.tip}
                data-hot={arc.key === hotKey}
                onMouseEnter={() => onHot?.(arc.key)}
              />
            );
            return arc.href === undefined ? (
              <g key={arc.key}>{circle}</g>
            ) : (
              <a key={arc.key} href={arc.href}>
                {circle}
              </a>
            );
          })}
        </g>
      </svg>
      <div className="donut-center">
        <b>{center}</b>
        {caption !== undefined && <small>{caption}</small>}
      </div>
    </div>
  );
}
