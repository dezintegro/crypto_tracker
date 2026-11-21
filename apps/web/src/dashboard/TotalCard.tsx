import { formatMoment, formatShare, formatSnapshotMoment, formatUsd } from "../format";

/**
 * С чем сравнивать текущую сумму. Истории Снимков пока нет (этап 2), но
 * место под разницу предусмотрено: карточка принимает прошлое значение
 * и рисует разницу только когда его дали.
 */
export type Previous = {
  valueUsd: number;
  at: Date;
};

/**
 * Общая сумма Портфеля — то единственное число, с которого начинается экран.
 * Справа момент Снимка и разница с прошлым: без них непонятно, насколько
 * свежее число и куда оно движется.
 */
export function TotalCard({
  valueUsd,
  at,
  previous,
  busy,
}: {
  /** До первого Снимка суммы нет вовсе: ноль здесь читался бы как ответ. */
  valueUsd?: number;
  at?: Date;
  previous?: Previous;
  busy: boolean;
}) {
  return (
    <section className="panel total-card" data-busy={busy}>
      <p className="total">{valueUsd === undefined ? "—" : formatUsd(valueUsd)}</p>
      {at !== undefined && (
        <div className="total-meta">
          <span>Снимок собран {formatSnapshotMoment(at)}</span>
          {valueUsd !== undefined && previous !== undefined ? (
            <Delta valueUsd={valueUsd} previous={previous} />
          ) : (
            <span className="delta none" data-tip="Разница появится вместе с историей Снимков">
              <i aria-hidden="true" />
              прошлого Снимка нет
            </span>
          )}
        </div>
      )}
    </section>
  );
}

function Delta({ valueUsd, previous }: { valueUsd: number; previous: Previous }) {
  const diff = valueUsd - previous.valueUsd;
  const share = previous.valueUsd === 0 ? 0 : diff / previous.valueUsd;
  const direction = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
  const sign = diff > 0 ? "+" : "";
  return (
    <p className={`delta ${direction}`}>
      <DeltaArrow direction={direction} />
      <span>
        {sign}
        {formatUsd(diff)} · {sign}
        {formatShare(share)}
      </span>
      <span className="since">с прошлого Снимка, {formatMoment(previous.at)}</span>
    </p>
  );
}

function DeltaArrow({ direction }: { direction: "up" | "down" | "flat" }) {
  const path = direction === "up" ? "M6 10V2M2.5 5.5L6 2l3.5 3.5" : direction === "down" ? "M6 2v8M2.5 6.5L6 10l3.5-3.5" : "M2 6h8";
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
