"use client";

import { type KeyboardEvent, useRef } from "react";

import { useTheme } from "@/context/ThemeContext";

type Appearance = "light" | "dark";

const OPTIONS: readonly Appearance[] = ["light", "dark"];

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown"]);
const PREVIOUS_KEYS = new Set(["ArrowLeft", "ArrowUp"]);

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
 *
 * A radio group, as the kit's RangeToggle is: one tab stop (the checked
 * mode), and the arrow keys, Home and End move focus and the choice together,
 * so the keyboard alone can reach the other mode (#5705 S5b review round 3
 * L4).
 */
export default function AppearanceToggle() {
  const { theme, hasExplicitPreference, setTheme } = useTheme();
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = OPTIONS.indexOf(theme);

  function choose(next: Appearance) {
    if (next === theme && hasExplicitPreference) return;
    setTheme(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = OPTIONS.length - 1;
    let index: number | null = null;
    if (NEXT_KEYS.has(event.key)) index = current === last ? 0 : current + 1;
    else if (PREVIOUS_KEYS.has(event.key))
      index = current <= 0 ? last : current - 1;
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = last;
    if (index === null) return;
    event.preventDefault();
    optionRefs.current[index]?.focus();
    choose(OPTIONS[index]);
  }

  return (
    <div
      role="radiogroup"
      aria-label="Appearance"
      onKeyDown={onKeyDown}
      className="rounded-ggc-md border-ggc-line bg-ggc-subtle inline-flex gap-0.5 border p-0.5"
    >
      {OPTIONS.map((option, index) => {
        const selected = index === current;
        const label = option === "light" ? "Light" : "Dark";
        return (
          <button
            key={option}
            ref={(node) => {
              optionRefs.current[index] = node;
            }}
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
