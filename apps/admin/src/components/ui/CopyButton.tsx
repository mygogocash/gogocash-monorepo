"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";

import { isClassicSkinOn, SKIN_COPY } from "@/redesign/classicSkin";

/** How long the tick shows after a copy, as the kit's IdCopy (#5707). */
export const COPIED_MS = 1500;

/**
 * #9005: production phones show the classic pages, where this icon with 2px
 * padding was an 18px target. With `phoneTarget`, below 768px it is a 44px box
 * on a visible chip (the #5707 standard). It is opt-in because a table row
 * keeps its height: the Withdraw detail Details column stacks up to four copy
 * buttons in an 80px row, and 44px boxes there spill over the rows below. The
 * desktop look is unchanged.
 */
const CLASSIC_PHONE =
  "max-md:min-h-11 max-md:min-w-11 max-md:justify-center max-md:rounded-lg max-md:bg-gray-100 max-md:text-gray-600 dark:max-md:bg-white/[0.06] dark:max-md:text-gray-300";

const DENIED = "Clipboard access denied";

export default function CopyButton({
  value,
  label,
  title,
  iconClassName = "h-3.5 w-3.5",
  phoneTarget = false,
}: {
  value: string | null | undefined;
  /** Optional visible text shown next to the icon (e.g. "Copy full name"). */
  label?: string;
  /** Optional tooltip; defaults to "Copy to clipboard". */
  title?: string;
  /** Tailwind size classes for the icon; defaults to a compact 14px glyph. */
  iconClassName?: string;
  /**
   * #9005: below 768px, draw the classic button as a 44px chip. Only where
   * the row grows with it, as AdminListCard; never in a fixed-height table
   * row.
   */
  phoneTarget?: boolean;
}) {
  const text = value == null ? "" : String(value);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      // An insecure origin or an old browser has no clipboard API. Say so
      // instead of throwing out of the click handler.
      const clipboard =
        typeof navigator === "undefined" ? undefined : navigator.clipboard;
      if (!clipboard?.writeText) {
        toast.error(DENIED, { duration: 1500 });
        return;
      }
      // Called inside the tap itself: iOS Safari allows a clipboard write
      // only while the user gesture is still running.
      let write: Promise<void>;
      try {
        write = clipboard.writeText(text);
      } catch {
        toast.error(DENIED, { duration: 1500 });
        return;
      }
      write.then(
        () => {
          toast.success(`Copied: ${text}`, { duration: 1500 });
          if (!mounted.current) return;
          setCopied(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), COPIED_MS);
        },
        () => toast.error(DENIED, { duration: 1500 }),
      );
    },
    [text],
  );

  // AdminListCard (and any row with a key handler) opens on Enter or Space
  // from anywhere inside it, so a keyboard user pressing this button also
  // opened the row: on the withdraw queue, the payout dialog. Only the keys
  // that press the button stop here; Escape still reaches a dialog or menu.
  const keepActivationKeys = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  }, []);

  if (!text.trim()) return null;

  const name = title ?? (label ? label : "Copy to clipboard");
  const skin = isClassicSkinOn();
  const look = skin
    ? `${SKIN_COPY.base} ${label ? SKIN_COPY.text : SKIN_COPY.icon}`
    : `ml-1.5 inline-flex items-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-700 dark:hover:text-gray-300 ${
        label ? "gap-1 px-1.5 py-0.5 text-xs font-medium" : "p-0.5"
      }${phoneTarget ? ` ${CLASSIC_PHONE}` : ""}`;
  return (
    <button
      type="button"
      onClick={handleCopy}
      onKeyDown={keepActivationKeys}
      title={name}
      // The classic skin names the icon-only button as the kit's copy does;
      // a title alone is not announced by every screen reader.
      aria-label={skin && !label ? name : undefined}
      className={look}
      data-copied={copied ? "true" : "false"}
    >
      {copied ? (
        // The classic icon set's check-line, coloured on the svg itself so no
        // text colour on the button can override it.
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className={`${iconClassName} text-success-600`}
        >
          <path
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.8"
            d="M13.4017 4.35986L6.12166 11.6399L2.59833 8.11657"
          />
        </svg>
      ) : (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
          className={iconClassName}
        >
          <path d="M7 3.5A1.5 1.5 0 0 1 8.5 2h3.879a1.5 1.5 0 0 1 1.06.44l3.122 3.12A1.5 1.5 0 0 1 17 6.622V12.5a1.5 1.5 0 0 1-1.5 1.5h-1v-3.379a3 3 0 0 0-.879-2.121L10.5 5.379A3 3 0 0 0 8.379 4.5H7v-1Z" />
          <path d="M4.5 6A1.5 1.5 0 0 0 3 7.5v9A1.5 1.5 0 0 0 4.5 18h7a1.5 1.5 0 0 0 1.5-1.5v-5.879a1.5 1.5 0 0 0-.44-1.06L9.44 6.439A1.5 1.5 0 0 0 8.378 6H4.5Z" />
        </svg>
      )}
      {label ? <span>{label}</span> : null}
    </button>
  );
}
