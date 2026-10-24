"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

import type { DateInput } from "@/lib/dateFormat";

import { formatDateTimeLine } from "../format";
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
};

/**
 * The DetailPanel card: the 460px side panel that slides in from the right
 * over a list to show one record, with `shadow-ggc-panel` and no scrim. Place
 * it inside a `relative` container (the main panel). A non-modal dialog named
 * by its title: focus moves in on open and back to the opener on close, and
 * Escape closes it. The slide is off under reduced motion.
 */
export default function DetailPanel({
  open,
  title,
  status,
  filedAt,
  onClose,
  closeLabel = "Close",
  recordId,
  children,
  footer,
}: Props) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  // Closing (or unmounting) hands focus back to whatever opened the panel.
  useEffect(() => {
    if (!open) return;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);

  // Opening, or switching to another record from the list, moves focus in.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !panel?.contains(active)
    ) {
      openerRef.current = active;
    }
    panel?.focus();
  }, [open, recordId]);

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
      tabIndex={-1}
      className="border-ggc-line bg-ggc-surface shadow-ggc-panel font-ggc text-ggc-body text-ggc-ink absolute top-0 right-0 bottom-0 z-10 flex w-[460px] max-w-full flex-col border-l tabular-nums transition-transform duration-200 ease-out outline-none motion-reduce:transition-none starting:translate-x-full"
    >
      <div className="border-ggc-line flex items-start gap-3 border-b px-5 py-4">
        <div className="flex min-w-0 flex-auto flex-col gap-0.5">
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
        </div>
        <IconButton
          label={closeLabel}
          icon="close"
          size={36}
          onClick={onClose}
        />
      </div>
      <div className="flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto px-5 pt-4 pb-6">
        {children}
      </div>
      {footer ? (
        <div className="border-ggc-line flex flex-col gap-2.5 border-t px-5 py-4">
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
