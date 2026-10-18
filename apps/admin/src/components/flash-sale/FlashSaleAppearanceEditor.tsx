"use client";

import { useId } from "react";
import {
  ControlButton,
  ControlInput,
  ControlSelect,
} from "@/components/ui/control/Control";
import {
  resolveFlashSaleAppearance,
  validateFlashSaleAppearance,
  type FlashSaleAppearance,
} from "@gogocash/contracts";

export default function FlashSaleAppearanceEditor({
  value,
  disabled,
  onChange,
}: {
  value: FlashSaleAppearance | null | undefined;
  disabled: boolean;
  onChange: (value: FlashSaleAppearance | null) => void;
}) {
  const id = useId();
  const validation = validateFlashSaleAppearance(value);
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="text-head-sm mb-2 font-medium text-gray-800 dark:text-gray-300">
        Appearance
      </legend>
      <label
        htmlFor={id}
        className="text-head-sm block text-gray-800 dark:text-gray-300"
      >
        Theme
      </label>
      <ControlSelect
        id={id}
        value={value?.preset ?? "coral"}
        disabled={disabled}
        onChange={(event) => {
          const preset = event.target.value;
          if (preset === "coral" || preset === "green" || preset === "blue")
            onChange({ preset });
          if (preset === "custom") {
            const { background, text, accent } = resolveFlashSaleAppearance(
              value,
              false,
            );
            const dark = resolveFlashSaleAppearance(value, true);
            onChange({
              preset,
              light: { background, text, accent },
              dark: {
                background: dark.background,
                text: dark.text,
                accent: dark.accent,
              },
            });
          }
        }}
      >
        <option value="coral">Current coral</option>
        <option value="green">GoGoCash green</option>
        <option value="blue">Blue</option>
        <option value="custom">Custom</option>
      </ControlSelect>
      {value?.preset === "custom" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {(["light", "dark"] as const).map((mode) => (
            <fieldset key={mode} className="space-y-2">
              <legend className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
                {mode === "light" ? "Light" : "Dark"} colors
              </legend>
              {(["background", "text", "accent"] as const).map((field) => (
                <div key={field}>
                  <label
                    htmlFor={`${id}-${mode}-${field}`}
                    className="text-head-sm-desc block text-gray-800 dark:text-gray-300"
                  >
                    {mode === "light" ? "Light" : "Dark"} {field}
                  </label>
                  <ControlInput
                    id={`${id}-${mode}-${field}`}
                    value={value[mode][field]}
                    disabled={disabled}
                    spellCheck={false}
                    placeholder="#RRGGBB"
                    aria-describedby={`${id}-colors-hint`}
                    onChange={(event) =>
                      onChange({
                        ...value,
                        [mode]: { ...value[mode], [field]: event.target.value },
                      })
                    }
                  />
                </div>
              ))}
            </fieldset>
          ))}
          <p
            id={`${id}-colors-hint`}
            className="text-head-sm-desc text-gray-600 sm:col-span-2 dark:text-gray-400"
          >
            Use opaque #RRGGBB colors. Text needs 4.5:1 contrast and accent
            needs 3:1 against its background.
            {!validation.ok
              ? " Preview uses Current coral until all colors are valid."
              : ""}
          </p>
        </div>
      ) : null}
      <ControlButton
        role="secondary"
        size="S"
        disabled={disabled}
        onClick={() => onChange(null)}
      >
        Reset appearance
      </ControlButton>
    </fieldset>
  );
}
