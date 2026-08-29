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
