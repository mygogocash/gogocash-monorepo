import type { ComponentPropsWithRef, ReactNode } from "react";

export type NoticeTone = "rule" | "confirmation";

const TONE_CLASSES: Record<NoticeTone, string> = {
  rule: "border-ggc-notice-line bg-ggc-notice text-ggc-notice-ink",
  confirmation:
    "border-ggc-accent-tint-line bg-ggc-accent-tint text-ggc-accent-strong",
};

type Props = Omit<
  ComponentPropsWithRef<"div">,
  "children" | "className" | "role"
> & {
  /** `rule`: amber, a rule the admin must not miss. `confirmation`: green, what just happened. */
  tone: NoticeTone;
  /** The message in sentence case; a confirmation is past tense and says who did it. */
  children: ReactNode;
};

/**
 * The Notice card: one full-width text banner. The amber `rule` notice carries
 * a rule where money moves; the green `confirmation` says what just happened
 * and is announced as a status. Text only, never red, no icon or button; the
 * page sets the spacing around it.
 */
export default function Notice({ tone, children, ...rest }: Props) {
  return (
    <div
      role={tone === "confirmation" ? "status" : undefined}
      className={`rounded-ggc-lg font-ggc text-ggc-body border px-3.5 py-2.5 tabular-nums ${TONE_CLASSES[tone]}`}
      {...rest}
    >
      {children}
    </div>
  );
}
