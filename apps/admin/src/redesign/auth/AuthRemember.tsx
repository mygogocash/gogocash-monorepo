"use client";

/**
 * "Keep me signed in" for page 81 · 1A. Uses the same 18px tick look as
 * TickConfirm, without that card's record/unlock behaviour. The classic
 * sign-in form keeps its own words ("Keep me logged in") through `label`.
 */
export default function AuthRemember({
  id,
  checked,
  onChange,
  label = "Keep me signed in",
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
}) {
  return (
    <label
      htmlFor={id}
      className="font-ggc text-ggc-body text-ggc-ink flex cursor-pointer items-start gap-2"
    >
      <input
        id={id}
        name="remember"
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer"
      />
      <span>{label}</span>
    </label>
  );
}
