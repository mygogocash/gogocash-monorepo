/**
 * On/off switch for one availability cell. Kit has no Switch card yet; this
 * matches the brands part switch (36px-adjacent control, accessible name).
 */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

export default function ProviderSwitch({
  label,
  checked,
  onChange,
  disabled = false,
  describedBy,
  focusableWhenDisabled = false,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** The id of the words that say why the switch is off, or what it does. */
  describedBy?: string;
  /**
   * Off, but still in the tab order (`aria-disabled`), so a keyboard or
   * screen-reader user reaches it and hears `describedBy`. A press does nothing.
   */
  focusableWhenDisabled?: boolean;
}) {
  const soft = disabled && focusableWhenDisabled;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      aria-disabled={soft || undefined}
      disabled={disabled && !soft}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`rounded-ggc-pill relative inline-flex h-6 w-10 shrink-0 items-center border-0 p-0.5 disabled:cursor-not-allowed aria-disabled:cursor-not-allowed ${
        checked ? "bg-ggc-accent" : "bg-ggc-line-strong"
      } ${FOCUS}`}
    >
      <span
        aria-hidden="true"
        className={`rounded-ggc-pill bg-ggc-surface block h-5 w-5 transition-transform motion-reduce:transition-none ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}
