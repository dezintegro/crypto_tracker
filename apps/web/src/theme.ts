import { useEffect, useState } from "react";

/**
 * Тема оформления: тёмная, светлая либо как в системе. По умолчанию тёмная —
 * это выбор владельца, а не следование системе; выбор хранится в браузере
 * рядом со Списком отслеживания и переживает перезагрузку.
 */
export type Theme = "dark" | "light" | "system";

export const THEMES: { id: Theme; title: string }[] = [
  { id: "system", title: "системная" },
  { id: "dark", title: "тёмная" },
  { id: "light", title: "светлая" },
];

/**
 * Тема переключается одной кнопкой по кругу: системная → тёмная → светлая.
 * Порядок круга — порядок THEMES.
 */
export function nextTheme(theme: Theme): Theme {
  const index = THEMES.findIndex((candidate) => candidate.id === theme);
  return THEMES[(index + 1) % THEMES.length]!.id;
}

const STORAGE_KEY = "crypto-tracker.theme";
const DEFAULT_THEME: Theme = "dark";

function loadTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === "dark" || stored === "light" || stored === "system" ? stored : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/**
 * Тема применяется атрибутом на корне документа: `data-theme="dark"` либо
 * `"light"`, а «как в системе» — отсутствием атрибута, тогда решает
 * `prefers-color-scheme` в таблице стилей.
 */
function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === "system") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", theme);
  }
}

export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(loadTheme);

  useEffect(() => {
    applyTheme(theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Хранилище недоступно — тема действует до перезагрузки.
    }
  }, [theme]);

  return [theme, setTheme];
}
