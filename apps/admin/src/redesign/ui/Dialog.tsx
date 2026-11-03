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
import { createPortal } from "react-dom";

import { IconButton } from "./Button";

/** The widths the boards draw: 520 for a question or a short form, up to 760 for side-by-side content. */
export type DialogWidth = 520 | 560 | 600 | 640 | 760;

export type DialogProps = {
  /** The dialog's name, its `h2`, in sentence case: "Edit tier: GoGoPass Plus". */
  title: string;
  /** One line under the title in `ink-muted`. It describes the dialog unless `describedBy` names another part. */
  subtitle?: ReactNode;
  /** The id of the part that says what the dialog is about: ConfirmDialog's consequence, KeyShownOnce's warning. */
  describedBy?: string;
  /** The most it is wide, in px. Default 520. */
  width?: DialogWidth;
  /** Draws a close icon in the head with this name and tooltip ("Close"). Leave it out when a footer button closes the dialog. */
  closeLabel?: string;
  /** An action is running: Escape and the close icon do nothing, and focus rests on the dialog while its controls are off. */
  busy?: boolean;
  /** Escape and the close icon, never while busy. The page closes the dialog by unmounting it. */
  onClose: () => void;
  /** Where focus goes on close when the opener has left the page or cannot take focus, or nothing had focus as the dialog opened. */
  returnFocus?: () => HTMLElement | null;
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

/** What can take focus inside the dialog, before the off and inert ones are dropped. */
const CONTROLS = "a[href], button, input, select, textarea, [tabindex]";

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

/** The controls Tab can land on, in page order: not off, not inert, not taken out of the tab order. */
function controlsIn(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(CONTROLS)).filter(
    (node) =>
      !(node as HTMLButtonElement).disabled &&
      node.closest("[inert]") === null &&
      !(node instanceof HTMLInputElement && node.type === "hidden") &&
      !(Number(node.getAttribute("tabindex") ?? "0") < 0),
  );
}

/**
 * The Dialog card: the kit's one modal shell, over a dimmed page. ConfirmDialog
 * and KeyShownOnce are drawn in it, and a page puts its form inside. Focus moves
 * to the first control of the body (else the footer, else the dialog itself) on
 * open. Tab and Shift+Tab wrap inside, past controls that are off or inert.
 * Escape closes before the page sees it, so a side panel behind stays open, but
 * never while busy. While busy, focus rests on the dialog. A focus move behind
 * it (Cmd/Ctrl+K to the search box, a script) comes back to the control that
 * had it (#5309). On close, focus goes back to the opener, or to `returnFocus`
 * when the opener has gone. With a dialog open over another, only the top one
 * does these things. It is drawn at the body, so a transformed page column
 * cannot pull the scrim down. Mount it while it is open: everything inside
 * starts fresh on each opening.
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
  closeLabel,
  busy = false,
  onClose,
  returnFocus,
  children,
  footer,
}: DialogProps) {
  const titleId = useId();
  const subtitleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  // The latest props, for the listeners that are set up once on open.
  const latest = useRef({ busy, onClose, returnFocus });
  useLayoutEffect(() => {
    latest.current = { busy, onClose, returnFocus };
  });
  // What had focus when the dialog opened, read on its first render: by the
  // time the effect below runs, a field with autoFocus, or a part that
  // focuses itself as it mounts, has already taken focus inside.
  const [opener] = useState(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body
      ? active
      : null;
  });

  // Opening makes this the top dialog, starts the key and focus listeners and
  // moves focus in. Closing stops them, then hands focus back.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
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
    // it, focus enters at the near end. With no control on, it stays put.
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
      const ahead = event.shiftKey
        ? Node.DOCUMENT_POSITION_PRECEDING
        : Node.DOCUMENT_POSITION_FOLLOWING;
      if (
        !controls.some(
          (node) => (focused.compareDocumentPosition(node) & ahead) !== 0,
        )
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }

    // Capture phase: this runs before the page's own handlers, such as a side
    // panel's Escape behind the dialog, and the prevented default keeps them
    // shut.
    function onKeyDown(event: KeyboardEvent) {
      if (!dialog || !isTop(dialog)) return;
      if (event.key === "Tab") {
        onTab(event, dialog);
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!latest.current.busy) latest.current.onClose();
    }

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("keydown", onKeyDown, true);
    // The body's first control, else the footer's; the head's close icon is
    // reached by Tab. With none on, or one that cannot take focus, the dialog.
    controlsIn(dialog)
      .find((node) => !headRef.current?.contains(node))
      ?.focus();
    if (!dialog.contains(document.activeElement)) dialog.focus();

    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("keydown", onKeyDown, true);
      const index = openDialogs.indexOf(dialog);
      if (index !== -1) openDialogs.splice(index, 1);
      // Back to the opener; when it has gone or is off, the page's fallback.
      if (opener?.isConnected) opener.focus();
      if (document.activeElement !== opener) {
        latest.current.returnFocus?.()?.focus();
      }
    };
  }, [opener]);

  // A running action turns its controls off, and a browser then drops focus
  // from the one that had it to the page body, outside the dialog. Focus rests
  // on the dialog itself instead.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (busy && dialog?.isConnected && isTop(dialog)) dialog.focus();
  }, [busy]);

  return (
    <div
      // A press on the dimmed page would move focus to the page body, from
      // where Tab reaches the page behind. Keep focus where it is.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
      className="bg-ggc-ink/55 fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy ?? (subtitle ? subtitleId : undefined)}
        aria-busy={busy || undefined}
        tabIndex={-1}
        className={`rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full ${WIDTH[width]} flex-col overflow-y-auto outline-none`}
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
            />
          ) : null}
        </div>
        <div className="flex flex-col gap-3 px-6 py-4">{children}</div>
        {footer ? (
          <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
