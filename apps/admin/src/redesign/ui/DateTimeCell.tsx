import type { DateInput } from "@/lib/dateFormat";

import { formatDateTimeLine, formatDateTimeParts } from "../format";

type Props = {
  value: DateInput;
  /**
   * `cell` (default): date on line 1 in `body`, time under it in `caption`
   * `ink-faint`. `line`: one `dd/mm/yyyy · hh:mm` line for running text.
   * `stack` (the Withdraw board): the time under the date in `body`
   * `ink-faint`, to the second, with no gap.
   */
  variant?: "cell" | "line" | "stack";
};

/**
 * The DateTimeCell card. Tabular figures so dates line up down a column; never
 * mono, never a 12-hour clock. Unreadable input shows one "—".
 */
export default function DateTimeCell({ value, variant = "cell" }: Props) {
  if (variant === "line") {
    return <span className="tabular-nums">{formatDateTimeLine(value)}</span>;
  }
  if (variant === "stack") {
    const { date, time } = formatDateTimeParts(value, { seconds: true });
    return (
      <span className="flex min-w-0 flex-col items-start tabular-nums">
        <span className="text-ggc-ink">{date}</span>
        {time ? <span className="text-ggc-ink-faint">{time}</span> : null}
      </span>
    );
  }
  const { date, time } = formatDateTimeParts(value);
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5 tabular-nums">
      <span className="text-ggc-body text-ggc-ink">{date}</span>
      {time ? (
        <span className="text-ggc-caption text-ggc-ink-faint">{time}</span>
      ) : null}
    </span>
  );
}
