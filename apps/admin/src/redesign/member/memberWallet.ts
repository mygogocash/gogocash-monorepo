import { cutMoney2, type MissingOrderClaim } from "@gogocash/contracts";

import type { WalletFreezeLogRow } from "@/lib/api/adminModulesApi";
import {
  ggcWithdrawableDisplay,
  mcbWalletDisplay,
  type McbWalletState,
} from "@/lib/cashbackTotals";
import {
  conversionGgcEarning,
  conversionUserEarning,
} from "@/lib/conversionFormat";
import {
  conversionStatusOverride,
  type ConversionStatusOverride,
} from "@/lib/conversionStatus";
import {
  CONVERSION_TYPE_META,
  classifyConversionType,
  referralBonusLineTitle,
  type ConversionType,
} from "@/lib/conversionType";

import {
  EMPTY_VALUE,
  formatDateTimeLine,
  formatDateTimeParts,
  formatMoney,
} from "../format";
import type { StatusTone } from "../ui/statusTones";

/**
 * Board 4A, "Wallet and conversions" (MemberC, conversions view): the five
 * wallet figures, the member's open claims, every conversion with the
 * resolved claims folded in, and the freeze state and log. Figures come from
 * the helpers the classic wallet tab uses, so the two pages agree.
 */

type Pill = { label: string; tone: StatusTone };

const thb = (amount: number | null | undefined) =>
  typeof amount === "number" && Number.isFinite(amount)
    ? formatMoney(cutMoney2(amount).toFixed(2))
    : EMPTY_VALUE;

/** The board's bare figure: "2,450.00", no currency. */
const bare = (amount: number) =>
  formatMoney(cutMoney2(amount).toFixed(2), "").trim();

const totalFor = (
  totals: readonly { status: string; totalTHB?: number | null }[] | null,
  status: string,
) => totals?.find((row) => row.status === status)?.totalTHB ?? 0;

export function walletStats(input: {
  totals: readonly { status: string; totalTHB?: number | null }[] | null;
  ggcNet: number | null;
  ggcPending: boolean;
  ggcError: boolean;
  frozen: boolean;
  mcb: McbWalletState;
}) {
  const ggcWords = ggcWithdrawableDisplay({
    netAmountTHB: input.ggcNet,
    isPending: input.ggcPending,
    isError: input.ggcError,
  });
  const mcb = mcbWalletDisplay(input.mcb);
  const detail = input.mcb.detail;
  return {
    // totalEarnedCashback's rule: the approved total.
    earned: thb(totalFor(input.totals, "approved")),
    ggc: {
      value:
        ggcWords === "…" || ggcWords === "Unavailable"
          ? ggcWords
          : thb(input.ggcNet),
      sub: input.frozen ? "wallet frozen" : "wallet not frozen",
    },
    // The classic tile's words and rows, with the board's thousands commas.
    mcb: {
      value: mcb.hasAmount ? thb(detail?.availableTHB) : mcb.headline,
      sub: mcb.caption,
      breakdown: mcb.hasAmount
        ? (
            [
              ["Total", detail?.totalMyCashbackTHB],
              ["Withdrawn (paid)", detail?.withdrawnTHB],
              ["On hold (pending)", detail?.pendingTHB],
            ] as const
          )
            .filter(
              ([, amount]) =>
                typeof amount === "number" && Number.isFinite(amount),
            )
            .map(([label, amount]) => ({ label, value: thb(amount) }))
        : [],
    },
    pending: thb(totalFor(input.totals, "pending")),
    rejected: thb(totalFor(input.totals, "rejected")),
  };
}

export type ClaimLine = {
  id: string;
  date: string;
  time: string;
  merchant: string;
  order: string;
  amount: string;
  status: Pill & { sub: string | null };
  by: { name: string; when: string } | null;
  action: "submit" | "open";
  href: string;
};

