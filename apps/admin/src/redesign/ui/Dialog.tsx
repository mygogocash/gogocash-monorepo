"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import { createPortal } from "react-dom";

import { IconButton } from "./Button";
import { useKitMotion } from "./MotionRoot";
import { surfaceMotionProps, type SurfaceKind } from "./motionTokens";
import { escapeOwnedWithin } from "./ownsEscape";

/** The widths the boards draw: 520 for a question or a short form, up to 760 for side-by-side content. */
export type DialogWidth = 520 | 560 | 600 | 640 | 760;

export type DialogProps = {
  /** The dialog's name, its `h2`, in sentence case: "Edit tier: GoGoPass Plus". */
  title: string;
  /** One line under the title in `ink-muted`. It describes the dialog unless `describedBy` names another part. */
  subtitle?: ReactNode;
  /** The id of the part that says what the dialog is about: ConfirmDialog's consequence, KeyShownOnce's warning. */
  describedBy?: string;
  /** The most it is wide, in px. Default 520. A sheet ignores it. */
  width?: DialogWidth;
  /**
   * "sheet" is the frame's section sheet (#5707): below 768px a bottom sheet
   * the window's width, clear of the home bar, with a 44px close icon; from
   * 768px a full-height side sheet at the start edge. A press that starts and
   * ends on its scrim closes it, never while busy. Default "center", the
   * centred dialog. "palette" is the frame's command palette (#5796): below
   * 640px the whole window, clear of the notch and the home bar, with a 44px
   * close icon; from 640px a centred box 12% down the window, at most 560px
   * tall. Its body fills what the head leaves, so a list inside scrolls under
   * a head that stays put. A press beside it closes it, as for a sheet.
   */
  placement?: "center" | "sheet" | "palette";
  /** Draws a close icon in the head with this name and tooltip ("Close"). Leave it out when a footer button closes the dialog. */
  closeLabel?: string;
  /** An action is running: Escape and the close icon do nothing, and focus rests on the dialog. Tab keeps it there, even past a control the page leaves on (a copy button). */
  busy?: boolean;
  /** Escape and the close icon, never while busy. The page closes the dialog by unmounting it. */
  onClose: () => void;
  /**
   * Where focus goes on close when the opener has left the page or cannot take
   * focus, or nothing had focus as the dialog opened: a row's More button for
   * a dialog opened from its menu, else the page's main panel through
   * `focusablePage` (#5710, WCAG 2.4.3). The Dialog takes no focus of its own
   * past this: a page that places focus itself once the dialog has closed
   * (only while focus is on the body) runs its effects after the Dialog's
   * close, so a fallback here would take that move from it (#5710 review M1).
   */
  returnFocus?: () => HTMLElement | null;
  /**
   * Asked on close, before the opener: a part it names that is on the page and
   * takes focus gets focus instead of the opener. The frame's sheet names the
   * page when a link in it was followed, since the page changes under it
   * (#5707). With null, the opener and then `returnFocus` as usual.
   */
  closeFocus?: () => HTMLElement | null;
  /** The part that takes focus on open instead of the body's first control: Terms' text box under its language switch. With none, or one that cannot take focus, the first control does. */
  initialFocus?: () => HTMLElement | null;
  /** The body, its parts 12px apart. */
  children: ReactNode;
  /** The buttons, right-aligned under a hairline. */
  footer?: ReactNode;
};

const WIDTH: Record<DialogWidth, string> = {
  520: "max-w-[520px]",
  560: "max-w-[560px]",
  600: "max-w-[600px]",
  640: "max-w-[640px]",
  760: "max-w-[760px]",
};

/** The scrim and the dialog's shape for each placement; the rest is shared. */
const PLACEMENT = {
  center: {
    scrim: "items-center justify-center p-4",
    box: "rounded-ggc-2xl max-h-full",
    body: "",
  },
  sheet: {
    // Under the mock-mode banner's inset, as the page body is (0 on a real API).
    scrim:
      "items-end justify-center pt-[var(--app-top-inset,0px)] md:items-stretch md:justify-start",
    box: "rounded-t-ggc-2xl max-h-[85dvh] pb-[env(safe-area-inset-bottom,0px)] md:h-full md:max-h-none md:w-80 md:rounded-none md:pb-0",
    // The body is the scroll box; the head and any footer stay put.
    body: "min-h-0 overflow-y-auto",
  },
  palette: {
    // Under the mock-mode banner's inset at every width (0 on a real API).
    scrim:
      "items-stretch justify-center pt-[var(--app-top-inset,0px)] sm:items-start sm:p-4 sm:pt-[calc(var(--app-top-inset,0px)+12dvh)]",
    box: "h-full pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] sm:h-auto sm:max-h-[min(560px,76dvh)] sm:rounded-ggc-2xl sm:pt-0 sm:pb-0",
    // The body takes what the head leaves; the list inside is the scroll box.
    body: "min-h-0 flex-1",
  },
} as const;

