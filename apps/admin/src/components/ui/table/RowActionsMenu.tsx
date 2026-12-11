"use client";

import Link from "next/link";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { SUPPORT_BUTTON_CLASS } from "@/components/ui/button/SupportButton";
import {
  classicSkinScope,
  isClassicSkinOn,
  SKIN_MENU_ITEM,
} from "@/redesign/classicSkin";

/**
 * The row menu every admin table uses.
 *
 * Ten tables each grew their own copy of this, and every copy made the same
 * mistake: the menu was absolutely positioned inside the table's side-scrolling
 * box. A box that scrolls on one axis clips the other, so each was one short
 * list away from a menu cut off at the table's edge — which is how the quest
 * list shipped, showing one and a half items.
 *
 * So the menu is portalled to <body> and positioned from the trigger's own
 * rectangle. That is the whole reason this component exists; a table can no
 * longer get it wrong by copying the wrong neighbour.
 *
 * Because it is `position: fixed`, it would drift away from its row on any
 * scroll or resize. It closes on both rather than trying to follow, which is
 * also what an operator expects from a menu they have scrolled away from.
 *
 * The click stops here. Half the tables that host this menu also make the whole
 * row clickable — withdraw, users, coupons, conversions, offers, categories —
 * so the menu lives inside a handler that means something else: on the withdraw
 * queue that handler opens the payout modal, and pressing Actions opened the
 * modal AND the menu at once, with the portalled menu, at a z-index above every
 * modal layer, left floating over the dimmed backdrop. Guarding here rather
 * than in each host is what stops the seventh table reintroducing it.
 */

export type RowAction = {
  /** Stable identity for the list. */
  key: string;
  label: React.ReactNode;
  /** Runs on choose. Ignored when `href` is set. */
  onSelect?: () => void;
  /** Makes the item a real link, so it can be opened in a new tab. */
  href?: string;
  /** For links that leave admin. `_blank` also gets a safe `rel`. */
  target?: string;
  disabled?: boolean;
  /** Destructive actions read red, the way they did in each hand-rolled copy. */
  tone?: "default" | "destructive";
  /** Left out entirely — not shown greyed. */
  hidden?: boolean;
  title?: string;
};

const ITEM_BASE =
  "text-head-sm block w-full px-3 py-2 text-left transition-colors";
const ITEM_TONE = {
  default:
    "text-gray-800 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700",
  destructive:
    "text-red-600 hover:bg-gray-100 dark:text-red-500 dark:hover:bg-gray-700",
} as const;
const ITEM_DISABLED = "cursor-not-allowed text-gray-400 dark:text-gray-600";

export default function RowActionsMenu({
  actions,
  label = "Actions",
  disabled = false,
  buttonClassName,
  menuLabel,
}: {
  actions: readonly RowAction[];
  /** Trigger text. Defaults to "Actions". */
  label?: string;
  disabled?: boolean;
  /** Overrides the trigger's classes when a table needs a different size. */
  buttonClassName?: string;
  /** Accessible name for the menu itself, when "Actions" is ambiguous. */
  menuLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(
    null,
  );
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setAnchor(null);
    };
    const handleClick = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t))
        return;
      close();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("click", handleClick, true);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("click", handleClick, true);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const visible = actions.filter((a) => !a.hidden);
  // A trigger that opens an empty box is worse than no trigger.
  if (visible.length === 0) return null;

  return (
    <div
      ref={triggerRef}
      className="relative inline-block text-left"
      /*
       * Guarded on the ROOT, not on the trigger. The portal below is declared
       * inside this element, so React routes a menu-ITEM click up this same
       * tree — a trigger-only guard would fix the press and leave the choose
       * firing the row handler underneath. The document-level outside-click
       * listener is registered in the CAPTURE phase (see the effect above), so
       * it still runs before this stops anything, and keyboard activation of
       * the trigger dispatches a click too, so Enter and Space are covered by
       * the same guard.
       */
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={(e) => {
          if (open) {
            setOpen(false);
            setAnchor(null);
            return;
          }
          const r = e.currentTarget.getBoundingClientRect();
          setAnchor({ top: r.bottom + 4, right: window.innerWidth - r.right });
          setOpen(true);
        }}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`${buttonClassName ?? SUPPORT_BUTTON_CLASS} gap-1 disabled:cursor-not-allowed disabled:opacity-50`}
      >
        {label}
        <svg
          className="h-4 w-4 shrink-0 text-gray-600 dark:text-gray-400"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M19 9l-7 7-7-7"
          />
        </svg>
      </button>

      {open &&
        anchor &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={menuLabel ?? label}
            // Outside the frame's content area, so the menu carries the
            // classic skin's scope itself (src/redesign/classicSkin.ts).
            {...classicSkinScope()}
            style={{
              position: "fixed",
              top: anchor.top,
              right: anchor.right,
              zIndex: 100002,
            }}
            className="min-w-[11rem] rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-600 dark:bg-gray-900"
          >
            {visible.map((action) => {
              const tone = (isClassicSkinOn() ? SKIN_MENU_ITEM : ITEM_TONE)[
                action.tone ?? "default"
              ];
              const className = `${ITEM_BASE} ${
                action.disabled ? ITEM_DISABLED : tone
              }`;

              if (action.href && !action.disabled) {
                return (
                  <Link
                    key={action.key}
                    role="menuitem"
                    href={action.href}
                    target={action.target}
                    rel={
                      action.target === "_blank"
                        ? "noopener noreferrer"
                        : undefined
                    }
                    title={action.title}
                    className={className}
                    onClick={() => {
                      setOpen(false);
                      setAnchor(null);
                    }}
                  >
                    {action.label}
                  </Link>
                );
              }

              return (
                <button
                  key={action.key}
                  type="button"
                  role="menuitem"
                  title={action.title}
                  aria-disabled={action.disabled || undefined}
                  className={className}
                  onClick={() => {
                    if (action.disabled) return;
                    action.onSelect?.();
                    setOpen(false);
                    setAnchor(null);
                  }}
                >
                  {action.label}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}
