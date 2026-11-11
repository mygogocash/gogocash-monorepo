"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { FrameIcon } from "../frame/frameIcons";
import Button, { IconButton } from "../ui/Button";

/**
 * Create brand's toast (#3513): Create brand lands on another page (the
 * brand page after Add to <brand>, the Brands list after Create brand), and
 * its toast is shown there. The page that lands mounts `CarriedToast`; it
 * draws nothing until Create brand has set a message, so with the
 * `create-brand` piece off nothing changes.
 *
 * The kit's Toast has no action, and 4C's toast has Undo, so this one draws
 * the kit's tokens and Button itself.
 */
export type CarriedToastMessage = {
  title: string;
  text?: string;
  /** Undo of the join, and the words to show once it is undone. */
  undo?: { run: () => Promise<{ title: string; text?: string }> };
};

let current: CarriedToastMessage | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Create brand: the toast the next page shows. */
export function carryToast(message: CarriedToastMessage | null): void {
  current = message;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => current;
const readServer = () => null;

const TOAST_MS = 10_000;

/** Shows the toast Create brand carried here, once. */
export default function CarriedToast() {
  const message = useSyncExternalStore(subscribe, read, readServer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!message || message.undo || busy) return;
    const timer = setTimeout(() => carryToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [message, busy]);

  if (!message) return null;

  const undo = async () => {
    if (!message.undo) return;
    setBusy(true);
    setError(null);
    try {
      const done = await message.undo.run();
      carryToast({ title: done.title, text: done.text });
    } catch (failure) {
      setError(getApiErrorMessage(failure, "Undo did not finish."));
    } finally {
      setBusy(false);
    }
  };

  // z-50, the kit Toast's layer: the admin layout draws this at the body, so
  // the side panel's phone sheet (z-45) leaves it live; under the sheet its
  // Undo would take Tab while hidden (#5707 review round 2 L3).
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-dialog fixed right-6 bottom-[calc(var(--admin-dock-height,0px)+1.5rem)] z-50 flex w-[420px] max-w-[calc(100vw-32px)] items-start gap-3 border px-4 py-3.5"
    >
      <FrameIcon
        name="tickCircle"
        size={20}
        className="text-ggc-accent mt-0.5 shrink-0"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ggc-body text-ggc-ink font-bold">
          {message.title}
        </span>
        {message.text ? (
          <span className="text-ggc-caption text-ggc-ink-muted">
            {message.text}
          </span>
        ) : null}
        {error ? (
          <span role="alert" className="text-ggc-caption text-ggc-danger">
            {error}
          </span>
        ) : null}
      </span>
      {message.undo ? (
        <Button
          variant="text"
          disabled={busy}
          onClick={() => void undo()}
          className="shrink-0"
        >
          {busy ? "Undoing…" : "Undo"}
        </Button>
      ) : null}
      <IconButton
        label="Close message"
        icon="close"
        size={36}
        onClick={() => carryToast(null)}
      />
    </div>
  );
}
