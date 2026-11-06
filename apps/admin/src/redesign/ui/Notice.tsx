import type { ComponentPropsWithRef, ReactNode } from "react";

export type NoticeTone = "rule" | "confirmation";

const TONE_CLASSES: Record<NoticeTone, string> = {
  rule: "border-ggc-notice-line bg-ggc-notice text-ggc-notice-ink",
  confirmation:
    "border-ggc-accent-tint-line bg-ggc-accent-tint text-ggc-accent-strong",
};

type Props = Omit<
  ComponentPropsWithRef<"div">,
  "children" | "className" | "role" | "aria-live"
> & {
  /** `rule`: amber, a rule the admin must not miss. `confirmation`: green, what just happened. */
  tone: NoticeTone;
  /**
   * `false` draws a green confirmation with no role of its own: for a line
   * put into a status region already on the page, which then reads it, or a
   * line that takes focus and is read by that.
   */
  live?: boolean;
  /**
   * Never set: in Chromium any `aria-live` on a line, "off" included, makes
   * it a live region of its own, and an "off" one is never read (#5226). Use
   * `live={false}` for a line inside a region.
   */
  "aria-live"?: never;
  /** The message in sentence case; a confirmation is past tense and says who did it. */
  children: ReactNode;
};

/**
 * The Notice card: one full-width text banner. The amber `rule` notice carries
 * a rule where money moves; the green `confirmation` says what just happened
 * and is announced as a status, unless `live` is false. Text only, never red,
 * no icon or button; the page sets the spacing around it.
 */
export default function Notice({
  tone,
  live = true,
  children,
  ...rest
}: Props) {
  return (
    <div
      role={tone === "confirmation" && live ? "status" : undefined}
      className={`rounded-ggc-lg font-ggc text-ggc-body border px-3.5 py-2.5 tabular-nums ${TONE_CLASSES[tone]}`}
      {...rest}
    >
      {children}
    </div>
  );
}
