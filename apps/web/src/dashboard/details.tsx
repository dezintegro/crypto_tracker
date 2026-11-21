import { Fragment } from "react";
import type { AssetPlace, AssetRow } from "@crypto-tracker/domain/slices";
import { toDecimalNumber } from "@crypto-tracker/domain/decimal";
import { formatAmount, formatUsd } from "../format";
import { kindTitle, shortAddress, sourceTitles } from "./rowModel";

/**
 * Раскрытие строки: из чего она набралась. Общая часть боковой панели
 * для всех разрезов — вопрос у них один и тот же.
 */
export function Places({ places }: { places: AssetPlace[] }) {
  return (
    <table className="places">
      <tbody>
        <PlaceRows places={places} />
      </tbody>
    </table>
  );
}

/** Те же строки без обёртки: раскрытие Актива вставляет между ними формы. */
export function PlaceRows({ places }: { places: AssetPlace[] }) {
  return (
    <>
      {places.map((place) => (
        // Ключ несёт и Адрес: один Актив одной Сети лежит на нескольких
        // Адресах владельца, и без Адреса строки были бы неразличимы.
        <tr key={`${place.sourceId}:${place.assetKey}:${place.address ?? ""}`}>
          <td>
            {place.sourceTitle} <span className="kind-tag">{kindTitle(place.sourceKind)}</span>
            {/* Счёт внутри Источника: у Hyperliquid спот и перпы — разные
                леджеры, и без подписи две строки на одном Адресе с одним
                символом были бы неотличимы. */}
            {place.account !== undefined && (
              <>
                {" "}
                <span className="kind-tag">{place.account}</span>
              </>
            )}
            <AddressLabel address={place.address} wallet={place.wallet} />
          </td>
          <td className="amount">
            {formatAmount(place.amount, place.decimals)} {place.symbol}
          </td>
          <td className="value">
            {place.valueUsd === undefined ? "без цены" : formatUsd(place.valueUsd)}
          </td>
        </tr>
      ))}
    </>
  );
}

/**
 * Формы Базового актива с их местами. Внутри строки формы не смешиваются:
 * у каждой своя котировка, и просадка мостовой эмиссии видна отдельным
 * подытогом. Одна форма — обычный случай, и лишнего уровня тогда нет.
 */
export function AssetForms({ row }: { row: AssetRow }) {
  if (row.forms.length === 1) {
    return <Places places={row.places} />;
  }
  return (
    <table className="places">
      <tbody>
        {row.forms.map((form) => (
          <Fragment key={form.identity}>
            <tr className="form">
              <td>
                <span className="symbol">{form.symbol}</span>
                <span className="where">{sourceTitles(form.places)}</span>
              </td>
              <td className="amount">{placesAmount(form.places, form.symbol)}</td>
              <td className="value">{formatUsd(form.valueUsd)}</td>
            </tr>
            <PlaceRows places={form.places} />
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Количество Актива в строке. Считается на границе отображения: у одного
 * и того же Актива в разных Источниках может быть разное число знаков
 * (у USDC на Hyperliquid их восемь, а в Сетях шесть), поэтому складывать
 * минимальные единицы напрямую нельзя, а привести к числу для показа — можно.
 */
export function placesAmount(places: AssetPlace[], symbol: string): string {
  const total = places.reduce(
    (sum, place) => sum + toDecimalNumber(place.amount, place.decimals),
    0,
  );
  return `${total.toLocaleString("ru-RU", { maximumFractionDigits: 6 })} ${symbol}`;
}

/**
 * Подписи Адресов и Источников переехали в модель строки; реэкспорт держит
 * старых потребителей, пока панель не переписана.
 */
export { kindTitle, shortAddress, sourceTitles } from "./rowModel";

/**
 * Чем подписан Адрес: сокращённой записью и ярлыком Кошелька рядом, если
 * владелец его дал. У биржи Адреса нет вовсе.
 */
export function AddressLabel({ address, wallet }: { address?: string; wallet?: string }) {
  if (address === undefined) {
    return wallet === undefined ? null : <span className="where">{wallet}</span>;
  }
  return (
    <span className="where" title={address}>
      {shortAddress(address)}
      {wallet !== undefined && <span className="wallet"> · {wallet}</span>}
    </span>
  );
}
