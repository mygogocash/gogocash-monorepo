"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";

import { FrameIcon } from "../frame/frameIcons";
import Button, { IconButton } from "./Button";
import KeepFocus from "./KeepFocus";
import { DROP_IN, doneTickClass } from "./interactiveMotion";

/** "Saved", "Export done", or what was saved: "Shopee TH - CPS saved". */
export type ToastMessage = {
  title: string;
  /** One more line: what, by whom, when. "Max cap · admin.ad (you) · 15/10/2026 · 09:30". */
  text?: string;
  /**
   * One text button before Close message that reverses what the message
   * reports: "Undo", as on the Create brand board's toast (Fee.dc.html, board
   * 4C). Pressing it closes the message, then calls `onAction`, so a message
   * `onAction` sets itself is the one shown. Anything else the admin may do
   * next belongs on the page, not here.
   */
  action?: { label: string; onAction: () => void };
};

export type ToastProps = {
  /** The message; null shows nothing. A new object starts the 6 seconds again and is announced again, even when its text is identical. */
  message: ToastMessage | null;
  /** After 6 seconds, or on Close message. The page sets `message` to null. */
  onClose: () => void;
};

// The approved states board: "It closes after 6 seconds or with the close
// button" (BrandsStates.dc.html:1401), as Brands' own toast does.
const TOAST_MS = 6000;

// Client-only, as the legacy modal is: the live region is drawn on the first
// client render, so it exists before any message can arrive.
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/**
 * The Toast card: a short "it worked" message, top right under the frame's
 * top bar, announced through a polite live region that is always in the page
 * and drawn at the body, so a transformed page column does not move it. It
 * closes on its own after 6 seconds or with Close message. The timer pauses
 * while the pointer or focus is inside the message and resumes with the time
 * left. It never takes focus itself.
 */
export default function Toast({ message, onClose }: ToastProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  // The latest onClose, so a parent re-render does not restart the timer.
  const closeRef = useRef(onClose);
  // Time left on the current message, so a pause keeps what is left.
  const left = useRef(TOAST_MS);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // Each new message object gets a new key for its text, so an identical
  // text is drawn as a new node and the live region announces it again. The
  // box and its Close message button stay, so focus inside them stays too.
  const [shown, setShown] = useState({ message, key: 0 });
  let box = shown;
  if (shown.message !== message) {
    box = { message, key: shown.key + 1 };
    setShown(box);
    // With no message the box leaves the page, and it never hears the pointer
    // leave or the focus go, so the next message starts unheld.
    if (!message) {
      setHovered(false);
      setFocused(false);
    }
  }
  const holding = hovered || focused;

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    left.current = TOAST_MS;
  }, [message]);

  useEffect(() => {
    if (!message || holding || left.current <= 0) return;
    const started = Date.now();
    const timer = setTimeout(() => {
      left.current = 0;
      closeRef.current();
    }, left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(0, left.current - (Date.now() - started));
    };
  }, [message, holding]);

  // Close message removes the box with focus on its button: `KeepFocus` then
  // moves focus to the page's main panel, never the body (#5710 round 3).
  const region = (
    <KeepFocus
      role="status"
      // Top right, under the frame's sticky top bar (FrameTopBar.tsx:88).
      className="pointer-events-none fixed top-20 right-6 z-50 flex w-[420px] max-w-[calc(100vw-32px)] flex-col"
    >
      {message ? (
        <div
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (
              !(next instanceof Node) ||
              !event.currentTarget.contains(next)
            ) {
              setFocused(false);
            }
          }}
          className={`rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-dialog font-ggc pointer-events-auto flex items-start gap-3 border py-3.5 pr-2.5 pl-4 ${DROP_IN}`}
        >
          <FrameIcon
            name="check"
            size={20}
            key={`tick-${box.key}`}
            className={`text-ggc-accent mt-0.5 shrink-0${doneTickClass(isAdminDesignMixOn("motion-extras"))}`}
          />
          <span key={box.key} className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-ggc-body text-ggc-ink font-bold">
              {message.title}
            </span>
            {message.text ? (
              <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
                {message.text}
              </span>
            ) : null}
          </span>
          {message.action ? (
            <Button
              variant="text"
              className="shrink-0 underline underline-offset-2"
              onClick={() => {
                const action = message.action;
                onClose();
                action?.onAction();
              }}
            >
              {message.action.label}
            </Button>
          ) : null}
          <IconButton
            label="Close message"
            icon="close"
            size={28}
            onClick={onClose}
          />
        </div>
      ) : null}
    </KeepFocus>
  );

  return mounted ? createPortal(region, document.body) : null;
}
