"use client";

import { useEffect, useState } from "react";

/**
 * How far the visible viewport must shrink below its tallest to be a keyboard:
 * more than a browser's toolbar moves as it slides (about 60 to 90px), less
 * than a phone keyboard in landscape (about 170px).
 */
const KEYBOARD_MIN_PX = 150;

/** Input types a phone answers with a picker or nothing, never a keyboard. */
const NO_KEYBOARD_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** A control the on-screen keyboard opens for. */
function takesTyping(node: EventTarget | null): boolean {
  if (node instanceof HTMLTextAreaElement) return !node.readOnly;
  if (node instanceof HTMLInputElement) {
    return !node.readOnly && !NO_KEYBOARD_TYPES.has(node.type);
  }
  return node instanceof HTMLElement && node.isContentEditable;
}

/**
 * True while the on-screen keyboard is open (#5707): a control that takes
 * typing has focus and the visible viewport has shrunk well below the tallest
 * it has been at this width. Focus alone is not enough: a desktop window and a
 * phone whose keyboard was closed with Android's Back keep the field focused.
 * The height is read in screen pixels (height times scale), so a pinch zoom is
 * not a keyboard. A browser without `visualViewport` counts focus alone.
 */
export function useOnScreenKeyboard(): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const viewport = window.visualViewport;
    let typing = takesTyping(document.activeElement);
    // The tallest viewport seen per window width: turning the phone starts a
    // new measure instead of comparing portrait with landscape.
    const tallest = new Map<number, number>();

    const update = () => {
      if (!viewport) {
        setOpen(typing);
        return;
      }
      const width = window.innerWidth;
      const height = viewport.height * viewport.scale;
      const top = Math.max(tallest.get(width) ?? 0, height);
      tallest.set(width, top);
      setOpen(typing && top - height > KEYBOARD_MIN_PX);
    };
    const onFocusIn = (event: FocusEvent) => {
      typing = takesTyping(event.target);
      update();
    };
    // Where focus goes next; null when it leaves for the page body.
    const onFocusOut = (event: FocusEvent) => {
      typing = takesTyping(event.relatedTarget);
      update();
    };

    update();
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    viewport?.addEventListener("resize", update);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      viewport?.removeEventListener("resize", update);
    };
  }, []);

  return open;
}
