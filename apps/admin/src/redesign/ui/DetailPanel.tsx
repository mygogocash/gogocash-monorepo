"use client";

import { useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import type { DateInput } from "@/lib/dateFormat";

import {
  formatBangkokDateTimeLine,
  formatDateTimeLine,
  type TimeClock,
} from "../format";
import {
  handFocusBack,
  opensAsPanelSheet,
  pressedControl,
  SheetBack,
  usePanelSheet,
  usePanelSheetAllowed,
} from "./DetailPanelSheet";
import { IconButton } from "./Button";
import { KitPresence, useKitMotion } from "./MotionRoot";
import { surfaceMotionProps, type SurfaceKind } from "./motionTokens";

type Props = {
  /** Closed renders nothing, and the list takes the full width. */
  open: boolean;
  /** "Brand · amount": "Shopee TH · 1,290.00 THB". */
  title: string;
  /** The status pill beside the title, e.g. `<StatusPill status="New" />`. */
  status?: ReactNode;
  /** Printed as "Filed 14/10/2026 · 20:41" under the title. */
  filedAt?: DateInput;
  /**
   * The clock `filedAt` is printed on: the viewer's (default), as the kit's
   * list cells; `"bangkok"` on a page whose rows are on the Bangkok clock
   * (Platform activity), so the row and its panel agree (review M2 on #5806).
   */
  filedClock?: TimeClock;
  /** More header lines under the title row: Page 2's member and links. */
  meta?: ReactNode;
  /**
   * `compact` is the Missing conversions board's spacing (16px header and
   * body); `roomy` the Withdraw board's (20px header and body, boxed close).
   * Both are 440px wide.
   */
  density?: "compact" | "roomy";
  onClose: () => void;
  /** Both `aria-label` and `title` of the close button: "Close claim". */
  closeLabel?: string;
  /** The record shown. When it changes while open, focus moves into the panel again. */
  recordId?: string;
  /** The sections, in order: Progress, details, the action, Partner's answer, Member, Partner tracking, Admin notes. */
  children: ReactNode;
  /**
   * Pinned under the scrolling body, over a hairline: the panel's own
   * Back / confirm buttons (Page 2's "Back / Yes, approve").
   */
  footer?: ReactNode;
  /**
   * Where focus goes on close when the opener has left the page or cannot
   * take focus, and focus has fallen to the body: a row's More button for a
   * panel opened from its menu, whose item is gone by then (#5710, WCAG
   * 2.4.3). Focus the admin moved to a control on the page stays there.
   */
  returnFocus?: () => HTMLElement | null;
};

/**
 * One width from 768px on every page and in both densities (28 Oct 2026,
 * #4194 / #4350). Below 768px, in the frame, the panel is a full-screen
 * sheet (#5707 S10): the window's width, with the home bar's space under its
 * footer.
 */
const PANEL_WIDTH =
  "w-full md:w-[440px] max-md:pb-[env(safe-area-inset-bottom,0px)]";

/**
 * Outside the frame (NoPanelSheet) the panel never turns into the sheet, so
 * it keeps the 440px it always had at every width (#5707 review round 2 L2).
 */
const SIDE_PANEL_WIDTH = "w-[440px]";

/**
 * The CSS slide (#5709 M1) for a panel the kit's motion does not move: one on
 * a page outside the frame, or opened before motion has loaded. Off under
 * reduced motion.
 */
const CSS_SLIDE =
  "duration-ggc-small ease-ggc-enter transition-transform motion-reduce:transition-none starting:translate-x-full";

/**
 * The same for the full-screen sheet below 768px (#5707 S10): it rises from
 * the bottom edge, as it does under the kit's motion. Off under reduced
 * motion.
 */
const CSS_RISE =
  "duration-ggc-small ease-ggc-enter transition-transform motion-reduce:transition-none starting:translate-y-full";

const LOOKS = {
  compact: {
    header: "py-4",
    titleGap: "gap-0.5",
    body: "gap-4 px-5 pt-4 pb-6",
    footer: "gap-2.5",
  },
  roomy: {
    header: "pt-5 pb-4",
    titleGap: "gap-1",
    body: "gap-5 p-5",
    footer: "gap-2",
  },
} as const;

/**
 * The DetailPanel card: the 440px side panel (in both densities) that
 * slides in from the right over a list to show one record, with
 * `shadow-ggc-panel` and no scrim. Below 768px, in the frame, it is a modal
 * full-screen sheet with Back instead, the page behind it inert (#5707 S10, see
 * DetailPanelSheet.tsx). Place it in a DetailPanelDock, which docks
 * it under the frame's top bar. A non-modal dialog named
 * by its title: focus moves in on open and back to the opener on close, and
 * Escape closes it. The slide is off under reduced motion.
 *
 * Motion (#5709 M2): inside the frame's MotionRoot, once motion has loaded,
 * the panel slides and fades in from its right edge and slides out on close
 * (a fade only with reduced motion); elsewhere it keeps M1's CSS slide. Below
 * 768px the sheet rises from the bottom edge and drops away instead, as the
 * kit's sheets do on a phone (simply in place with reduced motion). Focus
 * moves in and back at once, never after the motion, and the leaving panel is
 * inert and hidden from assistive tech while it leaves. A sheet lets go at
 * its close: the page around it is live again and it is no longer modal
 * while it drops away.
 */
export default function DetailPanel({
  open,
  title,
  status,
  filedAt,
  filedClock = "viewer",
  meta,
  density = "compact",
  onClose,
  closeLabel = "Close",
  recordId,
  children,
  footer,
  returnFocus,
}: Props) {
  const look = LOOKS[density];
  const baseId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const returnFocusRef = useRef(returnFocus);
  useEffect(() => {
    returnFocusRef.current = returnFocus;
  }, [returnFocus]);
  // Each opening is numbered during render, so a panel opened while the last
  // still slides out is a new one that starts fresh, never the leaving one
  // with what was typed before the close (review round 1, L3).
  const [seen, setSeen] = useState({ open, opening: 0 });
  if (seen.open !== open) {
    setSeen({ open, opening: open ? seen.opening + 1 : seen.opening });
  }
  // Its own title id per opening: the leaving panel keeps its title, so a
  // shared id would name the new panel by the old record.
  const titleId = `${baseId}-${seen.opening}`;
  // The open panel. A leaving panel lets go of it only while it still holds
  // it, so the end of its exit never clears the one opened since.
  const setPanel = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    panelRef.current = node;
    return () => {
      if (panelRef.current === node) panelRef.current = null;
    };
  }, []);

  // Closing (or unmounting) hands focus back to whatever opened the panel,
  // or to another sheet still open over it (#5707 review L1), else, once
  // focus has fallen to the body, to the page's `returnFocus` (#5710).
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      // Focus left in a panel that slides out (#5709 M2) leaves it first, as
      // it did when the panel left at once: the leaving panel is inert and
      // can never keep it. Then it goes back to the opener, or to another
      // sheet still open (#5707 review L1); with neither (a re-read dropped
      // the row, or the menu item that opened it is gone) to the page's
      // `returnFocus` (#5710), else it stays on the page body, where a page
      // that catches that (Held conversions' outcome, #5218) still does.
      const active = document.activeElement;
      if (active instanceof HTMLElement && panel?.contains(active)) {
        active.blur();
      }
      handFocusBack(opener);
      // Focus the admin moved to a control on the page stays there. The
      // leaving panel is inert from this same commit, so nothing in it holds
      // focus here or takes it back.
      const now = document.activeElement;
      if (now && now !== document.body && now.isConnected) return;
      returnFocusRef.current?.()?.focus();
    };
  }, [open]);

  // Opening, or switching to another record from the list, moves focus in.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    // A tap in Safari never focuses the row it presses (#5707 S10).
    const focused = document.activeElement;
    const active =
      focused && focused !== document.body ? focused : pressedControl();
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !panel?.contains(active)
    ) {
      openerRef.current = active;
    }
    panel?.focus();
  }, [open, recordId]);

  // Below 768px a modal full-screen sheet with Back (#5707 S10). It must come
  // after the two focus effects above: it takes hold once focus is in.
  const sheet = usePanelSheet(panelRef, open);
  const width = usePanelSheetAllowed() ? PANEL_WIDTH : SIDE_PANEL_WIDTH;

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Closed draws nothing; under the kit's motion the panel leaves first.
  return (
    <KitPresence>
      {open ? (
        <PanelSurface
          key={seen.opening}
          panelRef={setPanel}
          titleId={titleId}
          sheet={sheet}
          width={width}
        >
          {sheet ? <SheetBack onBack={onClose} /> : null}
          <div
            className={`border-ggc-line flex items-start gap-3 border-b px-5 ${look.header}`}
          >
            <div className={`flex min-w-0 flex-auto flex-col ${look.titleGap}`}>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id={titleId}
                  className="text-ggc-section-title m-0 font-bold"
                >
                  {title}
                </h2>
                {status}
              </div>
              {filedAt ? (
                <span className="text-ggc-caption text-ggc-ink-faint">
                  {`Filed ${
                    filedClock === "bangkok"
                      ? formatBangkokDateTimeLine(filedAt)
                      : formatDateTimeLine(filedAt)
                  }`}
                </span>
              ) : null}
              {meta}
            </div>
            {sheet ? null : (
              <IconButton
                label={closeLabel}
                icon="close"
                size={36}
                onClick={onClose}
                bordered={density === "roomy"}
                muted
              />
            )}
          </div>
          <div
            className={`flex min-h-0 flex-auto flex-col overflow-y-auto ${look.body}`}
          >
            {children}
          </div>
          {footer ? (
            <div
              className={`border-ggc-line flex flex-col border-t px-5 py-4 ${look.footer}`}
            >
              {footer}
            </div>
          ) : null}
        </PanelSurface>
      ) : null}
    </KitPresence>
  );
}

