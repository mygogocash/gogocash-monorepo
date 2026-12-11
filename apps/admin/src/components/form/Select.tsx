import React, { useState } from "react";
import { twMerge } from "tailwind-merge";

import { isClassicSkinOn, SKIN_FOCUS } from "@/redesign/classicSkin";

interface Option {
  value: string;
  label: string;
  /**
   * Renders the row but blocks selecting it. Use for a value the control must
   * DISPLAY without offering as a choice — e.g. a withdrawal whose current status
   * is `paid`, which an operator may see but must not set from this menu. Without
   * it a `value` outside `options` leaves the native select showing nothing at
   * all, because no option matches and `selectedIndex` is -1.
   */
  disabled?: boolean;
}

interface SelectProps {
  options: Option[];
  placeholder?: string;
  /** When false, the placeholder row stays selectable (e.g. "All countries" with value ""). */
  placeholderDisabled?: boolean;
  onChange: (value: string) => void;
  className?: string;
  defaultValue?: string;
  disabled?: boolean;
  id?: string;
}

const Select: React.FC<SelectProps> = ({
  options,
  placeholder = "Select an option",
  placeholderDisabled = true,
  onChange,
  className = "",
  defaultValue = "",
  disabled = false,
  id,
}) => {
  // Manage the selected value
  const [selectedValue, setSelectedValue] = useState<string>(defaultValue);
  const [prevDefaultValue, setPrevDefaultValue] = useState(defaultValue);
  if (defaultValue !== prevDefaultValue) {
    setPrevDefaultValue(defaultValue);
    setSelectedValue(defaultValue);
  }

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const value = e.target.value;
    setSelectedValue(value);
    onChange(value); // Trigger parent handler
  };

  return (
    <select
      id={id}
      disabled={disabled}
      className={twMerge(
        "shadow-theme-xs focus:border-brand-300 focus:ring-brand-500/10 dark:focus:border-brand-800 h-11 w-full appearance-none rounded-lg border border-gray-300 px-4 py-2.5 pr-11 text-sm placeholder:text-gray-400 focus:ring-3 focus:outline-hidden dark:border-gray-700 dark:bg-gray-900 dark:text-white/90 dark:placeholder:text-white/30",
        selectedValue || !placeholderDisabled
          ? "text-gray-800 dark:text-white/90"
          : "text-gray-400 dark:text-gray-400",
        // The classic skin adds the kit's focus ring.
        isClassicSkinOn() && SKIN_FOCUS,
        className,
      )}
      value={selectedValue}
      onChange={handleChange}
    >
      {/* Placeholder option */}
      <option
        value=""
        disabled={placeholderDisabled}
        className="text-gray-700 dark:bg-gray-900 dark:text-gray-400"
      >
        {placeholder}
      </option>
      {/* Map over options */}
      {options.map((option) => (
        <option
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className="text-gray-700 dark:bg-gray-900 dark:text-gray-400"
        >
          {option.label}
        </option>
      ))}
    </select>
  );
};

export default Select;
