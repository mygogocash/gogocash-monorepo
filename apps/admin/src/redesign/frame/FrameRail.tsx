"use client";

import Link from "next/link";

import { FrameIcon } from "./frameIcons";
import FrameThemeSwitch from "./FrameThemeSwitch";
import type { FrameNavSection, FrameSectionKey } from "./frameNav";

/**
 * The owner's GoGoCash logo files (25 Oct 2026), shown as drawn: the green
 * tile in light mode, the white tile in dark mode.
 */
const LOGO_LIGHT_SRC = "/images/logo/gogocash-mark-green.svg";
const LOGO_DARK_SRC = "/images/logo/gogocash-mark-white.svg";

/** Settings sits under a divider at the foot of the rail, as on the board. */
const FOOT_SECTION: FrameSectionKey = "settings";

/**
 * 44px and never shrinking: on a window too short for every button the
 * section list scrolls instead, so no button drops under 44px (#5705 S5b
 * review M3).
 */
const RAIL_BUTTON =
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-ggc-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent";
/** The pressed section: the board's two greens swapped (owner, 25 Oct 2026). */
const RAIL_BUTTON_ON = "bg-ggc-accent text-ggc-accent-soft";
const RAIL_BUTTON_OFF = "text-ggc-ink-muted hover:bg-ggc-line";

type Props = {
  sections: readonly FrameNavSection[];
  /** The section whose menu is showing; null when the menu is collapsed. */
  shownSection: FrameSectionKey | null;
  menuCollapsed: boolean;
  /**
   * True when the page has a section menu to collapse or expand: its own
   * section, or one the admin picked on the rail. Pages outside the menu
   * (/403, /profile, /account-settings) have none until a rail pick (#4354).
   */
  hasMenu: boolean;
  onPick: (key: FrameSectionKey, opener: HTMLElement) => void;
  onToggleMenu: () => void;
  /**
   * The tablet rail (768 to 1023px, #5707): a pick opens that section's
   * sheet. Each button says it opens a dialog, `shownSection` is the open
   * page's section (`aria-current="page"` instead of `aria-pressed`), and
   * `open` is the section whose sheet is open.
   */
  sheet?: { open: FrameSectionKey | null };
};

/**
 * The 64px icon rail (Mintlify pattern, owner 14 Oct 2026). A rail button only
 * swaps which section's menu is showing; it never navigates, so an admin can
 * look through another section's pages without leaving the one they are on.
 */
export default function FrameRail({
  sections,
  shownSection,
  menuCollapsed,
  hasMenu,
  onPick,
  onToggleMenu,
  sheet,
}: Props) {
  const top = sections.filter((s) => s.key !== FOOT_SECTION);
  const foot = sections.filter((s) => s.key === FOOT_SECTION);

  const railButton = (section: FrameNavSection) => {
    const on = section.key === shownSection;
    const state = sheet
      ? {
          "aria-haspopup": "dialog" as const,
          "aria-expanded": sheet.open === section.key,
          "aria-current": on ? ("page" as const) : undefined,
        }
      : { "aria-pressed": on };
    return (
      <button
        key={section.key}
        type="button"
        aria-label={section.label}
        title={section.label}
        {...state}
        onClick={(event) => onPick(section.key, event.currentTarget)}
        className={`${RAIL_BUTTON} ${on ? RAIL_BUTTON_ON : RAIL_BUTTON_OFF}`}
      >
        <FrameIcon name={section.icon} />
      </button>
    );
  };

  return (
    // Exactly the landmark's height. On a window too short for every button
    // only the section list gives way and scrolls; the logo, Settings, the
    // switch and Collapse keep their size and stay in view (#5705 S5b review
    // round 2 M1: a column that grew past the window and scrolled whole hid
    // the switch and Collapse below the fold on a laptop-height window).
    <div className="border-ggc-line flex h-full w-16 shrink-0 flex-col items-center gap-1.5 border-r py-4">
      <Link
        href="/dashboard"
        aria-label="GoGoCash admin home"
        className="rounded-ggc-lg mb-3.5 flex h-9 w-9 shrink-0"
      >
        {/* Plain <img> files, not inline SVG: the rail is drawn twice (pane
            and tablet rail), and two inline copies would share filter ids. */}
        <img
          src={LOGO_LIGHT_SRC}
          alt=""
          width={36}
          height={36}
          draggable={false}
          decoding="async"
          className="block h-full w-full dark:hidden"
        />
        <img
          src={LOGO_DARK_SRC}
          alt=""
          width={36}
          height={36}
          draggable={false}
          decoding="async"
          className="hidden h-full w-full dark:block"
        />
      </Link>
      {/* The one part that shrinks: at its own height on a tall window, so
          Settings still sits right under the sections, and scrolling on a
          short one. py-1 and scroll-py-1 keep the focus rings inside the
          scrolled box, and -my-1 cancels the padding so the buttons sit where
          they always did. */}
      {top.length > 0 ? (
        <div className="-my-1 flex min-h-0 w-full scroll-py-1 flex-col items-center gap-1.5 overflow-y-auto py-1">
          {top.map(railButton)}
        </div>
      ) : null}
      {foot.length > 0 ? (
        <>
          <div
            className="bg-ggc-line my-2 h-px w-8 shrink-0"
            aria-hidden="true"
          />
          {foot.map(railButton)}
        </>
      ) : null}
      {/* Day and night, right under Settings (#5705 S5b). */}
      <FrameThemeSwitch variant="rail" />
      {/* Pushes Collapse to the foot on a tall window, and is the first
          thing to give way (to 0) on a short one. */}
      <div className="min-h-0 flex-1" />
      {/* A page outside the menu has no section menu, so there is nothing to
          collapse or expand until a rail pick shows one (#4354). Gating on
          menuCollapsed would let the button remove itself and drop focus. */}
      {hasMenu ? (
        <button
          type="button"
          aria-label={menuCollapsed ? "Expand menu" : "Collapse menu"}
          title={menuCollapsed ? "Expand menu" : "Collapse menu"}
          aria-expanded={!menuCollapsed}
          onClick={onToggleMenu}
          className={`${RAIL_BUTTON} ${RAIL_BUTTON_OFF} max-lg:hidden`}
        >
          <FrameIcon name="collapse" />
        </button>
      ) : null}
    </div>
  );
}