/** The member's open claims: New ones go to the partner, Submitted ones open. */
export function claimLines(claims: readonly MissingOrderClaim[]): ClaimLine[] {
  return claims.map((claim) => {
    const claimed = formatDateTimeParts(claim.submittedDate);
    const sent = claim.status === "under_review";
    return {
      id: claim.id,
      date: claimed.date,
      time: claimed.time,
      merchant: claim.merchantName || EMPTY_VALUE,
      order: `order ${claim.orderId || EMPTY_VALUE} · bought ${formatDateTimeParts(claim.purchaseDate).date}`,
      amount: thb(claim.orderAmount),
      status: sent
        ? { label: "Submitted", tone: "info", sub: "Waiting for the partner" }
        : { label: "New", tone: "warning", sub: null },
      by: claim.partnerSubmittedByName
        ? {
            name: claim.partnerSubmittedByName,
            when: claim.partnerSubmittedAt
              ? formatDateTimeLine(claim.partnerSubmittedAt)
              : "",
          }
        : null,
      action: sent ? "open" : "submit",
      href: `/missing-orders?claim=${encodeURIComponent(claim.id)}`,
    };
  });
}

/** A conversion row as the detail read sends it; reward rows carry more. */
export type ConversionInput = {
  conversion_id?: number | string | null;
  offer_name?: string | null;
  conversion_status?: string | null;
  sale_amount?: number | string | null;
  payout?: number | string | null;
  currency?: string | null;
  datetime_conversion?: string | Date | null;
  adv_sub1?: unknown;
  adv_sub2?: unknown;
  adv_sub3?: unknown;
  adv_sub4?: unknown;
  affiliate_remarks?: string | null;
  row_kind?: unknown;
  reward_kind?: unknown;
  quest_synthetic_reward?: unknown;
  reason?: unknown;
  reference?: unknown;
  given_by?: unknown;
  _id?: unknown;
  partner_reversal_kind?: unknown;
  /**
   * 18B (#4812, R119): `"referral_bonus"` on an inviter's referral bonus line.
   */
  partner_reversal_subject?: unknown;
  partner_reversal_open?: unknown;
  awaiting_partner_payment?: unknown;
};

export type ConversionLine = {
  key: string;
  n: string;
  id: string;
  offer: string;
  sub: string;
  type: Pill;
  status: Pill;
  sale: string;
  payout: string;
  ggc: string;
  user: string;
  date: string;
  time: string;
  note: string;
  /** For the date window; 0 when the row has no date. */
  at: number;
};

const TYPE_TONE: Record<ConversionType, StatusTone> = {
  affiliate: "neutral",
  quest: "info",
  referral: "plus",
  adjustment: "warning",
  prize: "gold",
  giveaway: "gold",
  compensation: "violet",
  take_back: "danger",
  restore: "plus",
  referral_take_back: "danger",
  referral_restore: "plus",
};

const STATUS_PILL: Record<string, Pill> = {
  approved: { label: "Approved", tone: "positive" },
  paid: { label: "Approved", tone: "positive" },
  pending: { label: "Pending", tone: "warning" },
  rejected: { label: "Rejected", tone: "danger" },
};

const statusPill = (status: string | null | undefined): Pill =>
  STATUS_PILL[String(status ?? "").toLowerCase()] ?? {
    label: String(status ?? EMPTY_VALUE),
    tone: "neutral",
  };

/** #3107: the board's tone for the Status words the API marks. */
const OVERRIDE_TONE: Record<ConversionStatusOverride["tone"], StatusTone> = {
  positive: "positive",
  pending: "warning",
  negative: "danger",
};

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : value == null ? "" : String(value);

const SYNTHETIC_OFFER: Record<string, string> = {
  referral_bonus_conversion: "Invite reward",
  reward_conversion_quest: "Quest reward",
};

