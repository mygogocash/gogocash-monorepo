"use client";
import React, { useState } from "react";

interface SwitchProps {
  label: string;
  ariaLabel?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
  color?: "blue" | "gray"; // Added prop to toggle color theme
  /** Classes applied to the label text while checked (e.g. "text-brand-500"). */
  activeLabelClassName?: string;
}

const Switch: React.FC<SwitchProps> = ({
  label,
  ariaLabel,
  checked,
  defaultChecked = false,
  disabled = false,
  onChange,
  color = "blue", // Default to blue color
  activeLabelClassName,
}) => {
  const [internalChecked, setInternalChecked] = useState(defaultChecked);
  const isControlled = checked !== undefined;
  const isChecked = isControlled ? checked : internalChecked;

  const handleToggle = () => {
    if (disabled) return;
    const newCheckedState = !isChecked;
    if (!isControlled) {
      setInternalChecked(newCheckedState);
    }
    if (onChange) {
      onChange(newCheckedState);
    }
  };

  const switchColors =
    color === "blue"
      ? {
          background: isChecked
            ? "bg-brand-500 "
            : "bg-gray-200 dark:bg-white/10", // Blue version
          // dark-ok: the knob is a white pip on a coloured track, so it stays
          // white in both themes — a dark twin would make it vanish.
          knob: isChecked
            ? "translate-x-full bg-white"
            : "translate-x-0 bg-white",
        }
      : {
          background: isChecked
            ? "bg-gray-800 dark:bg-white/10"
            : "bg-gray-200 dark:bg-white/10", // Gray version
          // dark-ok: same white pip on a coloured track as the blue variant.
          knob: isChecked
            ? "translate-x-full bg-white"
            : "translate-x-0 bg-white",
        };

  return (
    /*
     * A DIV, not a label. <button> is a labelable element, so a <label> wrapper
     * forwards its own clicks to the button — and with the label text carrying
     * handleToggle too, one click on the words fired it twice and the switch
     * settled back where it started. Silently, on eleven admin screens (#2786).
     *
     * The button keeps role="switch" and aria-label, which is what names the
     * control; the label element was never doing that job.
     */
    <div
      className={`flex cursor-pointer items-center gap-3 text-sm font-medium select-none ${
        disabled
          ? "text-gray-400"
          : isChecked && activeLabelClassName
            ? activeLabelClassName
            : "text-gray-700 dark:text-gray-400"
      }`}
    >
      <button
        type="button"
        role="switch"
        aria-checked={isChecked}
        aria-label={ariaLabel || label || undefined}
        disabled={disabled}
        onClick={handleToggle}
        className="relative shrink-0 border-0 bg-transparent p-0"
      >
        <div
          className={`block h-6 w-11 rounded-full transition duration-150 ease-linear ${
            disabled
              ? "pointer-events-none bg-gray-100 dark:bg-gray-800"
              : switchColors.background
          }`}
        ></div>
        <div
          className={`shadow-theme-sm pointer-events-none absolute top-0.5 left-0.5 h-5 w-5 transform rounded-full duration-150 ease-linear ${switchColors.knob}`}
        ></div>
      </button>
      {label ? <span onClick={handleToggle}>{label}</span> : null}
    </div>
  );
};

export default Switch;
