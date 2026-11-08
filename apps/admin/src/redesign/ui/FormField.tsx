"use client";

import {
  useId,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";

import { FrameIcon, type FrameIconName } from "../frame/frameIcons";

/** `valid` is the checked look in `accent`; `invalid` the `danger` look. */
export type FormFieldState = "default" | "valid" | "invalid";

export type FormFieldOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

type FieldProps = {
  /** Visible above the control, in sentence case. Never use the placeholder as the label. */
  label: string;
  /** Adds "(optional)". Required fields carry no marker. */
  optional?: boolean;
  /**
   * Keeps the label for screen readers only, for a control in a table cell
   * whose column header already names it on screen ("Withdrawal fee").
   * `"from-md"`: only from 768px, for a cell of a DataTable that draws its
   * rows as stacked cards below 768px, where no column header names it.
   */
  hideLabel?: boolean | "from-md";
  /** The helper line: what is allowed, or the Member ID check result. */
  help?: ReactNode;
  /** A pill before the helper text, e.g. `<StatusPill status="Freeze" />`. */
  helpPill?: ReactNode;
  /** `faint` for the Member ID typing count ("12 of 24 characters"). Ignored in the valid and invalid states. */
  helpTone?: "muted" | "faint";
  /** Announces helper changes as a status (the Member ID check). */
  live?: boolean;
  state?: FormFieldState;
  /**
   * `"after-touch"` draws `state="invalid"` as the default look until the
   * field has been changed or left (blur) or `attempted` is true, so a form
   * whose boxes start empty is not red on first load (#5705 P2-15, WCAG 3.3.1
   * wants an error to follow an entry, not precede it). The helper text stays.
   * Default `"always"`: the page decides when to say invalid.
   */
  showInvalid?: "always" | "after-touch";
  /** A submit was tried: an untouched invalid field shows red at once. */
  attempted?: boolean;
  /** IDs: the value uses `id-body` mono. */
  mono?: boolean;
  /** A 20px icon inside the input on the right (calendar, clock, a Member ID state). Inputs only. */
  icon?: FrameIconName;
  /** On the field wrapper, for its share of a row. */
  className?: string;
};

type InputControl = { as?: "input" } & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "className" | "children"
>;
type SelectControl = {
  as: "select";
  options: readonly FormFieldOption[];
} & Omit<SelectHTMLAttributes<HTMLSelectElement>, "className" | "children">;
type TextareaControl = { as: "textarea" } & Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "className" | "children"
>;

type ControlElement =
  HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export type FormFieldProps = FieldProps &
  (InputControl | SelectControl | TextareaControl);

const FIELD_KEYS = [
  "label",
  "optional",
  "hideLabel",
  "help",
  "helpPill",
  "helpTone",
  "live",
  "state",
  "showInvalid",
  "attempted",
  "mono",
  "icon",
  "className",
  "as",
] as const;

/** The native props of the control: everything the field itself does not read. */
function nativeProps<T extends object>(
  props: T,
): Omit<T, (typeof FIELD_KEYS)[number]> {
  const rest = { ...props } as Record<string, unknown>;
  for (const key of FIELD_KEYS) delete rest[key];
  return rest as Omit<T, (typeof FIELD_KEYS)[number]>;
}

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

// Invalid and valid add a 1px ring of the border colour (the guide's States).
const STATE_LINE: Record<FormFieldState, string> = {
  default: "border-ggc-line-strong",
  valid: "border-ggc-accent ring-1 ring-ggc-accent",
  invalid: "border-ggc-danger ring-1 ring-ggc-danger",
};

const STATE_ICON: Record<FormFieldState, string> = {
  default: "text-ggc-ink-muted",
  valid: "text-ggc-accent",
  invalid: "text-ggc-danger",
};

const STATE_HELP: Record<FormFieldState, string> = {
  default: "text-ggc-ink-muted",
  valid: "text-ggc-accent-strong",
  invalid: "text-ggc-danger",
};

// D1 (#4348 / #4350): control-height is 36px with 12px sides (10px on a select).
const INPUT_BOX = "h-9";
// control-ok: D1 control-height 36px, see above.
const SELECT_BOX = "h-9 px-2.5";
const TEXTAREA_BOX = "px-3 py-2.5 resize-y";

/** The label's class: shown, for screen readers only, or only from 768px. */
function labelHidden(hideLabel: boolean | "from-md"): string {
  if (hideLabel === "from-md") return "md:sr-only";
  return hideLabel ? "sr-only" : "";
}

/**
 * The FormField card: a visible label 6px above a 36px input, select or
 * textarea, an optional 20px icon, and a helper line. Invalid is a `danger`
 * border with a 1px ring and a red helper; valid (checked) is the same in
 * `accent`. Read-only takes the `subtle` fill; `mono` sets IDs in `id-body`.
 */
export default function FormField(props: FormFieldProps) {
  const {
    label,
    optional = false,
    hideLabel = false,
    help,
    helpPill,
    helpTone = "muted",
    live = false,
    state: askedState = "default",
    showInvalid = "always",
    attempted = false,
    mono = false,
    icon,
    className,
  } = props;

  const [touched, setTouched] = useState(false);
  const state: FormFieldState =
    askedState === "invalid" &&
    showInvalid === "after-touch" &&
    !touched &&
    !attempted
      ? "default"
      : askedState;
  // The page's own handlers still run; a change or a blur is a touch. Only
  // "after-touch" wraps them: on "always" the control gets the page's own
  // handlers untouched, so a `value` with no `onChange` keeps React's
  // read-only warning (review r1 L6).
  const touch =
    showInvalid === "after-touch"
      ? {
          onChange: (event: ChangeEvent<ControlElement>) => {
            setTouched(true);
            props.onChange?.(event as never);
          },
          onBlur: (event: FocusEvent<ControlElement>) => {
            setTouched(true);
            props.onBlur?.(event as never);
          },
        }
      : {};

  const autoId = useId();
  const id = props.id ?? autoId;
  const hasHelp = Boolean(help) || Boolean(helpPill);
  const helpId = hasHelp || live ? `${id}-help` : undefined;
  const describedBy =
    [props["aria-describedby"], helpId].filter(Boolean).join(" ") || undefined;
  const ariaInvalid =
    props["aria-invalid"] ?? (state === "invalid" ? true : undefined);

  const fill =
    "readOnly" in props && props.readOnly ? "bg-ggc-subtle" : "bg-ggc-field";
  const face = mono
    ? "font-ggc-mono text-ggc-id-body"
    : "font-ggc text-ggc-body";
  const base = `box-border w-full min-w-0 rounded-ggc-md border text-ggc-ink placeholder:text-ggc-ink-faint disabled:cursor-not-allowed ${fill} ${face} ${STATE_LINE[state]} ${FOCUS}`;
  const shared = {
    id,
    "aria-describedby": describedBy,
    "aria-invalid": ariaInvalid,
  };

  let control: ReactNode;
  if (props.as === "select") {
    const { options, ...rest } = nativeProps(props);
    control = (
      <select
        {...rest}
        {...shared}
        {...touch}
        className={`${base} ${SELECT_BOX}`}
      >
        {options.map((option) => (
          <option
            key={option.value}
            value={option.value}
            disabled={option.disabled}
          >
            {option.label}
          </option>
        ))}
      </select>
    );
  } else if (props.as === "textarea") {
    const { rows = 3, ...rest } = nativeProps(props);
    control = (
      <textarea
        {...rest}
        {...shared}
        {...touch}
        rows={rows}
        className={`${base} ${TEXTAREA_BOX}`}
      />
    );
  } else {
    const rest = nativeProps(props);
    const input = (
      <input
        type="text"
        {...rest}
        {...shared}
        {...touch}
        className={`${base} ${INPUT_BOX} ${icon ? "pr-10 pl-3" : "px-3"}`}
      />
    );
    // One element tree with or without an icon. Swapping a bare <input> for a
    // wrapped one remounts it, and a focused box loses focus and its caret
    // (MemberLookupField's icon comes and goes with each answer).
    control = (
      <span className="relative flex">
        {input}
        {icon ? (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-2 right-3 flex h-5 w-5 items-center justify-center ${STATE_ICON[state]}`}
          >
            <FrameIcon name={icon} size={20} strokeWidth={2} />
          </span>
        ) : null}
      </span>
    );
  }

  const helpColour =
    state === "default"
      ? helpTone === "faint"
        ? "text-ggc-ink-faint"
        : STATE_HELP.default
      : STATE_HELP[state];

  return (
    <div
      className={`flex min-w-0 flex-col gap-1.5${className ? ` ${className}` : ""}`}
    >
      <label
        htmlFor={id}
        className={`font-ggc text-ggc-body text-ggc-ink font-medium ${labelHidden(hideLabel)}`}
      >
        {optional ? `${label} (optional)` : label}
      </label>
      {control}
      {helpId ? (
        <span
          id={helpId}
          role={live ? "status" : undefined}
          className={`font-ggc text-ggc-caption flex flex-wrap items-center gap-1.5 ${helpColour}`}
        >
          {helpPill}
          {help ? <span>{help}</span> : null}
        </span>
      ) : null}
    </div>
  );
}
