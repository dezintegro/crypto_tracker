import { nextTheme, THEMES } from "../theme";
import type { Theme } from "../theme";

/**
 * Переключатель темы: одна кнопка-иконка, по кругу системная → тёмная →
 * светлая. Текущая тема названа в тултипе и в aria-label — по иконке одной
 * её не угадать.
 */
export function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (theme: Theme) => void }) {
  const title = THEMES.find((candidate) => candidate.id === theme)?.title ?? theme;
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={`Тема: ${title}`}
      data-tip={`Тема: ${title}|k:Нажатие переключает по кругу`}
      onClick={() => onChange(nextTheme(theme))}
    >
      <ThemeIcon theme={theme} />
    </button>
  );
}

function ThemeIcon({ theme }: { theme: Theme }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    "aria-hidden": true,
  };
  if (theme === "dark") {
    return (
      <svg {...common}>
        <path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z" />
      </svg>
    );
  }
  if (theme === "light") {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="3" />
        <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" stroke="none" />
    </svg>
  );
}
