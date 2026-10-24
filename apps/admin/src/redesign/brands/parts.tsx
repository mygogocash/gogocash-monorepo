"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

import { FrameIcon } from "../frame/frameIcons";
import { IconButton } from "../ui/Button";

/**
 * Small pieces the Brands pages share: a section heading row, the red error
 * line, the on/off switch, the saved toast and the confirm dialog. The kit has
 * none of these yet; they stay here until a second page needs them.
 */

/** A section's `card-title`, its one-line rule, and its buttons on the right. */
export function SectionHead({
  id,
  title,
  description,
  chip,
  actions,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  /** A count or note in a chip after the title: "6 programs". */
  chip?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id={id}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            {title}
          </h2>
          {chip ? (
            <span className="rounded-ggc-pill bg-ggc-subtle text-ggc-caption text-ggc-ink-muted px-2 py-0.5 tabular-nums">
              {chip}
            </span>
          ) : null}
        </div>
        {description ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/** What went wrong, in the API's words. Red, announced, never a notice. */
export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-ggc-body text-ggc-danger m-0">
      {children}
    </p>
  );
}

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/** An on/off switch with "Yes" or "No" beside it, named by `label`. */
export function Switch({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`rounded-ggc-pill relative inline-flex h-6 w-10 shrink-0 items-center border-0 p-0.5 disabled:cursor-not-allowed ${
          checked ? "bg-ggc-accent" : "bg-ggc-line-strong"
        } ${FOCUS}`}
      >
        <span
          aria-hidden="true"
          className={`rounded-ggc-pill bg-ggc-surface block h-5 w-5 ${
            checked ? "translate-x-4" : "translate-x-0"
          }`}
        />
      </button>
      <span aria-hidden="true" className="text-ggc-body text-ggc-ink">
        {checked ? "Yes" : "No"}
      </span>
    </span>
  );
}

export type ToastMessage = { title: string; text?: string };

const TOAST_MS = 6000;

/**
 * The Brands states board's "saved" toast: bottom right, a green tick, what
 * was saved and by whom. It closes after 6 seconds or with its close button.
 */
export function Toast({
  toast,
  onClose,
}: {
  toast: ToastMessage | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(onClose, TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast, onClose]);
  if (!toast) return null;
  return (
    <div
      role="status"
      className="rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-dialog fixed right-6 bottom-6 z-40 flex w-[420px] max-w-[calc(100vw-32px)] items-start gap-3 border px-4 py-3.5"
    >
      <FrameIcon
        name="tickCircle"
        size={20}
        className="text-ggc-accent mt-0.5 shrink-0"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ggc-body text-ggc-ink font-bold">
          {toast.title}
        </span>
        {toast.text ? (
          <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
            {toast.text}
          </span>
        ) : null}
      </span>
      <IconButton label="Close" icon="close" size={28} onClick={onClose} />
    </div>
  );
}

/**
 * A centred confirm dialog over a dimmed page: a title, the body, then the
 * buttons. Escape and the close button call `onClose`; the first button in
 * the footer takes focus when it opens.
 */
export function Dialog({
  title,
  children,
  footer,
  onClose,
}: {
  title: string;
  children: ReactNode;
  footer: ReactNode;
  onClose: () => void;
}) {
  const titleId = useId();
  const footerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    footerRef.current?.querySelector("button")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-[color-mix(in_srgb,var(--color-ggc-ink)_40%,transparent)] px-4 pt-24">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog flex w-[520px] max-w-full flex-col"
      >
        <div className="border-ggc-line flex items-start gap-3 border-b px-6 py-4">
          <h2
            id={titleId}
            className="text-ggc-card-title text-ggc-ink m-0 flex-1 font-bold"
          >
            {title}
          </h2>
          <IconButton label="Close" icon="close" size={32} onClick={onClose} />
        </div>
        <div className="text-ggc-body text-ggc-ink flex flex-col gap-3 px-6 py-4">
          {children}
        </div>
        <div
          ref={footerRef}
          className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4"
        >
          {footer}
        </div>
      </div>
    </div>
  );
}
