import { FrameIcon, type FrameIconName } from "../frame/frameIcons";

type Tone = "plain" | "green" | "amber" | "red";

const TONE: Record<Tone, { box: string; value: string }> = {
  plain: { box: "border-ggc-line bg-ggc-surface", value: "text-ggc-ink" },
  green: {
    box: "border-ggc-accent-tint-line bg-ggc-accent-tint",
    value: "text-ggc-accent-strong",
  },
  amber: {
    box: "border-ggc-notice-line bg-ggc-notice",
    value: "text-ggc-warning",
  },
  // design-ok: #FFF8F5 and #F3C2AE are the board's red stat fill and line;
  // dark mixes the danger ink into the dark fill for the line (#5705).
  red: {
    box: "border-[#F3C2AE] dark:border-[color-mix(in_srgb,var(--color-ggc-danger)_60%,var(--color-ggc-danger-soft))] bg-[#FFF8F5] dark:bg-ggc-danger-soft",
    value: "text-ggc-danger",
  },
};

/**
 * The member board's figure card (isStats): an icon and label, the figure in
 * its tone with a caption beside or under it, and an optional breakdown.
 */
export default function MemberStat({
  icon,
  label,
  value,
  sub,
  tone = "plain",
  inline = true,
  chevron = false,
  breakdown,
  className = "",
}: {
  icon: FrameIconName;
  label: string;
  value: string;
  sub?: string;
  tone?: Tone;
  inline?: boolean;
  /** Drawn as a link; nothing opens from it yet. */
  chevron?: boolean;
  breakdown?: readonly { label: string; value: string }[];
  className?: string;
}) {
  const look = TONE[tone];
  return (
    <div
      className={`rounded-ggc-xl flex flex-col gap-1 border px-4 py-3.5 ${look.box} ${className}`}
    >
      <span className="text-ggc-body text-ggc-ink-muted flex items-center gap-1.5">
        <FrameIcon name={icon} size={16} className="shrink-0" />
        <span className="flex-auto">{label}</span>
        {chevron ? (
          <FrameIcon name="chevronRight" size={16} strokeWidth={2} />
        ) : null}
      </span>
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className={`text-ggc-section-title font-bold ${look.value}`}>
          {value}
        </span>
        {sub && inline ? (
          <span className="text-ggc-caption text-ggc-ink-faint">{sub}</span>
        ) : null}
      </span>
      {sub && !inline ? (
        <span className="text-ggc-caption text-ggc-ink-faint">{sub}</span>
      ) : null}
      {breakdown && breakdown.length > 0 ? (
        <div className="border-ggc-line mt-1.5 flex flex-col gap-0.5 border-t pt-2">
          {breakdown.map((row) => (
            <div
              key={row.label}
              className="text-ggc-caption flex justify-between gap-2 leading-[18px]"
            >
              <span className="text-ggc-ink-muted">{row.label}</span>
              <span className="text-ggc-ink font-medium">{row.value}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
