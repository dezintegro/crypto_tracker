import { useEffect } from "react";
import type { RefObject } from "react";
import { HOME_ROUTE } from "../dashboard/routes";

/**
 * Поведение диалога — боковой панели и модалки Адресов. Фокус переходит
 * внутрь и возвращается туда, откуда диалог открыли; Escape закрывает;
 * фон под затемнением не прокручивается. Закрыть — значит уйти на главную:
 * что открыто, записано в хэше.
 *
 * Срабатывает только при открытии: пересборка Снимка перерисовывает диалог,
 * и фокус не должен прыгать из поля, в котором владелец печатает.
 */
export function useDialog(initialFocus: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    initialFocus.current?.focus();

    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        window.location.hash = HOME_ROUTE;
      }
    };
    window.addEventListener("keydown", onKey);

    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      if (opener !== undefined && opener.isConnected) {
        opener.focus();
      }
    };
    // Только при открытии — см. выше.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
