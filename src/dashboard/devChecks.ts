import { useEffect } from "react";

/**
 * Зазор между блоками главной, который держит колонка `.dashboard`.
 * Проверка ниже сверяет с ним фактическую геометрию: правило в CSS легко
 * нарушить чужим внешним отступом, а глазами это заметно не сразу.
 */
export const DASHBOARD_GAP_PX = 16;

const TOLERANCE_PX = 1;

/**
 * Самопроверка разметки в режиме разработки: после каждой перерисовки
 * меряет расстояния между соседними видимыми блоками колонки и пишет
 * в консоль о каждом, что не равен зазору колонки. В сборке не работает.
 *
 * Читать вывод — часть проверки любой правки главной (см. CLAUDE.md).
 */
export function useDashboardGapCheck(deps: unknown[]): void {
  useEffect(() => {
    if (!import.meta.env.DEV) {
      return;
    }
    const column = document.querySelector(".dashboard");
    if (column === null) {
      return;
    }
    const blocks = [...column.children].filter(
      (child) => child instanceof HTMLElement && child.offsetParent !== null,
    ) as HTMLElement[];

    for (let index = 1; index < blocks.length; index += 1) {
      const above = blocks[index - 1]!.getBoundingClientRect();
      const below = blocks[index]!.getBoundingClientRect();
      const gap = below.top - above.bottom;
      if (Math.abs(gap - DASHBOARD_GAP_PX) > TOLERANCE_PX) {
        console.error(
          `[ui-check] зазор между блоками главной ${Math.round(gap)}px вместо ${DASHBOARD_GAP_PX}px:`,
          describe(blocks[index - 1]!),
          "→",
          describe(blocks[index]!),
        );
      }
    }
    // Зависимости задаёт вызывающий: проверка нужна после смены содержимого.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

function describe(element: HTMLElement): string {
  const heading = element.querySelector("h2")?.textContent;
  return `${element.tagName.toLowerCase()}.${[...element.classList].join(".")}${heading === undefined || heading === null ? "" : ` «${heading}»`}`;
}
