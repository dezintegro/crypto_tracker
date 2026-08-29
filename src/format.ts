/** Граница отображения: здесь стоимость становится текстом. */
export function formatUsd(valueUsd: number): string {
  return valueUsd.toLocaleString("ru-RU", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });
}
