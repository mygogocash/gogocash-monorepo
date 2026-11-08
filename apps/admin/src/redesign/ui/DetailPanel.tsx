"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

import type { DateInput } from "@/lib/dateFormat";

import { formatDateTimeLine } from "../format";
import {
  handFocusBack,
  pressedControl,
  SheetBack,
  usePanelSheet,
  usePanelSheetAllowed,
} from "./DetailPanelSheet";
import { IconButton } from "./Button";

type Props = {
  /** Closed renders nothing, and the list takes the full width. */
  open: boolean;
  /** "Brand · amount": "Shopee TH · 1,290.00 THB". */
  title: string;
  /** The status pill beside the title, e.g. `<StatusPill status="New" />`. */
  status?: ReactNode;
  /** Printed as "Filed 14/10/2026 · 20:41" under the title. */
  filedAt?: DateInput;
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
 */
export default function DetailPanel({
  open,
  title,
  status,
  filedAt,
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
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const returnFocusRef = useRef(returnFocus);
  useEffect(() => {
    returnFocusRef.current = returnFocus;
  }, [returnFocus]);

  // Closing (or unmounting) hands focus back to whatever opened the panel,
  // or to another sheet still open over it (#5707 review L1), else, once
  // focus has fallen to the body, to the page's `returnFocus` (#5710).
  useEffect(() => {
    if (!open) return;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      handFocusBack(opener);
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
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

  if (!open) return null;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-labelledby={titleId}
      // SHEET_MARK: set as it renders, so a second sheet open in the same
      // commit never makes this one inert (#5707 review L1).
      data-panel-sheet={sheet ? "" : undefined}
      tabIndex={-1}
      className={`border-ggc-line bg-ggc-surface shadow-ggc-panel font-ggc text-ggc-body text-ggc-ink absolute top-0 right-0 bottom-0 z-10 flex ${width} duration-ggc-small ease-ggc-enter max-w-full flex-col border-l tabular-nums transition-transform outline-none motion-reduce:transition-none starting:translate-x-full`}
    >
      {sheet ? <SheetBack onBack={onClose} /> : null}
      <div
        className={`border-ggc-line flex items-start gap-3 border-b px-5 ${look.header}`}
      >
        <div className={`flex min-w-0 flex-auto flex-col ${look.titleGap}`}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={titleId} className="text-ggc-section-title m-0 font-bold">
              {title}
            </h2>
            {status}
          </div>
          {filedAt ? (
            <span className="text-ggc-caption text-ggc-ink-faint">
              {`Filed ${formatDateTimeLine(filedAt)}`}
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
    </div>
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
