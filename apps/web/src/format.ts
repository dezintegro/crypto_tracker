/** Стоимость дешевле цента и доля меньше десятой процента — мелочь, а не ноль. */
const CENT = 0.01;
const TENTH_OF_PERCENT = 0.001;

/**
 * Граница отображения: здесь стоимость становится текстом. Положительная
 * стоимость меньше цента пишется «<0,01 $»: «0,00 $» читалось бы как
 * пустое место, а в Портфеле нуля нет — есть мелочь.
 */
export function formatUsd(valueUsd: number): string {
  if (valueUsd > 0 && valueUsd < CENT) {
    return `<${formatUsd(CENT)}`;
  }
  return valueUsd.toLocaleString("ru-RU", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });
}

/** Доля от общей стоимости: 0.4 — это «40,0 %», 0.0004 — «<0,1 %». */
export function formatShare(share: number): string {
  if (share > 0 && share < TENTH_OF_PERCENT) {
    return `<${formatShare(TENTH_OF_PERCENT)}`;
  }
  return share.toLocaleString("ru-RU", {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

/**
 * Количество из минимальных единиц — в текст, десятично и по самой записи
 * числа (ADR-0003). Через число с плавающей точкой этого делать нельзя:
 * остаток в восемнадцати знаках потерял бы младшие разряды молча, а владелец
 * сверяет это число с кошельком.
 *
 * По умолчанию показываются все знаки Актива: количество на экране должно
 * сходиться с кошельком до последнего разряда. Хвостовые нули убираются,
 * а укороченная запись, если её попросить, обрезается, а не округляется —
 * показанное количество никогда не больше настоящего.
 */
export function formatAmount(amount: bigint, decimals: number, maxFractionDigits = decimals): string {
  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = decimals === 0 ? "" : digits.slice(digits.length - decimals);

  const shown = fraction.slice(0, maxFractionDigits).replace(/0+$/, "");
  // Неразрывный пробел разделяет разряды: так число не разъезжается по строкам.
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");

  return `${negative ? "−" : ""}${grouped}${shown === "" ? "" : `,${shown}`}`;
}

/**
 * Количество для строки панели: значимые цифры вместо всех знаков Актива.
 * Целое — с двумя знаками после запятой, меньше единицы — две значащие
 * цифры. Считается по записи числа и обрезается, как в formatAmount:
 * показанное количество никогда не больше настоящего.
 */
export function formatQuantity(amount: bigint, decimals: number): string {
  const magnitude = amount < 0n ? -amount : amount;
  if (magnitude >= 10n ** BigInt(decimals)) {
    return formatAmount(amount, decimals, 2);
  }
  const fraction = magnitude.toString().padStart(decimals, "0");
  const firstDigit = fraction.search(/[1-9]/);
  return firstDigit === -1 ? "0" : formatAmount(amount, decimals, firstDigit + 2);
}

/**
 * Сумма количеств с разным числом знаков: у USDC на Hyperliquid их восемь,
 * а в Сетях шесть. Приводится к большему числу знаков, без плавающей точки.
 */
export function sumAmounts(parts: { amount: bigint; decimals: number }[]): {
  amount: bigint;
  decimals: number;
} {
  const decimals = parts.reduce((most, part) => Math.max(most, part.decimals), 0);
  const amount = parts.reduce(
    (sum, part) => sum + part.amount * 10n ** BigInt(decimals - part.decimals),
    0n,
  );
  return { amount, decimals };
}

/** Момент Снимка в карточке суммы: «5 сентября в 23:47». */
export function formatSnapshotMoment(at: Date): string {
  const day = at.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return `${day} в ${time}`;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Возраст Снимка у кнопки «Обновить»: свежесть видна, не вчитываясь в дату. */
export function formatAgo(at: Date, now: Date): string {
  const age = now.getTime() - at.getTime();
  if (age < MINUTE_MS) {
    return "только что";
  }
  if (age < HOUR_MS) {
    return `${Math.floor(age / MINUTE_MS)} мин назад`;
  }
  if (age < DAY_MS) {
    return `${Math.floor(age / HOUR_MS)} ч назад`;
  }
  return formatSnapshotMoment(at);
}

/** Момент сборки Снимка: без него непонятно, насколько свежее число на экране. */
export function formatMoment(at: Date): string {
  return at.toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "medium" });
}