function conversionLine(
  row: ConversionInput,
  systemFeePct: number,
): Omit<ConversionLine, "n"> {
  const type = classifyConversionType(row);
  const reward = row.row_kind === "reward";
  const line = row.row_kind === "partner_reversal";
  // 18B (#4812, R119): a referral bonus's take-back or give-back line is titled
  // for what it is, never by its offer name and never in the partner's words.
  const referralLine = referralBonusLineTitle(row);
  const override = conversionStatusOverride(row);
  const meta = CONVERSION_TYPE_META[type];
  const sale = Number(row.sale_amount ?? 0);
  const payout = Number(row.payout ?? 0);
  const when = formatDateTimeParts(row.datetime_conversion ?? null);
  const name = text(row.offer_name);
  return {
    key: line
      ? `pr-${text(row._id)}`
      : `c-${text(row.conversion_id)}-${when.date}-${when.time}`,
    id: text(row.conversion_id) || EMPTY_VALUE,
    offer: reward
      ? meta.label
      : (referralLine ?? SYNTHETIC_OFFER[name] ?? (name || EMPTY_VALUE)),
    sub: reward
      ? `${text(row.reason) || "No reason recorded"} · given by ${text(row.given_by) || "Not recorded"}`
      : referralLine
        ? text(row.reason)
        : line
          ? text(row.reason) || "Partner notice"
          : [row.adv_sub1, row.adv_sub2, row.adv_sub3, row.adv_sub4]
              .map(text)
              .filter(Boolean)
              .join(" · "),
    type: { label: meta.label, tone: TYPE_TONE[type] },
    status: override
      ? { label: override.label, tone: OVERRIDE_TONE[override.tone] }
      : statusPill(row.conversion_status),
    sale: Number.isFinite(sale) && sale > 0 ? bare(sale) : EMPTY_VALUE,
    payout: Number.isFinite(payout) ? bare(payout) : EMPTY_VALUE,
    ggc: bare(conversionGgcEarning({ payout, row_kind: row.row_kind })),
    user: bare(
      conversionUserEarning({
        payout,
        systemFeePct,
        offer_name: name,
        row_kind: row.row_kind,
      }),
    ),
    date: when.date,
    time: when.time,
    note:
      (reward ? text(row.reference) : text(row.affiliate_remarks)) ||
      EMPTY_VALUE,
    at: row.datetime_conversion
      ? new Date(row.datetime_conversion).getTime()
      : 0,
  };
}

function claimRow(claim: MissingOrderClaim): Omit<ConversionLine, "n"> {
  const rejected = claim.status === "rejected";
  const whenValue = claim.resolvedAt || claim.submittedDate;
  const when = formatDateTimeParts(whenValue);
  const by = claim.partnerSubmittedByName;
  return {
    key: `claim-${claim.id}`,
    id: EMPTY_VALUE,
    offer: claim.merchantName || EMPTY_VALUE,
    sub: `missing claim · order ${claim.orderId || EMPTY_VALUE}${by ? ` · submitted by ${by}` : ""}`,
    type: { label: "Missing claim", tone: "neutral" },
    status: statusPill(claim.status),
    sale: bare(Number(claim.orderAmount ?? 0)),
    payout: EMPTY_VALUE,
    ggc: EMPTY_VALUE,
    user: rejected ? "0.00" : EMPTY_VALUE,
    date: when.date,
    time: when.time,
    note:
      rejected && claim.rejectionReason
        ? `Partner: ${claim.rejectionReason}`
        : EMPTY_VALUE,
    at: whenValue ? new Date(whenValue).getTime() : 0,
  };
}

/**
 * Every conversion, newest first, with the member's resolved claims folded
 * in as the board draws them: an approved claim notes the conversion it
 * became; a rejected one (or an approved one with no conversion here) is a
 * row of its own.
 */
