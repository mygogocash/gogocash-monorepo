"use client";

import { useState } from "react";

import { useTheme } from "@/context/ThemeContext";
import { readSavedTheme } from "@/lib/themeStorage";

type Appearance = "light" | "dark";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * The saved choice, or the page's theme when none could be read: with site
 * data blocked a switch still counts as a choice but cannot be saved (#5705).
 */
function readStoredAppearance(theme: Appearance): Appearance {
  if (typeof window === "undefined") return "light";
  return readSavedTheme() ?? theme;
}

function resolvePreferred(
  hasExplicitPreference: boolean,
  theme: Appearance,
): Appearance {
  if (hasExplicitPreference) return readStoredAppearance(theme);
  // No saved choice yet: mirror the page, which follows the computer's setting.
  return theme === "dark" ? "dark" : "light";
}

/**
 * Light / Dark for Account settings. The preference is saved in this browser
 * (D2). The saved choice wins; with nothing saved, the computer's setting
 * decides. The redesigned frame follows the choice too (ThemeContext).
 */
export default function AppearanceToggle() {
  const { theme, hasExplicitPreference, toggleTheme } = useTheme();
  const [override, setOverride] = useState<Appearance | null>(null);
  const preferred = override ?? resolvePreferred(hasExplicitPreference, theme);

  function choose(next: Appearance) {
    if (next === preferred) return;
    const from = resolvePreferred(hasExplicitPreference, theme);
    if (from !== next) {
      toggleTheme();
    } else {
      try {
        window.localStorage.setItem("theme", next);
      } catch {
        /* private mode / quota */
      }
    }
    setOverride(next);
  }

  return (
    <div
      role="radiogroup"
      aria-label="Appearance"
      className="rounded-ggc-md border-ggc-line bg-ggc-subtle inline-flex gap-0.5 border p-0.5"
    >
      {(["light", "dark"] as const).map((option) => {
        const selected = preferred === option;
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
