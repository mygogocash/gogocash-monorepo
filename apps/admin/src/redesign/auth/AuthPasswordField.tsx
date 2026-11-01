"use client";

import { useId, useState, type ChangeEvent } from "react";

/**
 * Password FormField with show/hide. The kit FormField icon is decorative
 * only, so this page-owned control keeps FormField sizes and tokens while
 * the eye button stays interactive.
 */
export default function AuthPasswordField({
  label,
  value,
  onChange,
  autoComplete,
  name,
  id: idProp,
  state = "default",
  help,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  name?: string;
  id?: string;
  state?: "default" | "invalid";
  help?: string;
}) {
  const autoId = useId();
  const id = idProp ?? autoId;
  const helpId = help ? `${id}-help` : undefined;
  const [show, setShow] = useState(false);

  const border =
    state === "invalid"
      ? "border-ggc-danger ring-1 ring-ggc-danger"
      : "border-ggc-line-strong";

  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-left">
      <label
        htmlFor={id}
        className="font-ggc text-ggc-body text-ggc-ink font-medium"
      >
        {label}
      </label>
      <span className="relative flex">
        <input
          id={id}
          name={name}
          type={show ? "text" : "password"}
          value={value}
          autoComplete={autoComplete}
          aria-invalid={state === "invalid" ? true : undefined}
          aria-describedby={helpId}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            onChange(event.target.value)
          }
          className={`rounded-ggc-md bg-ggc-field font-ggc text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint focus-visible:outline-ggc-focus box-border h-9 w-full min-w-0 border pr-10 pl-3 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${border}`}
        />
        <button
          type="button"
          onClick={() => setShow((current) => !current)}
          aria-label={show ? "Hide password" : "Show password"}
          className="rounded-ggc-md text-ggc-ink-muted focus-visible:outline-ggc-focus absolute top-1/2 right-2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <EyeIcon open={show} />
        </button>
      </span>
      {helpId ? (
        <span
          id={helpId}
          className={`font-ggc text-ggc-caption ${
            state === "invalid" ? "text-ggc-danger" : "text-ggc-ink-muted"
          }`}
        >
          {help}
        </span>
      ) : null}
    </div>
  );
}

function EyeIcon({ open }: { open: boolean }) {
  return open ? (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path
        d="M2.5 10s2.75-5 7.5-5 7.5 5 7.5 5-2.75 5-7.5 5-7.5-5-7.5-5z"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle
        cx="10"
        cy="10"
        r="2.25"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  ) : (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path
        d="M2.5 10s2.75-5 7.5-5 7.5 5 7.5 5-2.75 5-7.5 5-7.5-5-7.5-5z"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M4 4l12 12"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
