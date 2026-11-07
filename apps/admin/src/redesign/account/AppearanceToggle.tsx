"use client";

import { useTheme } from "@/context/ThemeContext";

type Appearance = "light" | "dark";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * Light / Dark for Account settings. The preference is saved in this browser
 * (D2). The saved choice wins; with nothing saved, the computer's setting
 * decides. The redesigned frame follows the choice too (ThemeContext).
 *
 * The selected option is always the page's own theme, read from ThemeContext,
 * and a press sets it there. It keeps no copy of its own, so after the frame's
 * rail switch is used on this screen it still shows the page's mode, and every
 * press works (#5705 S5b review M2). With site data blocked a choice still
 * holds for the visit (#5705, S5). Pressing the mode already showing while
 * the page follows the computer saves it as a choice, so it stays.
 */
export default function AppearanceToggle() {
  const { theme, hasExplicitPreference, setTheme } = useTheme();

  function choose(next: Appearance) {
    if (next === theme && hasExplicitPreference) return;
    setTheme(next);
  }

  return (
    <div
      role="radiogroup"
      aria-label="Appearance"
      className="rounded-ggc-md border-ggc-line bg-ggc-subtle inline-flex gap-0.5 border p-0.5"
    >
      {(["light", "dark"] as const).map((option) => {
        const selected = theme === option;
        const label = option === "light" ? "Light" : "Dark";
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => choose(option)}
            className={`font-ggc text-ggc-body rounded-ggc-sm h-9 min-w-20 px-3 ${FOCUS} ${
              selected
                ? "bg-ggc-surface text-ggc-ink shadow-ggc-selected font-bold"
                : "text-ggc-ink-muted font-medium"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
