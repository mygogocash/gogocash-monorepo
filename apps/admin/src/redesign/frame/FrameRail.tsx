"use client";

import Link from "next/link";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { isLoopoThemeOn } from "../loopoTheme";
import { PRESS } from "../ui/interactiveMotion";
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
const RAIL_BUTTON = `flex h-11 w-11 shrink-0 items-center justify-center rounded-ggc-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent ${PRESS}`;
/** The pressed section: the board's two greens swapped (owner, 25 Oct 2026). */
const RAIL_BUTTON_ON = "bg-ggc-accent text-ggc-accent-soft";
/**
 * The pressed section in the Loopo look (`loopo` piece): a white card with the
 * card shadow on the grey ground, its icon in GoGoCash green.
 */
const RAIL_BUTTON_ON_LOOPO =
  "bg-ggc-surface text-ggc-accent shadow-ggc-selected";
const RAIL_BUTTON_OFF = "text-ggc-ink-muted hover:bg-ggc-line";

/** The pressed section's look, by the mix. */
function railButtonOn(): string {
  return isLoopoThemeOn() ? RAIL_BUTTON_ON_LOOPO : RAIL_BUTTON_ON;
}

/**
 * A cut-off end's fade: 24px (`h-6`) of the frame's own `page`, the rail's
 * background, running out to transparent, so it matches in light and dark.
 * It lies over the list's end, outside the scrolled box, so it never moves.
 * Hidden from screen readers; clicks pass through to the button under it.
 */
const FADE =
  "pointer-events-none absolute inset-x-0 h-6 from-ggc-page to-transparent";
/** The fade's height in px: a revealed section stops this far from the end. */
const FADE_PX = 24;

/**
 * Which ends of the section list are cut off. 1px of slack each way: a
 * zoomed window can stop half a pixel short of an end.
 */
type Cut = { top: boolean; bottom: boolean };

const UNCUT: Cut = { top: false, bottom: false };

function measureCut(list: HTMLElement): Cut {
  const max = list.scrollHeight - list.clientHeight;
  if (max <= 1) return UNCUT;
  return { top: list.scrollTop >= 1, bottom: list.scrollTop <= max - 1 };
}

/**
 * Scrolls the list, and only the list (never the rail or the page), until the
 * marked section (pressed on the pane, current on the tablet rail) is in view
 * and clear of both fades. Set straight away, never smooth, so reduced motion
 * needs nothing. A section that is already clear stays where it is.
 */
function revealMarked(list: HTMLElement) {
  const marked = list.querySelector<HTMLElement>(
    '[aria-pressed="true"], [aria-current="page"]',
  );
  if (!marked) return;
  const view = list.getBoundingClientRect();
  const item = marked.getBoundingClientRect();
  const above = view.top + FADE_PX - item.top;
  const below = item.bottom - (view.bottom - FADE_PX);
  let delta = 0;
  if (above > 0) delta = -above;
  else if (below > 0) delta = below;
  if (delta === 0) return;
  const max = Math.max(0, list.scrollHeight - list.clientHeight);
  list.scrollTop = Math.min(max, Math.max(0, list.scrollTop + delta));
}

/**
 * The rail's section list: at its own height on a tall window, and the one
 * part of the rail that gives way and scrolls on a short one (#5705 S5b
 * review round 2 M1). While it is cut off, each cut end shows a fade, and the
 * marked section is scrolled into view on the first paint, whenever it
 * changes, and whenever the list is resized, so the only cue for where the
 * admin is never sits out of sight (review round 3 M1).
 *
 * The scrollbar is hidden: a classic 17px Windows scrollbar left the list 46px
 * wide, which cut every section's focus ring and pushed the icons off the
 * line of Settings below (review round 3 L1). The fades say it scrolls, and
 * the wheel, a swipe and keyboard focus still scroll it.
 *
 * The server and the first paint draw no fade, so hydration matches; the
 * browser measures straight after.
 */
function RailSections({
  shownSection,
  children,
}: {
  shownSection: FrameSectionKey | null;
  children: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [cut, setCut] = useState<Cut>(UNCUT);
  const lastRef = useRef<Cut>(UNCUT);
  // State is set only when a value changes, as in the kit's DataTable: this
  // runs after every render and on every scroll.
  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const next = measureCut(list);
    const last = lastRef.current;
    if (last.top === next.top && last.bottom === next.bottom) return;
    lastRef.current = next;
    setCut(next);
  }, []);
  // First the marked section into view, then the fades for where that left
  // the list.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) revealMarked(list);
  }, [shownSection]);
  useLayoutEffect(() => {
    measure();
  });
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      revealMarked(list);
      measure();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [measure]);

  return (
    // The full rail width, so the list (stretched to it) keeps room for the
    // focus rings; without it the column's items-center shrinks the box to
    // the 44px buttons and the scroll box clips every ring (review round 3
    // L3). -my-1 cancels the list's py-1, so the buttons sit where they
    // always did (review round 3 L2).
    <div className="relative -my-1 flex min-h-0 w-full flex-col">
      {/* py-1 keeps a ring at either end inside the scrolled box; scroll-py-6
          makes keyboard focus stop a fade's height short of each end. */}
      <div
        ref={listRef}
        data-rail-sections=""
        onScroll={measure}
        className="no-scrollbar flex min-h-0 scroll-py-6 flex-col items-center gap-1.5 overflow-y-auto py-1"
      >
        {children}
      </div>
      {cut.top ? (
        <div
          aria-hidden="true"
          data-edge-fade="top"
          className={`${FADE} top-0 bg-linear-to-b`}
        />
      ) : null}
      {cut.bottom ? (
        <div
          aria-hidden="true"
          data-edge-fade="bottom"
          className={`${FADE} bottom-0 bg-linear-to-t`}
        />
      ) : null}
    </div>
  );
}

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
 * The 64px icon rail (Mintlify pattern, owner 14 Oct 2026). A rail button
 * swaps which section's menu is showing; the rail itself never navigates, so
 * an admin can look through another section's pages without leaving the one
 * they are on. With the section-overview piece on, the desktop frame's
 * `onPick` also opens the section's first page, its overview where it has one
 * (owner, 10 Dec 2026, reversing the 14 Oct rule only behind that piece).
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
        className={`${RAIL_BUTTON} ${on ? railButtonOn() : RAIL_BUTTON_OFF}`}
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
          Settings still sits right under the sections, and scrolling, with
          its cut ends faded and the marked section in view, on a short one. */}
      {top.length > 0 ? (
        <RailSections shownSection={shownSection}>
          {top.map(railButton)}
        </RailSections>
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
          <FrameIcon name="menu" />
        </button>
      ) : null}
    </div>
  );
}