export function conversionLines(
  conversions: readonly ConversionInput[],
  systemFeePct: number,
  resolved: readonly MissingOrderClaim[],
): ConversionLine[] {
  const fromClaim = new Map<string, string>();
  const own: Omit<ConversionLine, "n">[] = [];
  const ids = new Set(conversions.map((row) => text(row.conversion_id)));
  for (const claim of resolved) {
    const tracked = (claim.trackedConversions ?? []).find((entry) =>
      ids.has(String(entry.conversionId)),
    );
    if (claim.status === "approved" && tracked) {
      const by = claim.partnerSubmittedByName;
      fromClaim.set(
        String(tracked.conversionId),
        `From missing claim${by ? ` · submitted by ${by}` : ""}`,
      );
    } else {
      own.push(claimRow(claim));
    }
  }
  const lines = [
    ...conversions.map((row) => {
      const line = conversionLine(row, systemFeePct);
      const note = fromClaim.get(line.id);
      return note ? { ...line, note } : line;
    }),
    ...own,
  ];
  return lines
    .map((line, index) => ({ line, index }))
    .sort((a, b) => b.line.at - a.line.at || a.index - b.index)
    .map(({ line }, index) => ({ ...line, n: String(index + 1) }));
}

export const CONVERSION_PERIODS = [
  "Last 30 days",
  "Last 3 months",
  "Last 6 months",
  "Last 12 months",
  "All time",
] as const;

const PERIOD_MONTHS: Record<string, number | null> = {
  "Last 3 months": 3,
  "Last 6 months": 6,
  "Last 12 months": 12,
  "All time": null,
};

export function filterConversions(
  lines: readonly ConversionLine[],
  filter: { type: string; status: string; period: string; search: string },
  now: Date,
): ConversionLine[] {
  let since = 0;
  if (filter.period === "Last 30 days") {
    since = now.getTime() - 30 * 86_400_000;
  } else {
    const months = PERIOD_MONTHS[filter.period];
    if (months) {
      const cutoff = new Date(now);
      cutoff.setMonth(cutoff.getMonth() - months);
      since = cutoff.getTime();
    }
  }
  const search = filter.search.trim().toLowerCase();
  return lines.filter(
    (line) =>
      (!filter.type || line.type.label === filter.type) &&
      (!filter.status || line.status.label === filter.status) &&
      (!since || line.at >= since) &&
      (!search ||
        [line.id, line.offer, line.sub].some((part) =>
          part.toLowerCase().includes(search),
        )),
  );
}

const roleWord = (role: string) => {
  const words = role.replace(/_/g, " ").trim();
  return words ? `${words[0]?.toUpperCase()}${words.slice(1)}` : words;
};

const byLine = (row: WalletFreezeLogRow) =>
  `${row.actor_label || EMPTY_VALUE}${row.actor_role ? ` · ${roleWord(row.actor_role)}` : ""}`;

export function freezeState(
  status: string | undefined,
  log: readonly WalletFreezeLogRow[],
): { frozen: boolean; status: string; pill: Pill; lastChange: string } {
  const frozen = status === "frozen";
  const latest = [...log].sort(
    (a, b) =>
      new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime(),
  )[0];
  return {
    frozen,
    status: frozen ? "Frozen" : "Not frozen",
    pill: frozen
      ? { label: "Frozen", tone: "danger" }
      : { label: "Can withdraw", tone: "positive" },
    lastChange: latest
      ? `${latest.action === "wallet.frozen" ? "Frozen" : "Unfrozen"} ${formatDateTimeLine(latest.occurred_at)}${latest.actor_label ? ` by ${latest.actor_label}` : ""}`
      : EMPTY_VALUE,
  };
}

export type FreezeLogLine = {
  id: string;
  date: string;
  time: string;
  action: Pill;
  reason: string;
  by: string;
};

export function freezeLogLines(
  log: readonly WalletFreezeLogRow[],
): FreezeLogLine[] {
  return log.map((row, index) => {
    const when = formatDateTimeParts(row.occurred_at);
    return {
      id: String(index),
      date: when.date,
      time: when.time,
      action:
        row.action === "wallet.frozen"
          ? { label: "Frozen", tone: "danger" }
          : { label: "Unfrozen", tone: "positive" },
      reason: row.reason || EMPTY_VALUE,
      by: byLine(row),
    };
  });
}
