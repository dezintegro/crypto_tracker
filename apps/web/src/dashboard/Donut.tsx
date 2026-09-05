import type { ReactNode } from "react";

export type DonutSegment = {
  key: string;
  title: string;
  /** Доля от целого: 0.25 — четверть кольца. */
  share: number;
  color: string;
  href?: string;
};

/**
 * Кольцо долей с числом в центре. Сегмент — дуга окружности с pathLength=100,
 * так что штриховая длина равна доле в процентах; между сегментами
 * оставлен зазор цвета фона, чтобы соседние сегменты не сливались.
 */
export function Donut({
  segments,
  center,
  caption,
}: {
  segments: DonutSegment[];
  center: ReactNode;
  caption?: ReactNode;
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
    <div className="donut">
      <svg viewBox="0 0 140 140" role="img" aria-label="Доли">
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
              >
                <title>{arc.title}</title>
              </circle>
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
