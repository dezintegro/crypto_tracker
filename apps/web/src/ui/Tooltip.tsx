import { useEffect, useRef, useState } from "react";
import { parseTip } from "./tip";

/**
 * Один тултип на страницу. Любой элемент с атрибутом `data-tip` получает
 * подсказку у курсора, не заводя своей разметки: так плитки, секторы,
 * сегменты полос и кнопки показывают одно и то же одинаково.
 */
export function Tooltip() {
  const [raw, setRaw] = useState<string | undefined>(undefined);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const over = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
      setRaw(target?.getAttribute("data-tip") ?? undefined);
    };
    const move = (event: MouseEvent): void => {
      const element = box.current;
      if (element === null) {
        return;
      }
      // У края окна тултип перескакивает на другую сторону курсора.
      let x = event.clientX + 14;
      let y = event.clientY + 16;
      if (x + element.offsetWidth > window.innerWidth - 8) {
        x = event.clientX - element.offsetWidth - 10;
      }
      if (y + element.offsetHeight > window.innerHeight - 8) {
        y = event.clientY - element.offsetHeight - 10;
      }
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
    };
    // Клик и прокрутка уводят внимание: подсказка о прошлом месте мешала бы.
    const hide = (): void => setRaw(undefined);
    document.addEventListener("mouseover", over);
    document.addEventListener("mousemove", move);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("mouseover", over);
      document.removeEventListener("mousemove", move);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);

  const tip = raw === undefined ? undefined : parseTip(raw);
  return (
    <div ref={box} className="tip" role="tooltip" data-on={tip !== undefined}>
      {tip !== undefined && (
        <>
          {tip.main !== "" && <span>{tip.main}</span>}
          {tip.keys.map((key, index) => (
            <span key={index} className="tip-quiet">
              {key}
            </span>
          ))}
        </>
      )}
    </div>
  );
}