/**
 * The panel itself, inside KitPresence. Under the kit's motion it slides and
 * fades from its right edge (below 768px, as the sheet, it rises from the
 * bottom edge), and once let go it is inert and hidden from assistive tech
 * while it leaves, so nothing in it, a field's own focus move included, takes
 * focus or a press any more.
 */
function PanelSurface({
  panelRef,
  titleId,
  sheet,
  width,
  children,
}: {
  panelRef: Ref<HTMLDivElement>;
  titleId: string;
  /** Drawn as the phone sheet now (#5707 S10). */
  sheet: boolean;
  width: string;
  children: ReactNode;
}) {
  const present = useIsPresent();
  const { ready, reduced } = useKitMotion();
  // Which way it moves is read once, as it opens, as Dialog reads its
  // sheet's: from the window's width, not the server's first paint, so a
  // sheet hydrated open by a deep link still leaves as a sheet, and crossing
  // 768px while open keeps the motion it opened with.
  const sheetAllowed = usePanelSheetAllowed();
  const [kind] = useState<SurfaceKind>(() =>
    opensAsPanelSheet(sheetAllowed) ? "sheet-up" : "panel",
  );
  return (
    <m.div
      {...(ready ? surfaceMotionProps(kind, reduced) : {})}
      ref={panelRef}
      role="dialog"
      data-detail-panel=""
      // A kit scroll box: a DataTable inside drops its window-height scroll
      // bound, since the body below already scrolls (#5707 review round 1,
      // L3). The kit Dialog carries the same mark.
      data-scroll-host=""
      aria-labelledby={titleId}
      aria-hidden={present ? undefined : true}
      inert={!present}
      // SHEET_MARK: set as it renders, so a second sheet open in the same
      // commit never makes this one inert (#5707 review L1). A leaving panel
      // drops it at its close, so it is never taken for a sheet still open.
      data-panel-sheet={sheet && present ? "" : undefined}
      tabIndex={-1}
      className={`border-ggc-line bg-ggc-surface shadow-ggc-panel font-ggc text-ggc-body text-ggc-ink absolute top-0 right-0 bottom-0 z-10 flex ${width} max-w-full flex-col border-l tabular-nums outline-none ${ready ? "" : sheet ? CSS_RISE : CSS_SLIDE}`}
    >
      {children}
    </m.div>
  );
}

type SectionProps = {
  /** The section's `card-title`, an `h3`, in sentence case. */
  title: string;
  /** Anything on the right of the title row, e.g. a block-head action. */
  aside?: ReactNode;
  children: ReactNode;
};

/**
 * One body section of the panel, for blocks that do not bring their own title
 * (Progress, the action, Admin notes): a 32px title row 10px above the block.
 * KeyValueList already titles itself.
 */
export function DetailPanelSection({ title, aside, children }: SectionProps) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <h3 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          {title}
        </h3>
        {aside ? <div className="ml-auto">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}
