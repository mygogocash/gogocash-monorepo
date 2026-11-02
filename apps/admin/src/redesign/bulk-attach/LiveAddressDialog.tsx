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

import Button, { IconButton } from "../ui/Button";
import KeyValueList from "../ui/KeyValueList";
import type { LiveAddress } from "./bulkAttachModel";

export type LiveAddressDialogProps = {
  open: boolean;
  /** The live shop addresses the file would change, from the dry run. */
  addresses: readonly LiveAddress[];
  /**
   * Names the result for the tick's state: "Link 42 brands and update 8
   * rates". Empty with the tick off when nothing else in the file is saved,
   * and with it on until the tick-on dry run answers.
   */
  labelFor: (changeAddresses: boolean) => string;
  /**
   * The dry run asked again with the tick on (`tickedOutcome`): still
   * running, why it failed, and the rows the tick would skip ("" for none).
   */
  check: { pending: boolean; error: string | null; note: string };
  /** Asks the tick-on dry run again after it failed. */
  onCheckAgain: () => void;
  /** Under the tick, what happens with it off (`liveTickCaption`). */
  caption: string;
  busy?: boolean;
  /** The server's refusal, shown as it came, above the buttons. */
  error?: string | null;
  /** Called with the tick: true changes the live addresses too. */
  onConfirm: (changeAddresses: boolean) => void;
  /** Cancel, Close or Escape. */
  onCancel: () => void;
};

const FOCUSABLE = "textarea, input, button, a[href]";
const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";

// Client-only, as ConfirmDialog is: the server draws nothing here.
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/**
 * Board 1B: live shop addresses would change. ConfirmDialog's look and
 * behaviour (focus in on open, Tab stays inside, Escape cancels, focus back
 * to the opener), with the list of addresses and a tick that is off by
 * default and optional: off links the brands and keeps the old addresses.
 * ConfirmDialog's own tick only unlocks its button, so it cannot carry this.
 */
export default function LiveAddressDialog(props: LiveAddressDialogProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  if (!props.open || !mounted) return null;
  // Mounted only while open, so every opening starts with the tick off.
  return createPortal(<OpenLiveAddressDialog {...props} />, document.body);
}

function OpenLiveAddressDialog({
  addresses,
  labelFor,
  check,
  onCheckAgain,
  caption,
  busy = false,
  error,
  onConfirm,
  onCancel,
}: LiveAddressDialogProps) {
  const titleId = useId();
  const textId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [changeAddresses, setChangeAddresses] = useState(false);

  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialogRef.current?.querySelector<HTMLElement>("input")?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  useEffect(() => {
    if (busy) dialogRef.current?.focus();
  }, [busy]);

  // Capture phase, as ConfirmDialog: runs before the page's own handlers.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!busy) onCancel();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onCancel]);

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

  const count = addresses.length;
  // With the tick on, the button waits for the server's own count: its
  // label stays empty until the tick-on dry run answers.
  const checking = changeAddresses && check.pending;
  const checkFailed = changeAddresses && !check.pending && check.error !== null;
  const label = labelFor(changeAddresses);
  const blocked = busy || label === "";
  const confirmText = checking
    ? "Checking the addresses…"
    : checkFailed
      ? "Could not check the addresses"
      : label || "Nothing to apply";
  // "too" only when the apply saves something else beside the addresses.
  const too = labelFor(false) === "" ? "" : " too";
  const these =
    count === 1 ? "this shop address" : `these ${count} shop addresses`;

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
        aria-describedby={textId}
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
        className="rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full max-w-[600px] flex-col overflow-y-auto outline-none"
      >
        <div className="border-ggc-line flex items-start gap-3 border-b px-6 py-4">
          <div className="flex min-w-0 flex-auto flex-col gap-1">
            <h2
              id={titleId}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              {`${count} live shop ${count === 1 ? "address" : "addresses"} would change`}
            </h2>
            <p id={textId} className="text-ggc-body text-ggc-ink-muted m-0">
              These brands are live; members may have their shop page saved.
            </p>
          </div>
          <IconButton
            label="Close"
            icon="close"
            size={36}
            disabled={busy}
            onClick={onCancel}
          />
        </div>
        <div className="flex flex-col gap-3 px-6 py-4">
          <KeyValueList
            labelWidth={140}
            parts={[
              {
                items: addresses.map((address) => ({
                  label: address.name,
                  value: `${address.from} → ${address.to}`,
                  mono: true,
                })),
              },
            ]}
          />
          <label className="flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={changeAddresses}
              disabled={busy}
              onChange={(event) => setChangeAddresses(event.target.checked)}
              className={CHECKBOX}
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-ggc-body text-ggc-ink">
                {`Change ${these}${too}`}
              </span>
              <span className="text-ggc-caption text-ggc-ink-muted">
                {caption}
              </span>
              {check.note ? (
                <span className="text-ggc-caption text-ggc-warning">
                  {check.note}
                </span>
              ) : null}
            </span>
          </label>
          {checkFailed ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-ggc-body text-ggc-danger m-0">
                {`Could not check what the tick changes. ${check.error}`}
              </p>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => {
                  // This button goes while the check runs: focus waits on the tick.
                  dialogRef.current
                    ?.querySelector<HTMLElement>("input")
                    ?.focus();
                  onCheckAgain();
                }}
              >
                Check again
              </Button>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {error}
            </p>
          ) : null}
        </div>
        <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={blocked}
            onClick={() => {
              if (!blocked) onConfirm(changeAddresses);
            }}
          >
            {confirmText}
          </Button>
        </div>
      </div>
    </div>
  );
}
