"use client";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

import Button from "./Button";

/**
 * The side panel's phone sheet (#5707 S10). Below 768px the DetailPanel is a
 * full-screen sheet: DetailPanelDock fixes its box to the window over the top
 * bar and the dock, the panel takes the window's width, and this file makes
 * it modal and gives it Back. From 768px nothing here applies.
 */

const SheetAllowed = createContext(true);

/**
 * Inside it no panel turns into the phone sheet. DetailPanelDock wraps a page
 * drawn outside the frame in it: the classic layout's page column keeps a
 * transform, which traps a window-fixed box in the column (#5707 review L3).
 */
export function NoPanelSheet({ children }: { children: ReactNode }) {
  return (
    <SheetAllowed.Provider value={false}>{children}</SheetAllowed.Provider>
  );
}

/**
 * False inside NoPanelSheet: the panel keeps its 440px side-panel box at
 * every width there, as it was before the sheet (#5707 review round 2 L2).
 */
export function usePanelSheetAllowed(): boolean {
  return useContext(SheetAllowed);
}

/**
 * Marks an open panel drawn as the sheet. DetailPanel sets it as it renders
 * (`data-panel-sheet`), so every sheet open in one commit carries it before
 * any of them takes hold.
 */
const SHEET_MARK = "data-panel-sheet";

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
 * Whether a panel opening now is the sheet, read straight from the window
 * (a panel hydrating open on a phone reads true, though its first paint is
 * the side panel), for what is decided once as it opens: its motion (#5709
 * M2). Pass `usePanelSheetAllowed()`.
 */
export function opensAsPanelSheet(allowed: boolean): boolean {
  return allowed && isSheetWidth();
}

/** How many sheets hold each part they made inert; at 0 it is live again. */
const holds = new WeakMap<Element, number>();

const holdsASheet = (part: Element) =>
  part.hasAttribute(SHEET_MARK) || part.querySelector(`[${SHEET_MARK}]`);

/**
 * Everything around the sheet goes inert: at each level from the panel up to
 * the page's root (the frame), every part beside the way up. The body's own
 * parts stay live, so a Dialog or Toast drawn at the body still works over
 * the sheet. A part the page made inert itself is left as it was. Another
 * open sheet stays live, so two never lock each other out, and a part both
 * hold stays inert until the last lets go (#5707 review L1). Returns the undo.
 */
function holdAround(panel: HTMLElement): () => void {
  const held: Element[] = [];
  for (
    let node: Element = panel;
    node.parentElement && node.parentElement !== document.body;
    node = node.parentElement
  ) {
    for (const part of Array.from(node.parentElement.children)) {
      if (part === node || holdsASheet(part)) continue;
      const count = holds.get(part) ?? 0;
      if (count === 0 && part.hasAttribute("inert")) continue;
      if (count === 0) part.setAttribute("inert", "");
      holds.set(part, count + 1);
      held.push(part);
    }
  }
  panel.setAttribute("aria-modal", "true");
  return () => {
    for (const part of held) {
      const count = (holds.get(part) ?? 1) - 1;
      if (count > 0) {
        holds.set(part, count);
      } else {
        holds.delete(part);
        part.removeAttribute("inert");
      }
    }
    panel.removeAttribute("aria-modal");
  };
}

const focusIsLost = () =>
  document.activeElement === null || document.activeElement === document.body;

/**
 * Hands focus back to the control that opened a panel as it closes. When it
 * cannot take focus (gone, or inert under another sheet still open), focus
 * goes to that sheet rather than the page's body (#5707 review L1).
 */
export function handFocusBack(opener: HTMLElement | null) {
  if (opener?.isConnected) opener.focus();
  if (!focusIsLost()) return;
  document.querySelector<HTMLElement>(`[${SHEET_MARK}]`)?.focus();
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
 * Inside NoPanelSheet it is always false.
 */
export function usePanelSheet(
  panelRef: RefObject<HTMLElement | null>,
  open: boolean,
): boolean {
  const allowed = usePanelSheetAllowed();
  const sheetWidth = useSyncExternalStore(
    subscribe,
    isSheetWidth,
    isSheetWidthOnServer,
  );
  const sheet = allowed && sheetWidth;
  const letGoRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (!open || !sheet) return;
    return () => {
      letGoRef.current?.();
      letGoRef.current = null;
      // Widened past 768px with focus on Back: Back is gone by now, so focus
      // sits on the page's body while the panel is still open, so focus it.
      // On close the panel is gone too, or inert while it leaves with the
      // kit's motion (#5709 M2), so it takes no focus, and its own cleanup
      // hands focus back.
      const panel = panelRef.current;
      if (panel?.isConnected && focusIsLost()) panel.focus();
    };
  }, [open, sheet, panelRef]);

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
 * a 44px touch target (#5707 standard). Named "Back to the list", so a screen
 * reader tells it from a panel step's own "Back" (Withdraw's confirm step),
 * with the visible word first for voice control (#5707 review L4).
 */
export function SheetBack({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex shrink-0 px-3 pt-2">
      {/* control-ok: phone touch targets of 44px or more (#5707 standard). */}
      <Button
        variant="text"
        icon="arrowLeft"
        className="min-h-11 min-w-11 px-2"
        aria-label="Back to the list"
        onClick={onBack}
      >
        Back
      </Button>
    </div>
  );
}
