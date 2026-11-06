import type { ReactNode } from "react";

/**
 * The board's "We have already promoted this brand" box (4D, 4E, 4F): amber
 * while it needs a look, green once the admin linked it. The kit's Notice
 * takes no button, so the box is drawn here from the Notice tokens with the
 * action beside the words.
 */
export default function HitBox({
  done = false,
  title,
  children,
  action,
}: {
  done?: boolean;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className={`rounded-ggc-lg font-ggc text-ggc-body flex flex-wrap items-center gap-3 border px-3.5 py-2.5 ${
        done
          ? "border-ggc-accent-tint-line bg-ggc-accent-tint text-ggc-accent-strong"
          : "border-ggc-notice-line bg-ggc-notice text-ggc-notice-ink"
      }`}
    >
      <span className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
        <strong className="font-bold">{title}</strong>
        <span>{children}</span>
      </span>
      {action}
    </div>
  );
}
