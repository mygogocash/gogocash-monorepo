import type { ReactNode } from "react";

import type { DateInput } from "@/lib/dateFormat";

import { formatDateTimeParts, formatMoney } from "../format";
import { IconButton } from "./Button";
import StatusPill from "./StatusPill";

export type ReviewCardMember = {
  /** Shown bold: "somchai.p". */
  username: string;
  /** The 24-character user ID, in mono. */
  userId: string;
  /** "Thailand (TH)". */
  country: string;
};

export type ReviewCardProps = {
  member: ReviewCardMember;
  /** The reward type: "Giveaway", "Prize", "Compensation". */
  type: string;
  reference?: string;
  /** Exact decimal string or number; printed as "30.00 THB". */
  amount: number | string;
  currency?: string;
  /** The paid date and time; a `yyyy-mm-dd` string is a date with no time. */
  paidAt?: DateInput;
  /**
   * The moment the pill compares with: "Scheduled" after it, "Now" at or
   * before it (or with no paid date). Pass one value for the whole list.
   */
  now: Date | number;
  /** The signed-in admin: "admin.ad (you)". */
  givenBy: string;
  reason: string;
  onRemove: () => void;
  /** Defaults to "Remove <username> from the list". */
  removeLabel?: string;
};

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Milliseconds for the paid moment; a date-only value counts from its local midnight. */
function paidTime(value: DateInput): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") {
    const day = DATE_ONLY.exec(value);
    if (day) return new Date(+day[1], +day[2] - 1, +day[3]).getTime();
  }
  const time = (value instanceof Date ? value : new Date(value)).getTime();
  return Number.isNaN(time) ? null : time;
}

const DOT = <span className="text-ggc-ink-muted">·</span>;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-8 grid-cols-[96px_minmax(0,1fr)] items-start gap-3">
      <dt className="text-ggc-ink-muted m-0 pt-1.5">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 pt-1.5">
        {children}
      </dd>
    </div>
  );
}

/**
 * The ReviewCard card: one reviewed reward in the "Ready to give" list, on
 * `accent-tint`. Member, payout, amount and paid date on the left; given by and
 * reason on the right; a 32px remove button top right. No edit or give
 * control: remove the card and review the reward again.
 */
export default function ReviewCard({
  member,
  type,
  reference,
  amount,
  currency = "THB",
  paidAt,
  now,
  givenBy,
  reason,
  onRemove,
  removeLabel,
}: ReviewCardProps) {
  const paid = paidTime(paidAt);
  const nowTime = typeof now === "number" ? now : now.getTime();
  const scheduled = paid !== null && paid > nowTime;
  const { date, time } = formatDateTimeParts(paidAt);

  return (
    <div className="rounded-ggc-xl border-ggc-accent-tint-line bg-ggc-accent-tint font-ggc text-ggc-body text-ggc-ink relative grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-x-8 border py-3 pr-13 pl-4 tabular-nums">
      <dl className="m-0 flex min-w-0 flex-col gap-0.5">
        <Row label="Member">
          {/* Each part stays whole and keeps its dot, so a wrapped line never starts with one. */}
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            {/* data-personal: "Copy for AI" removes it (#5862 P-L5). */}
            <span data-personal="" className="font-bold">
              {member.username}
            </span>
            {DOT}
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="font-ggc-mono text-ggc-id-body">
              {member.userId}
            </span>
            {DOT}
          </span>
          <span className="whitespace-nowrap">{member.country}</span>
        </Row>
        <Row label="Payout">
          <span>{type}</span>
          {reference ? (
            <>
              {DOT}
              <span className="[overflow-wrap:anywhere]">{reference}</span>
            </>
          ) : null}
        </Row>
        <Row label="Amount">
          <span className="font-bold">{formatMoney(amount, currency)}</span>
        </Row>
        <Row label="Paid date">
          {paid !== null ? (
            <>
              <span>{date}</span>
              {time ? (
                <>
                  {DOT}
                  <span>{time}</span>
                </>
              ) : null}
            </>
          ) : null}
          <StatusPill status={scheduled ? "Scheduled" : "Now"} />
        </Row>
      </dl>
      <dl className="m-0 flex min-w-0 flex-col gap-0.5">
        <Row label="Given by">
          <span>{givenBy}</span>
        </Row>
        <Row label="Reason">
          <span className="[overflow-wrap:anywhere]">{reason}</span>
        </Row>
      </dl>
      <IconButton
        label={removeLabel ?? `Remove ${member.username} from the list`}
        icon="close"
        size={32}
        onClick={onRemove}
        className="absolute top-2.5 right-2.5"
      />
    </div>
  );
}
