"use client";

import { useTheme } from "@/context/ThemeContext";

import { FrameIcon } from "./frameIcons";

/**
 * The rail's 44px button, drawn as the other rail buttons are. It never
 * shrinks, and it sits in the rail's pinned foot: on a short window the
 * section list above it scrolls instead (review M3 and round 2 M1).
 */
const RAIL_BUTTON =
  "text-ggc-ink-muted hover:bg-ggc-line rounded-ggc-lg flex h-11 w-11 shrink-0 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent";
/** The More sheet's row: a 44px touch target with the words beside the icon. */
const ROW_BUTTON =
  "rounded-ggc-md text-ggc-ink hover:bg-ggc-line focus-visible:outline-ggc-accent flex min-h-11 w-full items-center gap-3 px-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2";

type Props = {
  /**
   * "rail": an icon button on the desktop and tablet rail. "row": a labelled
   * row in the phone More sheet, or in the account menu on a phone whose
   * dock has no More.
   */
  variant: "rail" | "row";
};

/**
 * The day and night switch of the redesigned frame (#5705, S5b). One click
 * moves between Light and Dark through ThemeContext, which saves the choice;
 * with nothing saved the admin still follows the computer. The icon shows the
 * mode a click moves to (a moon while light, a sun while dark), and the name
 * says what the click does. The name changes with the mode, so the state is in
 * the name and the button carries no `aria-pressed` (a pressed state beside a
 * name that already flips would read as a contradiction). The switch adds no
 * transition of its own, so a change is instant under reduced motion too.
 *
 * Both icons are drawn and the page's `dark` class picks one, as the classic
 * ThemeToggleButton does: the server and the first client render know only
 * "light", and the inline theme script has already set the class, so an admin
 * in dark never sees a moon before the theme is read (review L2). The name
 * follows ThemeContext; the button does nothing before hydration anyway.
 */
export default function FrameThemeSwitch({ variant }: Props) {
  const { theme, toggleTheme } = useTheme();
  const label =
    theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  const size = variant === "rail" ? 20 : 18;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={toggleTheme}
      className={variant === "rail" ? RAIL_BUTTON : ROW_BUTTON}
    >
      <FrameIcon name="moon" size={size} className="shrink-0 dark:hidden" />
      <FrameIcon
        name="sun"
        size={size}
        className="hidden shrink-0 dark:block"
      />
      {variant === "row" ? <span className="min-w-0">{label}</span> : null}
    </button>
  );
}
