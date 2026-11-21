import type { ReactNode } from "react";
import type { AssetPlace } from "@crypto-tracker/domain/slices";
import { formatQuantity, formatShare, formatUsd, sumAmounts } from "../format";

/**
 * Строки боковой панели — та же модель строки, что на главной: имя жирно,
 * подпись под ним, справа одна колонка денег — доллары главные, количество
 * под ними мелко. Место, Актив в Источнике и Актив на Адресе рисуются одной
 * и той же строкой; панели различаются только тем, что стоит в имени.
 */
export function PanelList({ indented = false, children }: { indented?: boolean; children: ReactNode }) {
  return <ul className={indented ? "places indented" : "places"}>{children}</ul>;
}

export function PanelRow({
  name,
  sub,
  valueUsd,
  amount,
  share,
}: {
  name: ReactNode;
  sub?: ReactNode;
  /** Без цены — undefined: такая строка не прячется и не выдаёт себя за ноль. */
  valueUsd: number | undefined;
  amount?: string;
  /** Доля в Портфеле — только у строк хвоста «Остальные». */
  share?: number;
}) {
  return (
    <li className={share === undefined ? "place" : "place with-share"}>
      <div className="place-main">
        <div className="name">{name}</div>
        {sub !== undefined && sub !== "" && <span className="sub">{sub}</span>}
      </div>
      <div className="money">
        <Money valueUsd={valueUsd} />
        {amount !== undefined && <small>{amount}</small>}
      </div>
      {share !== undefined && <div className="share">{formatShare(share)}</div>}
    </li>
  );
}

/** Стоимость строки: мелочь и «без цены» — тусклее, чтобы не спорить с целыми суммами. */
export function Money({ valueUsd }: { valueUsd: number | undefined }) {
  if (valueUsd === undefined) {
    return <b className="lt">без цены</b>;
  }
  return <b className={valueUsd > 0 && valueUsd < 0.01 ? "lt" : undefined}>{formatUsd(valueUsd)}</b>;
}

/**
 * Заголовок формы Базового актива: цветная точка вместо полосы и легенды,
 * и чем форма отличается — а не третий раз тот же символ.
 */
export function FormSection({
  color,
  symbol,
  where,
  valueUsd,
  amount,
}: {
  color: string;
  symbol: string;
  where: string;
  valueUsd: number | undefined;
  amount: string;
}) {
  return (
    <div className="section">
      <div className="name">
        <i style={{ background: color }} />
        {symbol}
        {where !== "" && <span> · {where}</span>}
      </div>
      <div className="money">
        <Money valueUsd={valueUsd} />
        <small>{amount}</small>
      </div>
    </div>
  );
}

/**
 * Пыль одной строкой с суммой. Раскрывается, если нужно проверить, где
 * именно лежат копейки; свёрнутая — не занимает половину панели.
 */
export function Dust({ summary, valueUsd, children }: { summary: string; valueUsd: number; children: ReactNode }) {
  return (
    <details className="dust">
      <summary>
        <span>
          <span className="chev" aria-hidden="true">
            ›
          </span>
          {summary}
        </span>
        <span className="money">{formatUsd(valueUsd)}</span>
      </summary>
      <div className="dust-inner">{children}</div>
    </details>
  );
}

/**
 * Сумма стоимостей Мест. Если ни у одного нет цены — суммы нет вовсе:
 * ноль здесь выдал бы неизвестное за пустоту.
 */
export function placesValue(places: AssetPlace[]): number | undefined {
  const priced = places.filter((place) => place.valueUsd !== undefined);
  return priced.length === 0 ? undefined : priced.reduce((sum, place) => sum + place.valueUsd!, 0);
}

/**
 * Количество Мест одной строкой. Складывается по минимальным единицам:
 * у одного Актива в разных Источниках разное число знаков.
 */
export function placesAmount(places: AssetPlace[], symbol: string): string {
  const total = sumAmounts(places);
  return `${formatQuantity(total.amount, total.decimals)} ${symbol}`;
}
