"use client";

import { useEffect, useRef, useState } from "react";

import { FrameIcon } from "../frame/frameIcons";

/** How long the tick stays after a copy. */
export const COPIED_MS = 1500;

type CopyState = "idle" | "copied" | "failed";

// The 24px pull-up margin is off below 768px, so the 44px box (#5707) does not
// sit on the next line.
const COPY_SIZE = {
  24: "-my-1 h-6 w-6 max-md:my-0",
  28: "h-7 w-7",
  36: "h-9 w-9",
} as const;

type CopyButtonProps = {
  /** The exact text that goes on the clipboard. */
  value: string;
  /** Both `aria-label` and `title`: "Copy order ID 1234567890120001". */
  label: string;
  /**
   * 24 is the table size (`margin: -4px 0`, so a 16px ID line stays 16px);
   * 28 is the detail-list size at the row end; 36 is the kit's control size,
   * for the error kit's Ref row (#5710 E2), beside 36px buttons. Below 768px
   * every size is a 44px touch target (#5707); from 768px the look is
   * unchanged.
   */
  size?: 24 | 28 | 36;
  /** The id of the element whose text describes the button (`aria-describedby`). */
  describedBy?: string;
  /**
   * The Withdraw panel's boxed "Copy" beside the amount to send: 32px, line
   * border, the icon then the word in 13px; 44px tall below 768px (#5707).
   * `size` does not apply.
   */
  withText?: boolean;
};

/**
 * The copy button after an ID (IdCopy and MemberCell cards): transparent,
 * `radius-sm`, a 14px `ink-muted` copy icon. The card draws no copied state;
 * this one swaps the icon for a tick for 1.5s and announces "Copied", so a
 * click is never silent.
 */
export function CopyButton({
  value,
  label,
  size = 24,
  withText = false,
  describedBy,
}: CopyButtonProps) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const settle = (next: CopyState) => {
    setState(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), COPIED_MS);
  };

  const onCopy = async () => {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      settle("copied");
    } catch {
      settle("failed");
    }
  };

  const look = withText
    ? // control-ok: the guide's 32px small button; a 44px touch target below 768px (#5707).
      "h-8 gap-1.5 rounded-ggc-md border border-ggc-line bg-ggc-surface-raised px-3 text-ggc-control-sm text-ggc-ink max-md:min-h-11"
    : `rounded-ggc-sm border-0 bg-transparent p-0 text-ggc-ink-muted ${COPY_SIZE[size]} max-md:min-h-11 max-md:min-w-11`;
  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-describedby={describedBy}
        title={label}
        onClick={onCopy}
        className={`font-ggc focus-visible:outline-ggc-focus inline-flex shrink-0 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 ${look}`}
      >
        <FrameIcon
          name={state === "copied" ? "check" : "copy"}
          size={14}
          strokeWidth={2}
        />
        {withText ? "Copy" : null}
      </button>
      <span role="status" className="sr-only">
        {state === "copied" ? "Copied" : state === "failed" ? "Not copied" : ""}
      </span>
    </>
  );
}

type IdCopyProps = {
  /** The ID as stored, no spaces. */
  id: string;
  /** The copy button's name, e.g. "Copy order ID 1234567890120001". */
  copyLabel: string;
  /** `id` (12px) under a name in a table; `id-body` (14px) inline in text. */
  size?: "id" | "id-body";
};

/**
 * The IdCopy card: a mono ID with its copy button 2px after it. The table
 * size never wraps. Detail-list rows with a copy button at the row end are
 * KeyValueList items with `mono` and `copyLabel`.
 */
export default function IdCopy({ id, copyLabel, size = "id" }: IdCopyProps) {
  const text =
    size === "id"
      ? "text-ggc-id text-ggc-ink-muted whitespace-nowrap"
      : "text-ggc-id-body text-ggc-ink [overflow-wrap:anywhere]";
  return (
    <span className="flex max-w-full items-center gap-0.5">
      <span className={`font-ggc-mono ${text}`}>{id}</span>
      <CopyButton value={id} label={copyLabel} size={size === "id" ? 24 : 28} />
    </span>
  );
}
