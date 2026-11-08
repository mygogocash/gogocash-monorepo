"use client";

import { useId, useState, type ChangeEvent, type FocusEvent } from "react";

import { FrameIcon } from "../frame/frameIcons";

/**
 * Password FormField with show/hide. The kit FormField icon is decorative
 * only, so this page-owned control keeps FormField sizes and tokens while
 * the eye button stays interactive.
 *
 * `onChange` also gets the change event and `onBlur` the blur event, so a
 * form can keep the `:user-invalid` sync the classic `InputField` gave it
 * (`useUserInvalid`, #5807 review round 1, L2).
 */
export default function AuthPasswordField({
  label,
  value,
  onChange,
  onBlur,
  autoComplete,
  name,
  id: idProp,
  required,
  placeholder,
  state = "default",
  help,
}: {
  label: string;
  value: string;
  onChange: (value: string, event: ChangeEvent<HTMLInputElement>) => void;
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
  autoComplete?: string;
  name?: string;
  id?: string;
  required?: boolean;
  placeholder?: string;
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
          required={required}
          placeholder={placeholder}
          aria-invalid={state === "invalid" ? true : undefined}
          aria-describedby={helpId}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            onChange(event.target.value, event)
          }
          onBlur={onBlur}
          className={`rounded-ggc-md bg-ggc-field font-ggc text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint focus-visible:outline-ggc-focus box-border h-9 w-full min-w-0 border pr-10 pl-3 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${border}`}
        />
        <button
          type="button"
          onClick={() => setShow((current) => !current)}
          aria-label={show ? "Hide password" : "Show password"}
          className="rounded-ggc-md text-ggc-ink-muted focus-visible:outline-ggc-focus absolute top-1/2 right-2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <FrameIcon name={show ? "eye" : "eyeOff"} size={20} />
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