/** A press on the scrim puts these away, as a menu is put away. */
const CLOSES_ON_SCRIM: ReadonlySet<NonNullable<DialogProps["placement"]>> =
  new Set(["sheet", "palette"]);

/** The close icon's touch target per placement: 44px where a finger presses it. */
const CLOSE_TARGET: Record<NonNullable<DialogProps["placement"]>, string> = {
  center: "",
  sheet: "min-h-11 min-w-11",
  palette: "max-sm:min-h-11 max-sm:min-w-11",
};

/**
 * What can take focus inside the dialog, before the ones Tab skips are
 * dropped: form controls and links, the summary that opens a details, an
 * editing host, an iframe, a media player with controls, and any part with a
 * tabindex (a scroll box that holds no control, as SideBySideCompare's).
 */
const CONTROLS =
  "a[href], button, input, select, textarea, summary, [contenteditable], iframe, audio[controls], video[controls], [tabindex]";

/** The kinds CONTROLS takes in by element alone; any of them is a stop. */
const NATIVE_CONTROLS =
  "a[href], button, input, select, textarea, iframe, audio[controls], video[controls]";

// Client-only, as the legacy modal is: the server draws nothing here, and the
// first client render draws the dialog.
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/**
 * The open dialogs, oldest first. Only the last one, the top one, keeps focus
 * and hears Tab and Escape, so a dialog opened over another never fights it.
 */
const openDialogs: HTMLElement[] = [];

function isTop(dialog: HTMLElement): boolean {
  return openDialogs[openDialogs.length - 1] === dialog;
}

/**
 * Off, as the browser sees it: a form control with `disabled`, or one inside a
 * `<fieldset disabled>` and outside that fieldset's first legend. A link, or a
 * part with a tabindex, is never off.
 */
function isOff(node: HTMLElement): boolean {
  if (!("disabled" in node)) return false;
  if (node.disabled) return true;
  for (
    let fieldset = node.parentElement?.closest("fieldset");
    fieldset;
    fieldset = fieldset.parentElement?.closest("fieldset")
  ) {
    const legend = fieldset.querySelector(":scope > legend");
    if (fieldset.disabled && !legend?.contains(node)) return true;
  }
  return false;
}

/**
 * Drawn: not under `hidden` or `display: none`, and not `visibility: hidden`.
 * A browser without checkVisibility (Safari before 17.4) counts every control
 * as drawn.
 */
function isDrawn(node: HTMLElement): boolean {
  return (
    node.checkVisibility?.({
      visibilityProperty: true,
      checkVisibilityCSS: true,
    }) ?? true
  );
}

/**
 * A stop of its own, as the browser sees it. A summary is one only as the
 * first in its details, the one that opens it; a contenteditable part only as
 * an editing host, not set to "false" and not inside another one. A tabindex
 * makes either a stop all the same (its value is judged with the rest).
 */
function isStop(node: HTMLElement): boolean {
  if (node.matches(NATIVE_CONTROLS) || node.hasAttribute("tabindex")) {
    return true;
  }
  if (node.localName === "summary") {
    const details = node.parentElement;
    return (
      details?.localName === "details" &&
      details.querySelector(":scope > summary") === node
    );
  }
  return node.isContentEditable && !node.parentElement?.isContentEditable;
}

/** The radio group a control is in, by its name; null for any other control. */
function radioGroup(node: Element): string | null {
  return node instanceof HTMLInputElement &&
    node.type === "radio" &&
    node.name !== ""
    ? node.name
    : null;
}

/**
 * The stops Tab can land on, in page order: on, drawn, not inert, not taken
 * out of the tab order. As in the browser, a radio group with a ticked radio
 * is one stop, that radio.
 */
