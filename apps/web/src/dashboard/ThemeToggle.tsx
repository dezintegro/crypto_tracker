import { THEMES } from "../theme";
import type { Theme } from "../theme";

/** Переключатель темы: три состояния одним сегментным контролом. */
export function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (theme: Theme) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label="Тема оформления">
      {THEMES.map((candidate) => (
        <button
          key={candidate.id}
          type="button"
          role="radio"
          aria-checked={candidate.id === theme}
          onClick={() => onChange(candidate.id)}
        >
          {candidate.title}
        </button>
      ))}
    </div>
  );
}
