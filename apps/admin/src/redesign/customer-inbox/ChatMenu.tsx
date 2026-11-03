"use client";

import { ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE } from "@gogocash/contracts";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { IconButton } from "../ui/Button";

export type ChatMenuAction =
  "unread" | "follow" | "unfollow" | "mute" | "unmute" | "block" | "unblock";

type Item = {
  action: ChatMenuAction;
  label: string;
  /** A caption under the words. */
  note?: string;
  /** Drawn, but it cannot be picked: the note says why. */
  off?: boolean;
  danger?: boolean;
};

type Props = {
  name: string;
  following: boolean;
  alertsMuted: boolean;
  blocked: boolean;
  /** In-app chats only (THREAD_BLOCK_FORBIDDEN on LINE and Messenger). */
  canBlock: boolean;
  /**
   * A change is running: the button stays focusable but cannot open, and an
   * open menu's items cannot be picked.
   */
  busy: boolean;
  onPick: (action: ChatMenuAction) => void;
};

const ITEM =
  "font-ggc text-ggc-body focus-visible:outline-ggc-focus flex w-full flex-col items-start gap-0.5 border-0 bg-transparent px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px]";

/**
 * The chat's More menu (board 1B): Mark as unread, Mark as following, Mute
 * alerts (the member can still write) and Block. Chats never close, so there
 * is no Close (owner, 24 Oct). Alerts have no end date on the server, so the
 * board's 1, 7 and 30 days are one item. Escape closes it and focus goes back
 * to the More button; so does picking an item.
 */
export default function ChatMenu({
  name,
  following,
  alertsMuted,
  blocked,
  canBlock,
  busy,
  onPick,
}: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const items: Item[][] = [
    [
      { action: "unread", label: "Mark as unread" },
      following
        ? { action: "unfollow", label: "Stop following" }
        : { action: "follow", label: "Mark as following" },
    ],
    [
      alertsMuted
        ? {
            action: "unmute",
            label: `Turn alerts back on for ${name}`,
          }
        : {
            action: "mute",
            label: `Mute alerts for ${name}`,
            note: "They can still write; no alerts",
          },
    ],
    [
      blocked
        ? { action: "unblock", label: `Unblock ${name}` }
        : canBlock
          ? { action: "block", label: `Block ${name}…`, danger: true }
          : {
              action: "block",
              label: `Block ${name}…`,
              note: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
              off: true,
            },
    ],
  ];

  useEffect(() => {
    if (!open) return;
    menuRef.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
      ?.focus();
    const onPointer = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Up and Down move through every item, one drawn off too: it takes focus,
  // so a screen reader reads why it is off (review r4, L4). Tab leaves.
  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      setOpen(false);
      if (event.shiftKey) {
        event.preventDefault();
        buttonRef.current?.focus();
      }
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const nodes = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]',
      ) ?? [],
    );
    if (nodes.length === 0) return;
    const at = nodes.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    nodes[(at + step + nodes.length) % nodes.length]?.focus();
  }

  return (
    <div ref={wrapRef} className="relative">
      <IconButton
        ref={buttonRef}
        label="More: mark as unread, following, mute, block"
        icon="more"
        size={36}
        bordered
        strokeWidth={2.5}
        aria-haspopup="menu"
        aria-expanded={open}
        // Not `disabled`: focus comes back here after each change, and a
        // disabled button would drop it to the page.
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) setOpen((current) => !current);
        }}
      />
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`More for ${name}`}
          onKeyDown={onMenuKeyDown}
          className="border-ggc-line bg-ggc-surface-raised rounded-ggc-md shadow-ggc-panel absolute top-10 right-0 z-20 flex w-[260px] flex-col border py-1"
        >
          {items.map((group, index) => (
            <div
              key={group.map((item) => item.action).join("-")}
              role="group"
              className={index > 0 ? "border-ggc-line border-t pt-1" : ""}
            >
              {group.map((item) => (
                <button
                  key={item.action}
                  type="button"
                  role="menuitem"
                  // Never `disabled`: an item drawn off keeps focus, so its
                  // note is read out, and a press does nothing (review r4,
                  // L4). A change that started while the menu was open
                  // (opening the chat marks it read) holds every item until
                  // it is answered; focus stays put (review r2, L2).
                  aria-disabled={item.off || busy || undefined}
                  onClick={() => {
                    if (busy || item.off) return;
                    setOpen(false);
                    buttonRef.current?.focus();
                    onPick(item.action);
                  }}
                  className={`${ITEM} ${
                    item.off || busy
                      ? "text-ggc-ink-disabled cursor-not-allowed"
                      : item.danger
                        ? "text-ggc-danger hover:bg-ggc-subtle font-medium"
                        : "text-ggc-ink hover:bg-ggc-subtle font-medium"
                  }`}
                >
                  <span>{item.label}</span>
                  {item.note ? (
                    <span className="text-ggc-caption text-ggc-ink-faint font-normal">
                      {item.note}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