function controlsIn(dialog: HTMLElement): HTMLElement[] {
  const controls = Array.from(
    dialog.querySelectorAll<HTMLElement>(CONTROLS),
  ).filter(
    (node) =>
      isStop(node) &&
      !isOff(node) &&
      node.closest("[inert]") === null &&
      !(node instanceof HTMLInputElement && node.type === "hidden") &&
      !(Number(node.getAttribute("tabindex") ?? "0") < 0) &&
      isDrawn(node),
  );
  const ticked = new Set(
    controls
      .filter((node) => (node as HTMLInputElement).checked)
      .map(radioGroup),
  );
  return controls.filter((node) => {
    const group = radioGroup(node);
    return (
      group === null || !ticked.has(group) || (node as HTMLInputElement).checked
    );
  });
}

/**
 * The Dialog card: the kit's one modal shell, over a dimmed page. ConfirmDialog,
 * KeyShownOnce and the page pop-ups (Best rate, Terms, a tier, a plan, live
 * shop addresses, who owns an account) are drawn in it. Focus moves to the part
 * `initialFocus` names, else the first control of the body (else the footer,
 * else the dialog itself) on open. Tab and Shift+Tab wrap inside onto every
 * stop the browser keeps (a details' summary, an editing host, an iframe or a
 * media player too), past controls that are off (in a `<fieldset disabled>`
 * too), hidden or inert, and a radio group is one stop. Escape closes before
 * the page sees it, so a side panel behind stays open, but never while busy.
 * While busy, focus rests on the dialog and Tab keeps it there. A focus move
 * behind it (Cmd/Ctrl+K to the search box, a script) comes back to the control
 * that had it (#5309). On close, focus goes to the part `closeFocus` names,
 * else back to the opener, or to `returnFocus` when the opener has gone
 * (#5710); past that the page places it. A
 * dialog drawn anew while open (a new key) keeps
 * the opener of the one it replaces. With a dialog open over another, only the
 * top one does these things. It is drawn at the body, so a transformed page
 * column cannot pull the scrim down. Mount it while it is open: everything
 * inside starts fresh on each opening.
 *
 * Motion (#5709 M2): inside the frame's MotionRoot, once motion has loaded,
 * the scrim fades in and the dialog grows from 98% to 100% on the kit spring;
 * a sheet rises on a phone and slides in from its start edge from 768px. With
 * reduced motion, only the scrim fades. Focus moves in on the first frame,
 * never after the motion. A page that draws the dialog in KitPresence (or an
 * AnimatePresence), as ConfirmDialog, KeyShownOnce and the ProofPhoto viewer
 * do themselves, gets the exit too (key each opening, so one opened while
 * the last still leaves starts fresh): the moment it is let go, the dialog
 * hands focus back, stops hearing Tab and Escape and turns inert and hidden
 * from assistive tech, so nothing, a money answer included, waits for it to
 * fade.
 */
export default function Dialog(props: DialogProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  if (!mounted) return null;
  return createPortal(<OpenDialog {...props} />, document.body);
}

