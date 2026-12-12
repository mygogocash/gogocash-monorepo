"use client";

import * as m from "motion/react-m";

import { isLoopoThemeOn } from "../loopoTheme";
import { PRESS } from "../ui/interactiveMotion";
import { useKitMotion } from "../ui/MotionRoot";
import { KIT_SPRING } from "../ui/motionTokens";
import { FrameIcon, type FrameIconName } from "./frameIcons";
import type { FrameNavSection, FrameSectionKey } from "./frameNav";

/** What a dock or tablet-rail button opens: a section's sheet, or More. */
export type FrameSheetKey = FrameSectionKey | "more";

/** A fifth of the dock, at least 48px tall (64px as drawn). */
// control-ok: the phone dock's 48px touch target, the mobile standard on #5707.
const DOCK_BUTTON = `rounded-ggc-lg focus-visible:outline-ggc-accent flex min-h-12 w-full min-w-0 flex-col items-center justify-center gap-1 px-1 py-1.5 focus-visible:outline-2 focus-visible:-outline-offset-2 ${PRESS}`;
/** The active indicator: a pill behind the icon, as on the rail. */
const INDICATOR =
  "rounded-ggc-pill flex h-8 w-14 shrink-0 items-center justify-center";
/** Colour only. The pill's place is a transform, owned by the glide below. */
const INDICATOR_COLOR = "transition-ggc duration-ggc-micro";
const INDICATOR_ON = "bg-ggc-accent-soft text-ggc-accent-strong";
/**
 * The Loopo look (`loopo` piece): Loopo's grey selected fill on the white
 * dock, the icon in GoGoCash green, as the rail and section menu mark it.
 */
const INDICATOR_FILL = "bg-ggc-accent-soft";
const INDICATOR_FILL_LOOPO = "bg-ggc-line";
const INDICATOR_ON_LOOPO = "bg-ggc-line text-ggc-accent";
const INDICATOR_OFF = "text-ggc-ink-muted hover:bg-ggc-line";
const LABEL = "text-ggc-caption max-w-full truncate";
const LABEL_ON = "text-ggc-ink font-bold";
const LABEL_OFF = "text-ggc-ink-muted font-medium";

type DockEntry = {
  key: FrameSheetKey;
  label: string;
  icon: FrameIconName;
  current: boolean;
};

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
 *
 * Once the frame's motion has loaded, one pill glides between the equal slots
 * on `KIT_SPRING` (transform only). Its width is a static share of the dock,
 * never a transition. Until motion loads, and whenever the device asks for
 * reduced motion, the current button draws the pill itself, in place.
 * `MotionConfig` drops a transform while reduced motion is on, so a
 * duration-0 glide would stay on the first slot.
 */
export default function FrameDock({
  primary,
  more,
  currentSection,
  openSheet,
  hidden,
  onOpen,
}: Props) {
  const { ready, reduced } = useKitMotion();
  const entries: DockEntry[] = [
    ...primary.map((section) => ({
      key: section.key,
      label: section.label,
      icon: section.icon,
      current: section.key === currentSection,
    })),
    ...(more.length > 0
      ? [
          {
            key: "more" as const,
            label: "More",
            icon: "more" as const,
            current: more.some((section) => section.key === currentSection),
          },
        ]
      : []),
  ];
  const currentIndex = entries.findIndex((entry) => entry.current);
  const glide = ready && !reduced && currentIndex >= 0;
  const loopo = isLoopoThemeOn();
  const indicatorOn = loopo ? INDICATOR_ON_LOOPO : INDICATOR_ON;
  const indicatorFill = loopo ? INDICATOR_FILL_LOOPO : INDICATOR_FILL;
  const glideIconOn = loopo ? "text-ggc-accent" : "text-ggc-accent-strong";

  return (
    <nav
      aria-label="Sections"
      data-testid="frame-dock"
      hidden={hidden}
      className="border-ggc-line bg-ggc-surface fixed inset-x-0 bottom-0 z-40 border-t pb-[env(safe-area-inset-bottom,0px)] md:hidden"
    >
      <div className="relative">
        {glide ? (
          <m.span
            aria-hidden
            className="pointer-events-none absolute top-1.5 left-0 flex justify-center"
            style={{ width: `${100 / entries.length}%` }}
            initial={false}
            animate={{ x: `${currentIndex * 100}%` }}
            transition={KIT_SPRING}
          >
            <span
              data-testid="frame-dock-indicator"
              className={`${INDICATOR} ${indicatorFill}`}
            />
          </m.span>
        ) : null}
        <ul className="relative m-0 flex list-none p-0">
          {entries.map((entry) => (
            <li key={entry.key} className="flex min-w-0 flex-1">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={openSheet === entry.key}
                aria-current={entry.current ? "page" : undefined}
                onClick={(event) => onOpen(entry.key, event.currentTarget)}
                className={DOCK_BUTTON}
              >
                <span
                  className={`${INDICATOR} ${INDICATOR_COLOR} ${
                    entry.current
                      ? glide
                        ? glideIconOn
                        : indicatorOn
                      : INDICATOR_OFF
                  }`}
                >
                  <FrameIcon name={entry.icon} size={22} />
                </span>
                <span
                  className={`${LABEL} ${entry.current ? LABEL_ON : LABEL_OFF}`}
                >
                  {entry.label}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
