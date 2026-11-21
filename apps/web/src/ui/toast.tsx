import { useEffect, useState } from "react";

const EVENT = "app:toast";
const SHOWN_MS = 1800;

/**
 * Короткое подтверждение действия: «Адрес скопирован», «Снимок пересобран».
 * Событием на window, а не контекстом: позвать тост может любой обработчик,
 * не протаскивая ничего через пропсы.
 */
export function toast(message: string): void {
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: message }));
}

/** Место, где тосты показываются. Одно на страницу. */
export function Toaster() {
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const listen = (event: Event): void => {
      setMessage((event as CustomEvent<string>).detail);
      setShown(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setShown(false), SHOWN_MS);
    };
    window.addEventListener(EVENT, listen);
    return () => {
      window.removeEventListener(EVENT, listen);
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <div className="toast" role="status" data-on={shown}>
      {message}
    </div>
  );
}
