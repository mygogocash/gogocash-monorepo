"use client";

import { useEffect, useRef } from "react";

import { FrameIcon } from "../frame/frameIcons";
import { IconButton } from "./Button";

/** "Saved", "Export done", or what was saved: "Shopee TH - CPS saved". */
export type ToastMessage = {
  title: string;
  /** One more line: what, by whom, when. "Max cap · admin.ad (you) · 15/10/2026 · 09:30". */
  text?: string;
};

export type ToastProps = {
  /** The message; null shows nothing. A new object starts the 6 seconds again. */
  message: ToastMessage | null;
  /** After 6 seconds, or on Close message. The page sets `message` to null. */
  onClose: () => void;
};

// The approved states board: "It closes after 6 seconds or with the close
// button" (BrandsStates.dc.html:1401), as Brands' own toast does.
const TOAST_MS = 6000;

/**
 * The Toast card: a short "it worked" message, top right under the frame's
 * top bar, announced through a polite live region that is always in the page.
 * It closes on its own after 6 seconds or with Close message, and it never
 * takes focus.
 */
export default function Toast({ message, onClose }: ToastProps) {
  // The latest onClose, so a parent re-render does not restart the timer.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => closeRef.current(), TOAST_MS);
    return () => clearTimeout(timer);
  }, [message]);

  return (
    <div
      role="status"
      // Top right, under the frame's sticky top bar (FrameTopBar.tsx:88).
      className="pointer-events-none fixed top-20 right-6 z-50 flex w-[420px] max-w-[calc(100vw-32px)] flex-col"
    >
      {message ? (
        <div className="rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-dialog font-ggc pointer-events-auto flex items-start gap-3 border py-3.5 pr-2.5 pl-4">
          <FrameIcon
            name="tickCircle"
            size={20}
            strokeWidth={2}
            className="text-ggc-accent mt-0.5 shrink-0"
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-ggc-body text-ggc-ink font-bold">
              {message.title}
            </span>
            {message.text ? (
              <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
                {message.text}
              </span>
            ) : null}
          </span>
          <IconButton
            label="Close message"
            icon="close"
            size={28}
            onClick={onClose}
          />
        </div>
      ) : null}
    </div>
  );
}
