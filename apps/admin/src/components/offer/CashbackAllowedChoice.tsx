"use client";

/**
 * #3112: "Partner allows cashback" as Yes / No with nothing pre-selected.
 * The answer comes from the partner's promotion rules (some programmes allow
 * social media only, e.g. Shopee TH KOL). Until it is answered the programme
 * cannot be approved or switched on; No keeps it out of the app even when it
 * is switched on.
 */
const OPTIONS = [
  { value: true, label: "Yes" },
  { value: false, label: "No" },
] as const;

export function CashbackAllowedChoice({
  name,
  value,
  onChange,
  disabled = false,
}: {
  /** Radio group name; unique per page. */
  name: string;
  /** `null` = not answered: neither option is selected. */
  value: boolean | null;
  onChange?: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="min-w-0" disabled={disabled || !onChange}>
      <legend className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
        Partner allows cashback
      </legend>
      <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
        Check the partner&apos;s promotion rules. Required before this programme
        can be approved or switched on.
      </p>
      <div className="mt-2 flex flex-wrap gap-4">
        {OPTIONS.map((option) => (
          <label
            key={option.label}
            className="text-head-sm flex items-center gap-2 text-gray-800 dark:text-gray-300"
          >
            <input
              type="radio"
              name={name}
              checked={value === option.value}
              onChange={() => onChange?.(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