function OpenDialog({
  title,
  subtitle,
  describedBy,
  width = 520,
  placement = "center",
  closeLabel,
  busy = false,
  onClose,
  returnFocus,
  closeFocus,
  initialFocus,
  children,
  footer,
}: DialogProps) {
  const titleId = useId();
  const subtitleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  // False once an AnimatePresence around the dialog has let it go and it is
  // leaving; always true without one.
  const present = useIsPresent();
  const { ready, reduced } = useKitMotion();
  // A sheet rises on a phone; from 768px it is a side sheet at the start
  // edge, so it slides in from there. Read once, as it opens.
  const [boxKind] = useState<SurfaceKind>(() =>
    placement !== "sheet"
      ? "dialog"
      : window.matchMedia?.("(min-width: 768px)").matches
        ? "sheet-side"
        : "sheet-up",
  );
  // The latest props, for the listeners that are set up once on open.
  const latest = useRef({
    busy,
    onClose,
    returnFocus,
    closeFocus,
    initialFocus,
  });
  useLayoutEffect(() => {
    latest.current = { busy, onClose, returnFocus, closeFocus, initialFocus };
  });
  // A sheet's scrim closes it only on a press that starts and ends there: a
  // drag from a page's name inside that is let go beside it ends in a click
  // on the scrim too, their nearest common ancestor (#5707 review L6).
  const pressOnScrim = useRef(false);
  // What had focus when the dialog opened, read on its first render: by the
  // time the effect below runs, a field with autoFocus, or a part that
  // focuses itself as it mounts, has already taken focus inside.
  const [firstOpener] = useState(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body
      ? active
      : null;
  });

  // Opening makes this the top dialog, starts the key and focus listeners and
  // moves focus in. Closing stops them, then hands focus back: on unmount, or
  // as an AnimatePresence lets the dialog go, before its exit plays.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !present) return;
    // A dialog drawn anew while open (a new key) first renders while focus is
    // still in the dialog it replaces, so it reads a part of that dialog, which
    // has left the page since. That dialog's cleanup ran before this effect and
    // handed focus back to its own opener: what has focus now is the opener.
    const active = document.activeElement;
    const opener = firstOpener?.isConnected
      ? firstOpener
      : active instanceof HTMLElement && active !== document.body
        ? active
        : null;
    openDialogs.push(dialog);
    /** Where a focus move behind the dialog comes back to. */
    let lastInside: HTMLElement = dialog;

    function onFocusIn(event: FocusEvent) {
      if (!dialog?.isConnected || !isTop(dialog)) return;
      const target = event.target;
      if (target instanceof Node && dialog.contains(target)) {
        if (target instanceof HTMLElement) lastInside = target;
        return;
      }
      // Focus moved behind the dialog (Cmd/Ctrl+K to the search box, a
      // script): bring it back to the control that had it, else the dialog.
      if (lastInside.isConnected && dialog.contains(lastInside)) {
        lastInside.focus();
      }
      if (!dialog.contains(document.activeElement)) dialog.focus();
    }

    // Tab and Shift+Tab: the browser moves focus between controls inside, and
    // this wraps it past either end. From the dialog itself or from outside
    // it, focus enters at the near end. With no control on, focus rests on the
    // dialog itself.
    function onTab(event: KeyboardEvent, inside: HTMLElement) {
      const controls = controlsIn(inside);
      const first = controls[0];
      const last = controls[controls.length - 1];
      const focused = document.activeElement;
      if (!first || !last) {
        event.preventDefault();
        inside.focus();
        return;
      }
      if (!focused || focused === inside || !inside.contains(focused)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      // Tab from a radio leaves its whole group, so the rest of the group is
      // not ahead of it.
      const group = radioGroup(focused);
      const ahead = event.shiftKey
        ? Node.DOCUMENT_POSITION_PRECEDING
        : Node.DOCUMENT_POSITION_FOLLOWING;
      if (
        !controls.some(
          (node) =>
            (group === null || radioGroup(node) !== group) &&
            (focused.compareDocumentPosition(node) & ahead) !== 0,
        )
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }

    // Capture phase: this runs before the page's own handlers, such as a side
    // panel's Escape behind the dialog, and the prevented default keeps them
    // shut. An open part inside the dialog that closes on Escape (marked with
    // `data-owns-escape`, `ownsEscape.ts`) takes that Escape; the next one is
    // the dialog's.
    function onKeyDown(event: KeyboardEvent) {
      if (!dialog || !isTop(dialog)) return;
      if (event.key === "Tab") {
        // While busy, focus rests on the dialog: nothing in it can be pressed
        // by keyboard until the action ends, not even a control left on.
        if (latest.current.busy) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        onTab(event, dialog);
        return;
      }
      if (event.key !== "Escape") return;
      if (escapeOwnedWithin(event.target, dialog)) return;
      event.preventDefault();
      if (!latest.current.busy) latest.current.onClose();
    }

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("keydown", onKeyDown, true);
    // The part the page names, else the body's first control, else the
    // footer's; the head's close icon is reached by Tab. With none on, or one
    // that cannot take focus, the dialog itself.
    const chosen = latest.current.initialFocus?.();
    chosen?.focus();
    if (!chosen || document.activeElement !== chosen) {
      controlsIn(dialog)
        .find((node) => !headRef.current?.contains(node))
        ?.focus();
    }
    if (!dialog.contains(document.activeElement)) dialog.focus();

    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("keydown", onKeyDown, true);
      const index = openDialogs.indexOf(dialog);
      if (index !== -1) openDialogs.splice(index, 1);
      // The part the page names for this close, when it takes focus (a part
      // that has left the page does not).
      const instead = latest.current.closeFocus?.();
      if (instead) {
        instead.focus();
        if (document.activeElement === instead) return;
      }
      // Back to the opener; when it has gone or is off, the page's fallback.
      if (opener?.isConnected) opener.focus();
      if (document.activeElement !== opener) {
        latest.current.returnFocus?.()?.focus();
      }
      // With none of them taking it, focus left in a dialog that fades out
      // (#5709 M2) drops to the page body at once, as it did when the dialog
      // left at once, so a page that catches that still does.
      const active = document.activeElement;
      if (active instanceof HTMLElement && dialog.contains(active)) {
        active.blur();
      }
      // Nothing past this. This cleanup runs before the page's own effects
      // of the same update, and pages that place focus themselves once a
      // dialog closes do so only while focus is on the body: a fallback
      // here would take that move from them (#5710 review M1). A page whose
      // opener can leave names its fallback in `returnFocus`.
    };
  }, [firstOpener, present]);

  // A running action turns its controls off, and a browser then drops focus
  // from the one that had it to the page body, outside the dialog. Focus rests
  // on the dialog itself instead.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (busy && present && dialog?.isConnected && isTop(dialog)) {
      dialog.focus();
    }
  }, [busy, present]);

  return (
    <m.div
      {...(ready ? surfaceMotionProps("scrim", reduced) : {})}
      // Leaving: nothing in it takes focus or a press, and it is gone for
      // assistive tech, while it fades.
      inert={!present}
      aria-hidden={present ? undefined : true}
      // A press on the dimmed page would move focus to the page body, from
      // where Tab reaches the page behind. Keep focus where it is.
      onMouseDown={(event) => {
        pressOnScrim.current = event.target === event.currentTarget;
        if (pressOnScrim.current) event.preventDefault();
      }}
      onMouseUp={(event) => {
        if (event.target !== event.currentTarget) pressOnScrim.current = false;
      }}
      // A sheet (#5707) and the palette (#5796) are menus, so a press beside
      // them puts them away.
      onClick={(event) => {
        const onScrim =
          pressOnScrim.current && event.target === event.currentTarget;
        pressOnScrim.current = false;
        if (CLOSES_ON_SCRIM.has(placement) && onScrim && !latest.current.busy) {
          latest.current.onClose();
        }
      }}
      className={`bg-ggc-scrim/55 fixed inset-0 z-50 flex ${PLACEMENT[placement].scrim}`}
    >
      <m.div
        {...(ready ? surfaceMotionProps(boxKind, reduced) : {})}
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy ?? (subtitle ? subtitleId : undefined)}
        aria-busy={busy || undefined}
        tabIndex={-1}
        // A kit scroll box, as DetailPanel is: a DataTable inside (the
        // referral receipt's) drops its window-height scroll bound, so the
        // dialog's own scroll is the only one (#5707 review round 2, L1).
        data-scroll-host=""
        className={`${PLACEMENT[placement].box} bg-ggc-surface shadow-ggc-dialog font-ggc flex w-full ${placement === "sheet" ? "" : WIDTH[width]} flex-col overflow-y-auto outline-none`}
      >
        <div
          ref={headRef}
          className="border-ggc-line flex items-start gap-3 border-b px-6 py-4"
        >
          <div className="flex min-w-0 flex-auto flex-col gap-1">
            <h2
              id={titleId}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              {title}
            </h2>
            {subtitle ? (
              <p
                id={subtitleId}
                className="text-ggc-body text-ggc-ink-muted m-0"
              >
                {subtitle}
              </p>
            ) : null}
          </div>
          {closeLabel ? (
            <IconButton
              label={closeLabel}
              icon="close"
              size={36}
              disabled={busy}
              onClick={onClose}
              className={CLOSE_TARGET[placement] || undefined}
            />
          ) : null}
        </div>
        {/* A sheet scrolls its body only, so its title and Close stay in view
            however many pages it holds (More holds 56; review round 2 L1). */}
        <div
          className={`flex flex-col gap-3 px-6 py-4 ${PLACEMENT[placement].body}`}
        >
          {children}
        </div>
        {footer ? (
          <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
            {footer}
          </div>
        ) : null}
      </m.div>
    </m.div>
  );
}
