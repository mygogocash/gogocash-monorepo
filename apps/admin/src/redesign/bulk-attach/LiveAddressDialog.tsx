"use client";

import { useRef, useState } from "react";

import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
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

const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";

/**
 * Board 1B: live shop addresses would change. Drawn in the kit Dialog, 600px
 * wide (#5210), which holds ConfirmDialog's rules (focus moves to the tick on
 * open, Tab stays inside, Escape cancels, focus rests on the pop-up while the
 * apply runs, focus back to the opener), with the list of addresses and a
 * tick that is off by default and optional: off links the brands and keeps
 * the old addresses. ConfirmDialog's own tick only unlocks its button, so it
 * cannot carry this.
 */
export default function LiveAddressDialog(props: LiveAddressDialogProps) {
  if (!props.open) return null;
  // Mounted only while open, so every opening starts with the tick off.
  return <OpenLiveAddressDialog {...props} />;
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
  const tickRef = useRef<HTMLInputElement>(null);
  const [changeAddresses, setChangeAddresses] = useState(false);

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
    <Dialog
      title={`${count} live shop ${count === 1 ? "address" : "addresses"} would change`}
      subtitle="These brands are live; members may have their shop page saved."
      width={600}
      closeLabel="Close"
      busy={busy}
      onClose={onCancel}
      footer={
        <>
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
        </>
      }
    >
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
          ref={tickRef}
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
          <span className="text-ggc-caption text-ggc-ink-muted">{caption}</span>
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
              tickRef.current?.focus();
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
    </Dialog>
  );
}
