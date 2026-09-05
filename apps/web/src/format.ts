/** Граница отображения: здесь стоимость становится текстом. */
export function formatUsd(valueUsd: number): string {
  return valueUsd.toLocaleString("ru-RU", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });
}

/** Доля от общей стоимости: 0.4 — это «40,0 %». */
export function formatShare(share: number): string {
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

/** Момент сборки Снимка: без него непонятно, насколько свежее число на экране. */
export function formatMoment(at: Date): string {
  return at.toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "medium" });
}
