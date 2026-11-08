import type { ActivityTone, TimelineItem } from "./memberModel";

// The board's timeline dots, one colour per kind of event.
const DOT: Record<ActivityTone, string> = {
  pending: "bg-ggc-warning",
  // design-ok: #00AA80 and #9AA39F are the board's approved and tracked dots.
  // dark-ok: #00AA80 and #9AA39F read at least 5.6:1 on the dark surface, above the 3:1 a dot needs.
  approved: "bg-[#00AA80]",
  tracked: "bg-[#9AA39F]",
  plus: "bg-ggc-plus",
  info: "bg-ggc-info",
  violet: "bg-ggc-violet",
  danger: "bg-ggc-danger",
};

// The hub card's list, and the Activity page's boxed list beside its wider
// date column (MemberC, isTimeline).
const LOOK = {
  card: {
    list: "",
    row: "grid-cols-[118px_12px_minmax(0,1fr)]",
    gap: "pb-3.5",
  },
  page: {
    list: "border border-ggc-line rounded-ggc-xl px-4 pt-4",
    row: "grid-cols-[128px_12px_minmax(0,1fr)]",
    gap: "pb-4",
  },
} as const;

/** A dated list with a dot per event and the line between them. */
export default function MemberTimeline({
  items,
  size = "card",
}: {
  items: readonly TimelineItem[];
  size?: keyof typeof LOOK;
}) {
  const look = LOOK[size];
  return (
    <ol className={`m-0 flex list-none flex-col p-0 ${look.list}`}>
      {items.map((item, index) => (
        <li key={item.id} className={`grid gap-x-3.5 ${look.row}`}>
          <span className="text-ggc-caption text-ggc-ink-faint leading-5 whitespace-nowrap">
            {item.when}
          </span>
          <span
            aria-hidden="true"
            className="flex flex-col items-center self-stretch"
          >
            <span
              className={`rounded-ggc-pill mt-[5px] h-2.5 w-2.5 shrink-0 ${DOT[item.tone]}`}
            />
            <span
              className={`mt-1 w-px flex-auto ${
                index === items.length - 1 ? "bg-transparent" : "bg-ggc-line"
              }`}
            />
          </span>
          {/* #5797 review r2, M1: the hub card grows with its rows and no
              longer cuts off, so a long offer name or reason wraps instead. */}
          <span className={`flex min-w-0 flex-col ${look.gap}`}>
            <span className="text-ggc-body text-ggc-ink font-medium [overflow-wrap:anywhere]">
              {item.title}
            </span>
            {item.sub ? (
              <span className="text-ggc-caption text-ggc-ink-faint [overflow-wrap:anywhere]">
                {item.sub}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}
