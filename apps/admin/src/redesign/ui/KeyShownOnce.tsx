"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import Button from "./Button";
import { CopyButton } from "./IdCopy";
import Notice from "./Notice";

export type KeyShownOnceProps = {
  /** The dialog's title: "New test key for MiniPay". */
  title: string;
  /**
   * The key as the server sent it. Read once, when the dialog mounts; later
   * changes are ignored, and after Done nothing can show it again. Mount one
   * dialog per new key: `{newKey ? <KeyShownOnce key={newKey.id} ... /> : null}`.
   */
  secret: string;
  /** One line under the title: "Test key · made 28/10/2026 · 14:05". */
  description?: string;
  /**
   * Called once, after "I copied the key" is ticked and Done (or Escape) is
   * pressed. Drop your own copy of the key here.
   */
  onDone: () => void;
};

const FOCUSABLE = "textarea, input, button, a[href]";
const CHECKBOX = "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer";

// True in the browser and false on the server, so the server never renders
// the key and the portal never mismatches on hydration (the same guard as
// apps/admin/src/components/ui/modal/index.tsx).
const subscribeToNothing = () => () => {};
const inBrowser = () => true;
const onServer = () => false;

/**
 * The KeyShownOnce card: a new key shown one time, in a modal dialog over a
 * dimmed page, with Copy, a warning, and Done, which stays off until "I copied
 * the key" is ticked. Done drops the key from this component's state, so it
 * can never be shown again, not even by a parent that keeps passing it.
 * Portaled to `document.body`, because the page's transition wrapper keeps a
 * transform, which would pin a fixed overlay to the page instead of the
 * screen. Escape is caught first (capture phase) and its default prevented, so
 * a side panel under the dialog stays open; it closes the dialog only after the
 * tick, because closing earlier would throw the key away. Like ConfirmDialog, a
 * press on the dimmed page keeps focus inside, and the dialog scrolls inside
 * itself when the window is short (200% zoom).
 */
export default function KeyShownOnce({
  title,
  secret,
  description,
  onDone,
}: KeyShownOnceProps) {
  const [shown, setShown] = useState<string | null>(secret);
  const [ticked, setTicked] = useState(false);
  const browser = useSyncExternalStore(subscribeToNothing, inBrowser, onServer);
  const open = browser && shown !== null;
  const titleId = useId();
  const warningId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  // The latest onDone, for the Escape listener below.
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });

  function finish() {
    // The key leaves state here: nothing in this component can render it again.
    setShown(null);
    done.current();
  }

  // Opening moves focus to Copy; closing (or unmounting) hands it back to
  // whatever opened the dialog.
  useEffect(() => {
    if (!open) return;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) {
        opener.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // Capture phase plus a prevented default: DetailPanel's own Escape
      // (bubble phase) skips prevented events, so the panel stays open.
      event.preventDefault();
      if (ticked) {
        finish();
        return;
      }
      // Not ticked yet: closing would throw the key away. Point at the tick.
      dialogRef.current
        ?.querySelector<HTMLElement>('input[type="checkbox"]')
        ?.focus();
    }
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, [open, ticked]);

  // Tab and Shift+Tab wrap inside the dialog. From the dialog itself, Tab
  // enters at the near end (ConfirmDialog's trap).
  function onTrapKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const nodes = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
    ).filter((node) => !(node as HTMLButtonElement).disabled);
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

  if (!browser || shown === null) return null;

  return createPortal(
    <div
      // A press on the dimmed page would move focus to the body, from where
      // Tab reaches the page behind. Keep focus where it is (#4454).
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
        aria-describedby={warningId}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
        className="rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full max-w-[520px] flex-col overflow-y-auto outline-none"
      >
        <div className="border-ggc-line flex flex-col gap-1 border-b px-6 py-4">
          <h2
            id={titleId}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            {title}
          </h2>
          {description ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {description}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-3 px-6 py-4">
          <div className="rounded-ggc-lg border-ggc-line bg-ggc-subtle flex items-center gap-3 border p-3">
            <code className="font-ggc-mono text-ggc-id-body text-ggc-ink min-w-0 flex-1 [overflow-wrap:anywhere]">
              {shown}
            </code>
            <CopyButton value={shown} label="Copy the key" withText />
          </div>
          <Notice id={warningId} tone="rule">
            This is the only time this key is shown. Copy it now and keep it
            somewhere safe. If it is lost, make a new key and revoke this one.
          </Notice>
          <label className="flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={ticked}
              onChange={(event) => setTicked(event.target.checked)}
              className={CHECKBOX}
            />
            <span className="text-ggc-body text-ggc-ink">
              I copied the key and kept it somewhere safe.
            </span>
          </label>
        </div>
        <div className="border-ggc-line flex justify-end border-t px-6 py-4">
          <Button disabled={!ticked} onClick={finish}>
            Done
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
