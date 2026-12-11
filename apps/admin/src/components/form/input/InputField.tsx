"use client";

import React, { FC, useState } from "react";
import { isUserInvalid } from "@/lib/userInvalidAria";
import { isClassicSkinOn, SKIN_FOCUS } from "@/redesign/classicSkin";

interface InputProps {
  type?: "text" | "number" | "email" | "password" | "date" | "time" | string;
  id?: string;
  name?: string;
  placeholder?: string;
  defaultValue?: string | number;
  value?: string | number;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onFocus?: (e: React.FocusEvent<HTMLInputElement>) => void;
  onBlur?: (e: React.FocusEvent<HTMLInputElement>) => void;
  className?: string;
  min?: string;
  max?: string;
  step?: string | number;
  /** Native character cap; mirrors the server's own limit. */
  maxLength?: number;
  required?: boolean;
  disabled?: boolean;
  success?: boolean;
  error?: boolean;
  hint?: string; // Optional hint text
  enterKeyHint?: React.HTMLAttributes<HTMLInputElement>["enterKeyHint"];
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  autoComplete?: string;
  accept?: string;
  /** Accessible name when there's no visible <label> (e.g. placeholder-as-title). */
  ariaLabel?: string;
  /** Native tooltip / title attribute. */
  title?: string;
  /** BCP-47 lang hint; e.g. "en-GB" renders a 24-hour time input. */
  lang?: string;
}

const Input: FC<InputProps> = ({
  type = "text",
  id,
  name,
  placeholder,
  defaultValue,
  onChange,
  className = "",
  min,
  max,
  step,
  maxLength,
  required,
  disabled = false,
  success = false,
  error = false,
  value,
  onFocus,
  onBlur,
  hint,
  enterKeyHint,
  inputMode,
  autoComplete,
  accept,
  ariaLabel,
  title,
  lang,
}) => {
  const hintId = id && hint ? `${id}-hint` : undefined;
  const [userInvalid, setUserInvalid] = useState(false);
  const showA11yError = Boolean(error || userInvalid);

  const syncUserInvalid = (el: HTMLInputElement) => {
    setUserInvalid(isUserInvalid(el));
  };

  // Determine input styles based on state (disabled, success, error)
  let inputClasses = `h-11 w-full rounded-lg border appearance-none px-4 py-2.5 text-sm shadow-theme-xs placeholder:text-gray-400 focus:outline-hidden focus:ring-3 user-invalid:border-red-500 user-invalid:text-red-800 dark:bg-gray-900 dark:text-white/90 dark:placeholder:text-white/30 dark:focus:border-brand-800 dark:user-invalid:border-red-500 dark:user-invalid:text-red-500 ${className}`;

  // Add styles for the different states
  if (disabled) {
    inputClasses += ` text-gray-500 border-gray-300 cursor-not-allowed dark:bg-gray-800 dark:text-gray-400 dark:border-gray-700`;
  } else if (error) {
    inputClasses += ` text-error-800 border-error-500 focus:ring-3 focus:ring-error-500/10  dark:text-error-400 dark:border-error-500`;
  } else if (success) {
    inputClasses += ` text-success-500 border-success-400 focus:ring-success-500/10 focus:border-success-300  dark:text-success-400 dark:border-success-500`;
  } else {
    inputClasses += ` bg-transparent text-gray-800 border-gray-300 focus:border-brand-300 focus:ring-3 focus:ring-brand-500/10 dark:border-gray-700 dark:bg-gray-900 dark:text-white/90 dark:focus:border-brand-800`;
  }
  // The classic skin adds the kit's focus ring (src/redesign/classicSkin.ts).
  if (isClassicSkinOn()) inputClasses += ` ${SKIN_FOCUS}`;

  // Controlled vs uncontrolled: never pass both value and defaultValue to the DOM.
  const valueProps =
    value !== undefined
      ? { value }
      : defaultValue !== undefined
        ? { defaultValue }
        : {};

  return (
    <div className="relative">
      <input
        type={type}
        id={id}
        name={name}
        placeholder={placeholder}
        {...valueProps}
        onChange={(event) => {
          if (userInvalid) syncUserInvalid(event.currentTarget);
          onChange?.(event);
        }}
        onFocus={onFocus}
        onBlur={(event) => {
          syncUserInvalid(event.currentTarget);
          onBlur?.(event);
        }}
        min={min}
        max={max}
        step={step}
        maxLength={maxLength}
        required={required}
        disabled={disabled}
        className={inputClasses}
        enterKeyHint={enterKeyHint}
        inputMode={inputMode}
        autoComplete={autoComplete}
        accept={accept}
        aria-label={ariaLabel}
        aria-invalid={showA11yError ? true : undefined}
        aria-describedby={hintId}
        aria-errormessage={showA11yError ? hintId : undefined}
        title={title}
        lang={lang ?? (type === "time" ? "en-GB" : undefined)}
      />

      {/* Optional Hint Text */}
      {hint && (
        <p
          id={hintId}
          className={`mt-1.5 text-xs ${
            error || userInvalid
              ? "text-error-500"
              : success
                ? "text-success-500"
                : "text-gray-500"
          }`}
        >
          {hint}
        </p>
      )}
    </div>
  );
};

export default Input;
