"use client";

import {
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { IconButton } from "../ui/Button";

type Props = {
  /** The pop-up's name, its `h2`: "Edit tier: GoGoPass Plus". */
  title: string;
  /** One line under the title in `ink-muted`. */
  subtitle?: ReactNode;
  /** 640px for the tier form (board 1B), 520px for a short message (board 1D). */
  width: 520 | 640;
  /** A save is running: Escape and Close do nothing, focus rests on the pop-up. */
  busy?: boolean;
  /** The close icon's name and tooltip; another name when the footer has its own Close. */
  closeLabel?: string;
  onClose: () => void;
  children: ReactNode;
  /** The buttons, right-aligned under a hairline. */
  footer: ReactNode;
};

const WIDTH = { 520: "max-w-[520px]", 640: "max-w-[640px]" } as const;
const FOCUSABLE = "textarea, input, select, button, a[href]";
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/**
 * Boards 1B and 1D: a pop-up over a dimmed page. Focus moves to the first
 * control on open, Tab stays inside, Escape closes before the page behind
 * sees it, and focus goes back to the opener on close. Drawn at the body.
 *
 * The shell is page code until the kit has a general Dialog (#5210, which
 * also moves TermsDialog and BestRateDialog there); every control inside it
 * is a kit part.
 */
export default function PopUp(props: Props) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  if (!mounted) return null;
  return createPortal(<OpenPopUp {...props} />, document.body);
}

function OpenPopUp({
  title,
  subtitle,
  width,
  busy = false,
  closeLabel = "Close",
  onClose,
  children,
  footer,
}: Props) {
  const titleId = useId();
  // The subtitle is the pop-up's description: a screen reader hears why
  // (board 1D's 409 words), as the kit ConfirmDialog does.
  const subtitleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const dialog = dialogRef.current;
    // The first field, else the first button after the close button.
    const first =
      dialog?.querySelector<HTMLElement>("input, textarea, select") ??
      dialog?.querySelectorAll<HTMLElement>("button")[1] ??
      dialog;
    first?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  // A running save turns its button off; keep focus inside the pop-up.
  useEffect(() => {
    if (busy) dialogRef.current?.focus();
  }, [busy]);

  // Capture phase: runs before the side panel's own Escape behind the pop-up.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onClose();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onClose]);

  function onTrapKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const nodes = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
    ).filter(
      (node) =>
        !(node as HTMLButtonElement).disabled && !node.closest("[inert]"),
    );
    if (nodes.length === 0) {
      event.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const onDialog = document.activeElement === dialogRef.current;
    if (event.shiftKey && (onDialog || document.activeElement === first)) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (onDialog || document.activeElement === last)
    ) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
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
        aria-describedby={subtitle ? subtitleId : undefined}
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
        className={`rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full ${WIDTH[width]} flex-col outline-none`}
      >
        <div className="border-ggc-line flex items-start gap-3 border-b px-6 py-4">
          <div className="flex min-w-0 flex-auto flex-col gap-0.5">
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
          <IconButton
            label={closeLabel}
            icon="close"
            size={36}
            onClick={onClose}
            disabled={busy}
            muted
          />
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 py-4">
          {children}
        </div>
        <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
          {footer}
        </div>
      </div>
    </div>
  );
}
