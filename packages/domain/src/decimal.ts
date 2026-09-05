/**
 * Единственное место, где количество из минимальных единиц становится числом
 * с плавающей точкой (ADR-0003). Дробная часть делится отдельно, чтобы целая
 * не теряла разряды.
 */
export function toDecimalNumber(amount: bigint, decimals: number): number {
  const base = 10n ** BigInt(decimals);
  const whole = amount / base;
  const fraction = amount % base;
  return Number(whole) + Number(fraction) / Number(base);
}

/**
 * Обратный перевод, на входе конфигурации: значение, вписанное владельцем
 * руками, становится целым числом минимальных единиц (ADR-0003). Идём через
 * десятичную запись, а не через умножение на 10^decimals: в плавающей точке
 * 1234.56 * 100 даёт 123455.99999999999, и остаток занизился бы молча.
 */
export function toMinorUnits(value: number, decimals: number): bigint {
  const text = value.toFixed(decimals);
  if (!/^-?\d+(\.\d+)?$/.test(text)) {
    throw new Error(`Значение нельзя записать целым числом минимальных единиц: ${value}`);
  }
  const [whole, fraction = ""] = text.split(".");
  return BigInt(`${whole}${fraction}`);
}

/**
 * Количество, пришедшее строкой в человеческих единицах, — в целое число
 * минимальных единиц (ADR-0003). Разбор идёт десятично, по самой строке:
 * parseFloat и Number на пути количества запрещены и именно они порождают
 * артефакт вроде "1998000008.7779300213" — Hyperliquid отдаёт остатки через
 * f64, и лишние знаки приходят уже от него.
 *
 * Знаков после запятой в строке бывает больше, чем есть у Актива. Это тот же
 * артефакт сериализации, поэтому лишние знаки отбрасываются: дописать их
 * в число значило бы завысить количество на порядки.
 */
export function toMinorUnitsFromText(text: string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new Error(`Число знаков Актива должно быть целым неотрицательным: ${decimals}`);
  }
  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(text.trim());
  if (match === null) {
    throw new Error(`Количество нельзя разобрать как десятичную дробь: ${text}`);
  }
  const [, sign = "", whole = "0", fraction = ""] = match;
  const scaled = fraction.slice(0, decimals).padEnd(decimals, "0");
  return BigInt(`${sign}${whole}${scaled}`);
}

/**
 * Количество — в точную десятичную запись, без потерь. Нужна на границе
 * с хранилищем: база говорит десятичными числами, домен — целыми
 * в минимальных единицах, и преобразование между ними должно быть ровно
 * одно и точное (ADR-0003).
 *
 * Хвостовые нули обрезаются: `NUMERIC` сохранил бы их в своём масштабе,
 * и одно и то же количество выглядело бы в истории по-разному.
 */
export function toDecimalText(amount: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new Error(`Число знаков Актива должно быть целым неотрицательным: ${decimals}`);
  }
  const sign = amount < 0n ? "-" : "";
  const digits = (amount < 0n ? -amount : amount).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return fraction === "" ? `${sign}${whole}` : `${sign}${whole}.${fraction}`;
}
