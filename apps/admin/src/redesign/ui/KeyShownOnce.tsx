"use client";

import { useEffect, useId, useRef, useState } from "react";

import Button from "./Button";
import Dialog from "./Dialog";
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

const CHECKBOX = "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer";

/**
 * The KeyShownOnce card: a new key shown one time, in a modal dialog over a
 * dimmed page, with Copy, a warning, and Done, which stays off until "I copied
 * the key" is ticked. Done drops the key from this component's state, so it
 * can never be shown again, not even by a parent that keeps passing it. It is
 * drawn in the kit Dialog, which renders nothing on the server (so the key
 * never reaches server HTML), draws at the body, moves focus to Copy, keeps
 * Tab inside and brings back a focus move behind it (#5309). Escape keeps its
 * own rule here: it closes the dialog only after the tick, because closing
 * earlier would throw the key away; before the tick it points at the tick.
 * Either way the side panel under the dialog stays open.
 */
export default function KeyShownOnce({
  title,
  secret,
  description,
  onDone,
}: KeyShownOnceProps) {
  const [shown, setShown] = useState<string | null>(secret);
  const [ticked, setTicked] = useState(false);
  const warningId = useId();
  const tickRef = useRef<HTMLInputElement>(null);

  // The latest onDone, for Done and Escape.
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });

  function finish() {
    // The key leaves state here: nothing in this component can render it again.
    setShown(null);
    done.current();
  }

  function onEscape() {
    if (ticked) {
      finish();
      return;
    }
    // Not ticked yet: closing would throw the key away. Point at the tick.
    tickRef.current?.focus();
  }

  if (shown === null) return null;

  return (
    <Dialog
      title={title}
      subtitle={description}
      describedBy={warningId}
      onClose={onEscape}
      footer={
        <Button disabled={!ticked} onClick={finish}>
          Done
        </Button>
      }
    >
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
          ref={tickRef}
          type="checkbox"
          checked={ticked}
          onChange={(event) => setTicked(event.target.checked)}
          className={CHECKBOX}
        />
        <span className="text-ggc-body text-ggc-ink">
          I copied the key and kept it somewhere safe.
        </span>
      </label>
    </Dialog>
  );
}
