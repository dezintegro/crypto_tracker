/**
 * Текст тултипа живёт в атрибуте `data-tip` одной строкой: главное, затем
 * тихие строки с приставкой `k:` через вертикальную черту —
 * «Стабильные — 1 $|k:USDT, USDC». Так любой элемент получает тултип
 * без своей разметки, а рисует его один компонент на страницу.
 */
export function parseTip(raw: string): { main: string; keys: string[] } {
  let main = "";
  const keys: string[] = [];
  for (const part of raw.split("|")) {
    if (part.startsWith("k:")) {
      keys.push(part.slice(2));
    } else if (main === "") {
      main = part;
    }
  }
  return { main, keys };
}
