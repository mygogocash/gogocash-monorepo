import Link from "next/link";
import type {
  AnchorHTMLAttributes,
  ComponentPropsWithRef,
  ReactNode,
} from "react";

import { FrameIcon, type FrameIconName } from "../frame/frameIcons";
import { isLoopoThemeOn } from "../loopoTheme";
import { PRESS } from "./interactiveMotion";

/**
 * The looks on the Button card (docs/design/admin-redesign/guide/components/
 * Button). `text` is "View all", `textStrong` is "+ Add email" (700),
 * `textDanger` is "Delete personal data", `dangerOutline` is the edit row's
 * "Remove". The disabled primary is a state, not a look: pass `disabled`.
 */
export type ButtonVariant =
  | "primary"
  | "secondary"
  | "danger"
  | "dangerOutline"
  | "text"
  | "textStrong"
  | "textDanger";

/**
 * `md` is the form and filter-row size, `header` the page/section/block-head
 * action, `sm` the table row, pager and attention-row size. D1 (28 Oct 2026 /
 * #4348): every boxed size is 36px; icon tiles keep their own size. Text looks
 * have no height and ignore it.
 */
export type ButtonSize = "md" | "header" | "sm";

// control-ok: D1 every boxed control 36px (h-9); sm keeps tighter side padding.
const SIZE_CLASSES: Record<ButtonSize, string> = {
  md: "h-9 px-4 text-ggc-body",
  header: "h-9 px-3.5 text-ggc-body",
  sm: "h-9 px-3 text-ggc-body",
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

const BOXED =
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ggc-md border font-ggc font-medium disabled:cursor-not-allowed";

const FILLED_DISABLED =
  "disabled:border-ggc-ink-disabled disabled:bg-ggc-ink-disabled disabled:text-ggc-on-accent";

const TEXT =
  "inline-flex items-center gap-0.5 border-0 bg-transparent font-ggc text-ggc-body disabled:cursor-not-allowed disabled:text-ggc-ink-disabled";

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: `${BOXED} ${FILLED_DISABLED} border-ggc-accent bg-ggc-accent text-ggc-on-accent not-disabled:hover:border-ggc-accent-strong not-disabled:hover:bg-ggc-accent-strong`,
  secondary: `${BOXED} border-ggc-line bg-ggc-surface-raised text-ggc-ink not-disabled:hover:bg-ggc-subtle disabled:text-ggc-ink-disabled`,
  danger: `${BOXED} ${FILLED_DISABLED} border-ggc-danger bg-ggc-danger text-ggc-on-accent not-disabled:hover:border-ggc-danger-strong not-disabled:hover:bg-ggc-danger-strong`,
  // The card mixes `danger` 30% into `surface` because the light red line has
  // no token yet; swap for `border-ggc-danger-line` once tokens.json adds one.
  dangerOutline: `${BOXED} border-[color-mix(in_srgb,var(--color-ggc-danger)_30%,var(--color-ggc-surface))] bg-ggc-surface-raised text-ggc-danger not-disabled:hover:bg-ggc-danger-soft disabled:text-ggc-ink-disabled`,
  text: `${TEXT} py-1 font-medium text-ggc-accent not-disabled:hover:text-ggc-accent-strong`,
  textStrong: `${TEXT} py-1 font-bold text-ggc-accent not-disabled:hover:text-ggc-accent-strong`,
  textDanger: `${TEXT} p-0 font-medium text-ggc-danger not-disabled:hover:text-ggc-danger-strong`,
};

function isTextVariant(variant: ButtonVariant) {
  return variant.startsWith("text");
}

/**
 * A boxed look in the Loopo look (`loopo` piece): Loopo's pill button
 * (`components/button.tsx`, Ingot UI, MIT), its corners fully round and
 * the filled looks on Loopo's button shadow. Colours stay the card's.
 */
function loopoLook(variant: ButtonVariant): string {
  const pill = VARIANT_CLASSES[variant].replace(
    "rounded-ggc-md",
    "rounded-ggc-pill",
  );
  return variant === "primary" || variant === "danger"
    ? `${pill} shadow-ggc-selected`
    : pill;
}

