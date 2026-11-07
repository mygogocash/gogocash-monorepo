"use client";

import { FrameIcon, type FrameIconName } from "./frameIcons";
import type { FrameNavSection, FrameSectionKey } from "./frameNav";

/** What a dock or tablet-rail button opens: a section's sheet, or More. */
export type FrameSheetKey = FrameSectionKey | "more";

/** A fifth of the dock, at least 48px tall (64px as drawn). */
// control-ok: the phone dock's 48px touch target, the mobile standard on #5707.
const DOCK_BUTTON =
  "rounded-ggc-lg focus-visible:outline-ggc-accent flex min-h-12 w-full min-w-0 flex-col items-center justify-center gap-1 px-1 py-1.5 focus-visible:outline-2 focus-visible:-outline-offset-2";
/** The active indicator: a pill behind the icon, as on the rail. */
const INDICATOR =
  "rounded-ggc-pill flex h-8 w-14 shrink-0 items-center justify-center";
const INDICATOR_ON = "bg-ggc-accent-soft text-ggc-accent-strong";
const INDICATOR_OFF = "text-ggc-ink-muted";
const LABEL = "text-ggc-caption max-w-full truncate";
const LABEL_ON = "text-ggc-ink font-bold";
const LABEL_OFF = "text-ggc-ink-muted font-medium";

type Props = {
  /** The sections on the dock, in rail order (`dockSections`). */
  primary: readonly FrameNavSection[];
  /** The sections under More; no More button when it is empty. */
  more: readonly FrameNavSection[];
  /** The open page's section; null on a page outside the menu. */
  currentSection: FrameSectionKey | null;
  /** The sheet that is open, if any. */
  openSheet: FrameSheetKey | null;
  /** True while the on-screen keyboard is open: the dock steps aside. */
  hidden: boolean;
  onOpen: (key: FrameSheetKey, opener: HTMLElement) => void;
};

/**
 * The phone dock below 768px (#5707): four sections plus More, icon and label
 * always shown, fixed to the window's bottom above the home bar. A button
 * opens its section's pages in a sheet, as a rail pick shows them on a
 * desktop; More opens the sections the dock has no room for. The open page's
 * section (or More, when it is under More) carries the indicator and
 * `aria-current="page"`. The dock is hidden while the on-screen keyboard is
 * open, so it never rides up over the field being typed in.
 */
export default function FrameDock({
  primary,
  more,
  currentSection,
  openSheet,
  hidden,
  onOpen,
}: Props) {
  const item = (
    key: FrameSheetKey,
    label: string,
    icon: FrameIconName,
    current: boolean,
  ) => (
    <li key={key} className="flex min-w-0 flex-1">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={openSheet === key}
        aria-current={current ? "page" : undefined}
        onClick={(event) => onOpen(key, event.currentTarget)}
        className={DOCK_BUTTON}
      >
        <span
          className={`${INDICATOR} ${current ? INDICATOR_ON : INDICATOR_OFF}`}
        >
          <FrameIcon
            name={icon}
            size={22}
            strokeWidth={key === "more" ? 3 : 1.75}
          />
        </span>
        <span className={`${LABEL} ${current ? LABEL_ON : LABEL_OFF}`}>
          {label}
        </span>
      </button>
    </li>
  );

  return (
    <nav
      aria-label="Sections"
      data-testid="frame-dock"
      hidden={hidden}
      className="border-ggc-line bg-ggc-surface fixed inset-x-0 bottom-0 z-40 border-t pb-[env(safe-area-inset-bottom,0px)] md:hidden"
    >
      <ul className="m-0 flex list-none p-0">
        {primary.map((section) =>
          item(
            section.key,
            section.label,
            section.icon,
            section.key === currentSection,
          ),
        )}
        {more.length > 0
          ? item(
              "more",
              "More",
              "more",
              more.some((section) => section.key === currentSection),
            )
          : null}
      </ul>
    </nav>
  );
}
