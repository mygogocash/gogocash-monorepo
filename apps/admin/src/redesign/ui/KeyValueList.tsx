import type { ReactNode } from "react";

import { CopyButton } from "./IdCopy";
import StatusPill from "./StatusPill";
import type { StatusName } from "./statusTones";

export type KeyValueItem = {
  label: string;
  /** Omit for a pill-only row (Partner status). */
  value?: ReactNode;
  /** `id-body` mono: IDs, order numbers, conversion IDs, account numbers, links. Never phones or names. */
  mono?: boolean;
  /**
   * Adds the copy button at the row end (28px, a 44px touch target below
   * 768px), named by `copyLabel` ("Copy order ID"). Only on IDs and amounts,
   * plus the Member block's email and phone.
   */
  copy?: { text: string; label: string };
  /** A status pill after the value. */
  pill?: StatusName;
  /** `muted` for "No proof attached"; `accent` for an amount the member can withdraw. */
  tone?: "muted" | "accent";
};

export type KeyValuePart = {
  /** Shown in `body-strong` above the group. */
  title?: string;
  items: readonly KeyValueItem[];
};

type Props = {
  /** The block's card title, an `h3`, in sentence case. */
  title?: string;
  parts: readonly KeyValuePart[];
  /** One label width across a panel: 128 (Page 5), 140 (IdCopy), 170 (MyCashback profile). */
  labelWidth?: 128 | 140 | 170;
};

/**
 * The label stacks over the value below 400px, where a 170px label left a
 * value about 98px wide at 360px (#5707); from 400px the label column is the
 * chosen width.
 */
const ROW_COLUMNS = {
  128: "grid-cols-1 min-[400px]:grid-cols-[128px_minmax(0,1fr)]",
  140: "grid-cols-1 min-[400px]:grid-cols-[140px_minmax(0,1fr)]",
  170: "grid-cols-1 min-[400px]:grid-cols-[170px_minmax(0,1fr)]",
};

const VALUE_TONE = {
  muted: "text-ggc-ink-muted",
  accent: "text-ggc-accent-strong",
};

function Row({
  item,
  labelWidth,
}: {
  item: KeyValueItem;
  labelWidth: 128 | 140 | 170;
}) {
  const hasValue =
    item.value !== undefined && item.value !== null && item.value !== "";
  const valueText = `${item.mono ? "font-ggc-mono text-ggc-id-body" : "text-ggc-body"} ${
    item.tone ? VALUE_TONE[item.tone] : "text-ggc-ink"
  } [overflow-wrap:anywhere]`;
  return (
    <div
      className={`grid min-h-8 items-center gap-2 ${ROW_COLUMNS[labelWidth]}`}
    >
      <dt className="text-ggc-body text-ggc-ink-muted">{item.label}</dt>
      <dd className="m-0 grid min-w-0 grid-cols-[minmax(0,1fr)_28px] items-center gap-2 max-md:grid-cols-[minmax(0,1fr)_44px]">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          {hasValue ? <span className={valueText}>{item.value}</span> : null}
          {item.pill ? <StatusPill status={item.pill} /> : null}
        </span>
        {item.copy ? (
          <CopyButton
            value={item.copy.text}
            label={item.copy.label}
            size={28}
          />
        ) : null}
      </dd>
    </div>
  );
}

/**
 * The KeyValueList card: one record's facts in a bordered block, label left,
 * value right, the copy button in its own 28px column (44px below 768px). Groups after the first
 * start with a hairline; from about 632px the rows flow into two columns.
 */
export default function KeyValueList({
  title,
  parts,
  labelWidth = 128,
}: Props) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      {title ? (
        <h3 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          {title}
        </h3>
      ) : null}
      <div className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex min-w-0 flex-col border px-4 py-1">
        {parts.map((part, index) => (
          <div
            key={part.title ?? index}
            className={`flex flex-col gap-1.5 py-3 ${index > 0 ? "border-ggc-line border-t" : ""}`}
          >
            {part.title ? (
              <span className="text-ggc-body text-ggc-ink font-bold">
                {part.title}
              </span>
            ) : null}
            <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-8 gap-y-0.5">
              {part.items.map((item) => (
                <Row key={item.label} item={item} labelWidth={labelWidth} />
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}
