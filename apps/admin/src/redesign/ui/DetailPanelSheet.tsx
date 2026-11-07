"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";

import Button from "./Button";

/**
 * The side panel's phone sheet (#5707 S10). Below 768px the DetailPanel is a
 * full-screen sheet: DetailPanelDock fixes its box to the window over the top
 * bar and the dock, the panel takes the window's width, and this file makes
 * it modal and gives it Back. From 768px nothing here applies.
 */

/** The kit's phone line, the DataTable's too: the side panel from 768px. */
const SIDE_PANEL_FROM = "(min-width: 768px)";

function canMatchMedia(): boolean {
  return (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
  );
}

function subscribe(notify: () => void): () => void {
  if (!canMatchMedia()) return () => {};
  const query = window.matchMedia(SIDE_PANEL_FROM);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

const isSheetWidth = () =>
  canMatchMedia() && !window.matchMedia(SIDE_PANEL_FROM).matches;

// The server, and the first paint, draw the side panel, so hydration matches.
const isSheetWidthOnServer = () => false;

/**
 * Everything around the sheet goes inert: at each level from the panel up to
 * the page's root (the frame), every part beside the way up. The body's own
 * parts stay live, so a Dialog or Toast drawn at the body still works over
 * the sheet. A part already inert is left as it was. Returns the undo.
 */
function holdAround(panel: HTMLElement): () => void {
  const madeInert: Element[] = [];
  for (
    let node: Element = panel;
    node.parentElement && node.parentElement !== document.body;
    node = node.parentElement
  ) {
    for (const part of Array.from(node.parentElement.children)) {
      if (part === node || part.hasAttribute("inert")) continue;
      part.setAttribute("inert", "");
      madeInert.push(part);
    }
  }
  panel.setAttribute("aria-modal", "true");
  return () => {
    for (const part of madeInert) part.removeAttribute("inert");
    panel.removeAttribute("aria-modal");
  };
}

/**
 * True below 768px, where the open panel is a modal sheet: the page around it
 * is inert, so focus stays in it, and it is `aria-modal`. Crossing 768px while
 * open takes hold or lets go; taking hold moves focus in when it is outside.
 *
 * Call it after the panel's own focus effects. It takes hold in a passive
 * effect, after the panel has noted the control that opened it and moved
 * focus in. It lets go in a layout effect's cleanup, which runs before the
 * panel's passive cleanup hands focus back: an inert row cannot take focus.
 */
export function usePanelSheet(
  panelRef: RefObject<HTMLElement | null>,
  open: boolean,
): boolean {
  const sheet = useSyncExternalStore(
    subscribe,
    isSheetWidth,
    isSheetWidthOnServer,
  );
  const letGoRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (!open || !sheet) return;
    return () => {
      letGoRef.current?.();
      letGoRef.current = null;
    };
  }, [open, sheet]);

  useEffect(() => {
    if (!open || !sheet) return;
    const panel = panelRef.current;
    if (!panel) return;
    letGoRef.current?.();
    letGoRef.current = holdAround(panel);
    if (!panel.contains(document.activeElement)) panel.focus();
  }, [open, sheet, panelRef]);

  return sheet;
}

/**
 * The control a press landed on in this task, kept until the task ends. A tap
 * in Safari never focuses the button it presses, so a panel opened by one
 * finds no opener in `document.activeElement` and could not hand focus back
 * to the row. A press in an earlier task is gone by then, so a panel opened
 * with no press (a deep link) never takes an old control for its opener.
 */
let pressed: HTMLElement | null = null;

const PRESSABLE = "button, a[href], [role='button'], [tabindex]";

function notePress(event: Event) {
  const target = event.target;
  pressed =
    target instanceof Element ? target.closest<HTMLElement>(PRESSABLE) : null;
  if (pressed) {
    setTimeout(() => {
      pressed = null;
    }, 0);
  }
}

if (typeof document !== "undefined") {
  // Capture, so it is noted before the page's own handler opens the panel.
  document.addEventListener("click", notePress, true);
}

/** The control pressed in this task, when it is still on the page. */
export function pressedControl(): HTMLElement | null {
  return pressed?.isConnected ? pressed : null;
}

/**
 * The sheet's Back, top left above the header, in place of the close icon:
 * a 44px touch target (#5707 standard).
 */
export function SheetBack({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex shrink-0 px-3 pt-2">
      {/* control-ok: phone touch targets of 44px or more (#5707 standard). */}
      <Button
        variant="text"
        icon="arrowLeft"
        className="min-h-11 min-w-11 px-2"
        onClick={onBack}
      >
        Back
      </Button>
    </div>
  );
}