/** The class string for a look and size, for the rare control that is not a Button. */
export function buttonClasses(
  variant: ButtonVariant = "primary",
  size: ButtonSize = "md",
): string {
  if (isTextVariant(variant)) {
    return `${VARIANT_CLASSES[variant]} ${PRESS} ${FOCUS}`;
  }
  const look = isLoopoThemeOn() ? loopoLook(variant) : VARIANT_CLASSES[variant];
  return `${look} ${SIZE_CLASSES[size]} ${PRESS} ${FOCUS}`;
}

type LookProps = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** A 16px line icon before the label. */
  icon?: FrameIconName;
  /** A 16px line icon after the label: "View all" takes `chevronRight`. */
  trailingIcon?: FrameIconName;
  children: ReactNode;
};

function Inner({
  icon,
  trailingIcon,
  children,
}: Pick<LookProps, "icon" | "trailingIcon" | "children">) {
  return (
    <>
      {icon ? <FrameIcon name={icon} size={16} /> : null}
      {children}
      {trailingIcon ? <FrameIcon name={trailingIcon} size={16} /> : null}
    </>
  );
}

export type ButtonProps = LookProps &
  Omit<ComponentPropsWithRef<"button">, "children">;

/**
 * The Button card: a sentence-case label that names the result. Renders a
 * `<button type="button">` unless `type` says otherwise; every native prop is
 * forwarded. Gate a one-way action by keeping it `disabled` until its tick.
 */
export default function Button({
  variant = "primary",
  size = "md",
  icon,
  trailingIcon,
  children,
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`${buttonClasses(variant, size)}${className ? ` ${className}` : ""}`}
      {...rest}
    >
      <Inner icon={icon} trailingIcon={trailingIcon}>
        {children}
      </Inner>
    </button>
  );
}

export type ButtonLinkProps = LookProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children" | "href"> & {
    href: string;
  };

/** The same looks as a Next `Link`, for actions that navigate ("View all"). */
export function ButtonLink({
  variant = "secondary",
  size = "md",
  icon,
  trailingIcon,
  children,
  className,
  href,
  ...rest
}: ButtonLinkProps) {
  return (
    <Link
      href={href}
      className={`${buttonClasses(variant, size)}${className ? ` ${className}` : ""}`}
      {...rest}
    >
      <Inner icon={icon} trailingIcon={trailingIcon}>
        {children}
      </Inner>
    </Link>
  );
}

/**
 * Icon-only sizes from the card: 28 is the copy button after an ID (14px
 * icon, `radius-sm`), 32 the remove in a review card (16px), 36 an action or
 * close (18px).
 */
export type IconButtonSize = 28 | 32 | 36;

const ICON_BUTTON_CLASSES: Record<IconButtonSize, string> = {
  28: "h-7 w-7 rounded-ggc-sm",
  32: "h-8 w-8 rounded-ggc-md",
  36: "h-9 w-9 rounded-ggc-md",
};

const ICON_SIZE: Record<IconButtonSize, number> = { 28: 14, 32: 16, 36: 18 };

export type IconButtonProps = Omit<
  ComponentPropsWithRef<"button">,
  "children" | "aria-label" | "title"
> & {
  /** Becomes both `aria-label` and `title`, as the card requires. */
  label: string;
  icon: FrameIconName;
  size?: IconButtonSize;
  /** The More actions look: `line` border on `surface-raised`, `ink` icon. */
  bordered?: boolean;
  /** The bordered icon in `ink-muted`, as the Withdraw panel's close draws it. */
  muted?: boolean;
};

/** An icon-only button. The label is required and is both name and tooltip. */
export function IconButton({
  label,
  icon,
  size = 36,
  bordered = false,
  muted = false,
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  const look = bordered
    ? `border border-ggc-line bg-ggc-surface-raised not-disabled:hover:bg-ggc-subtle ${muted ? "text-ggc-ink-muted" : "text-ggc-ink"}`
    : "border-0 bg-transparent text-ggc-ink-muted not-disabled:hover:bg-ggc-subtle not-disabled:hover:text-ggc-ink";
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`disabled:text-ggc-ink-disabled inline-flex shrink-0 items-center justify-center p-0 disabled:cursor-not-allowed ${ICON_BUTTON_CLASSES[size]} ${look} ${PRESS} ${FOCUS}${className ? ` ${className}` : ""}`}
      {...rest}
    >
      <FrameIcon name={icon} size={ICON_SIZE[size]} />
    </button>
  );
}
