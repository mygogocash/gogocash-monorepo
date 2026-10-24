/**
 * Read-only view of one member for redesign Page 3, slice 1 (the hub and
 * profile). Figures come from the same helpers and fields the current member
 * page already shows.
 *
 * Left out on purpose, because those APIs are not on main: the activity
 * timeline, the sign-in log (including a Last login stat), score history, and
 * the invite QR. Missing-claim rows stay out with them (#3481).
 */
import { cutMoney2 } from "@gogocash/contracts";
import { parsePhoneNumberFromString } from "libphonenumber-js";

import {
  ggcWithdrawableDisplay,
  mcbWalletDisplay,
  totalEarnedCashback,
  type McbWalletState,
} from "@/lib/cashbackTotals";
import { tierFromScore } from "@/lib/creditTier";
import { marketDisplayName, parseMarketFilter } from "@/lib/marketFilter";
import { formatDate } from "@/lib/dateFormat";
import { CYCLE_LABEL, planCycle } from "@/lib/subscriptionCycle";
import type { Subscription, UserMembership } from "@/types/adminModules";
import { formatPhoneDisplay } from "@/utils/helper";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import { isOpenRequest, withdrawPill } from "../withdraw/withdrawModel";
import type { WithdrawPill } from "../withdraw/withdrawModel";

/** The current page treats this fullName as "the record was wiped". */
export const DELETED_MEMBER_NAME = "User data deleted";

const NOT_APPLICABLE = "Not applicable (MyCashback account)";

export const DELETE_NOTE =
  "Permanently removes this member's personal data and activity from the admin view. This can't be undone.";

export type MemberPill = WithdrawPill;

export type MemberWithdrawal = {
  id: string;
  status: string;
  createdAt: string | Date;
  amountNet: number | null;
  amountTotal: number | null;
  wallet: "GGC" | "MCB";
  destination: string;
};

export type MemberMyCashback = {
  buyerId?: string | null;
  publisherId?: unknown;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  emailVerified?: boolean;
  phoneNumber?: string | null;
  phoneNumberVerified?: boolean;
  gender?: string | null;
  dateOfBirth?: string | Date | null;
  lineIdentity?: string | null;
  facebookIdentity?: string | null;
  instagramIdentity?: string | null;
  twitterIdentity?: string | null;
  rating?: number | null;
  creditScoreType?: number | null;
  binded?: boolean;
  banned?: boolean;
  bannedNote?: string | null;
  note?: string | null;
  address?: string | null;
  city?: string | null;
  zipCode?: string | null;
  isReSeller?: boolean;
  buyerTokenPreview?: string | null;
  createdAt?: string | Date | null;
  updatedAt?: string | Date | null;
  flags?: {
    hasRequestTNGDToken?: boolean;
    isRedirectedFromBrowser?: boolean;
  } | null;
  metadata?: {
    currentLanguage?: string | null;
    firstTimeBonusAmount?: number | null;
    gotFirstTimeBonus?: boolean;
    joinedStairSequenceBonus?: boolean;
    joinedStairSequenceBonusAt?: string | Date | null;
    joinedVipBonus?: boolean;
    joinedVipBonusAt?: string | Date | null;
    expiredVipBonusAt?: string | Date | null;
  } | null;
  balance?: readonly {
    _id?: string;
    amount?: number | null;
    currency?: string | null;
    countryCode?: string | null;
    lastUpdated?: string | Date | null;
  }[];
};

export type MemberUser = {
  _id?: string;
  username?: string;
  email?: string;
  emails?: string[];
  emailMcb?: string;
  hasLinkedMyCashback?: boolean;
  mobile?: string;
  mobiles?: string[];
  fullName?: string;
  firstName?: string;
  lastName?: string;
  gender?: string;
  birthdate?: string;
  wallet?: string;
  createdAt?: string;
  updatedAt?: string;
  buyerId?: string;
  publisherId?: string;
  streetAddress?: string;
  city?: string;
  country?: string;
  zipCode?: string;
  creditScore?: number | null;
  subscriptionPlan?: string;
  emailVerified?: boolean;
  phoneVerified?: boolean;
};

export type WalletRead =
  | { state: "loading" }
  | { state: "unknown" }
  | { state: "active" }
  | {
      state: "frozen";
      /** Null while the log has not answered, or the newest row is not a freeze. */
      reason: string | null;
      reasonError: boolean;
    };

export type ReferralRead =
  | { state: "loading" }
  | { state: "error" }
  | {
      state: "ready";
      friends: number;
      conversions: number;
      earned: number;
      inviteUrl: string | null;
    };

export type MemberSource = {
  routeUserId: string;
  fromMyCashback: boolean;
  creditScoreEnabled: boolean;
  gogoPassEnabled: boolean;
  user: MemberUser | null;
  myCashbackOnly: boolean;
  totals: readonly { status: string; totalTHB?: number | null }[] | null;
  withdrawals: readonly MemberWithdrawal[];
  ggcPending: boolean;
  ggcError: boolean;
  ggcNet: number | null;
  mcb: McbWalletState;
  myCashback: MemberMyCashback | null;
  myCashbackState: "loading" | "error" | "ready";
  membership: UserMembership | null;
  subscription: Subscription | null;
  wallet: WalletRead;
  referral: ReferralRead;
};

export type HubRow = {
  label: string;
  value: string;
  strong?: boolean;
  mono?: boolean;
  pill?: MemberPill;
  aside?: string;
  copy?: { text: string; label: string };
  sub?: string;
};

export type HeaderStat = {
  label: string;
  value: string;
  pill?: MemberPill;
};

export type AttentionItem = {
  id: string;
  title: string;
  sub: string;
  amount: string;
};

export type HubCard =
  | { kind: "attention"; count: string; items: readonly AttentionItem[] }
  | { kind: "profile"; rows: readonly HubRow[] }
  | { kind: "benefits"; rows: readonly HubRow[] }
  | { kind: "wallet"; hero: string; heroSub: string; rows: readonly HubRow[] }
  | {
      kind: "withdrawals";
      pendingCount: string | null;
      rows: readonly HubRow[];
    }
  | { kind: "referrals"; rows: readonly HubRow[] }
  | { kind: "delete" };

export type MemberHubModel = {
  heading: string;
  initials: string;
  subtitle: string;
  deleted: boolean;
  stats: readonly HeaderStat[];
  cards: readonly HubCard[];
};

export type ProfileField = {
  label: string;
  value: string;
  mono?: boolean;
  copy?: { text: string; label: string };
  pill?: MemberPill;
};

export type ProfileCard = {
  title: string;
  fields: readonly ProfileField[];
};

export type ContactLine = { display: string; copy: string };

export type BalanceLine = {
  id: string;
  amount: string;
  currency: string;
  country: string;
  updated: string;
};

export type MyCashbackBlock =
  | { state: "loading" }
  | { state: "error" }
  | { state: "empty" }
  | {
      state: "ready";
      fields: readonly ProfileField[];
      bonuses: readonly ProfileField[];
      balances: readonly BalanceLine[];
    };

export type MemberProfileModel = {
  heading: string;
  deleted: boolean;
  userId: string;
  wallet: string | null;
  emails: readonly ContactLine[];
  emailPill: MemberPill | null;
  legacyEmail: { value: string; linked: boolean } | null;
  phones: readonly ContactLine[];
  phonePill: MemberPill | null;
  legacyPhone: ContactLine | null;
  cards: readonly ProfileCard[];
  myCashback: MyCashbackBlock;
  linkedMyCashback: boolean;
};

/**
 * The name General information already shows: `fullName`, otherwise first and
 * last. #3667 has not chosen a source, so nothing else is consulted.
 */
export function memberFullName(user: MemberUser | null | undefined): string {
  if (!user) return "";
  return (
    user.fullName?.trim() ||
    [user.firstName, user.lastName].filter(Boolean).join(" ")
  );
}

export function memberHeading(user: MemberUser | null | undefined): string {
  return memberFullName(user) || user?.username?.trim() || "Member";
}

export function memberInitials(heading: string): string {
  const words = heading.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (!first) return "?";
  const second = words[1];
  if (!second) return first.slice(0, 2).toUpperCase();
  return `${first[0] ?? ""}${second[0] ?? ""}`.toUpperCase();
}

/** Cut, then the guide's `1,290.00 THB`. Unreadable input is an em dash. */
export function memberMoney(amount: number | null | undefined): string {
  if (typeof amount !== "number" || !Number.isFinite(amount))
    return EMPTY_VALUE;
  return formatMoney(cutMoney2(amount).toFixed(2));
}

export function memberMoneyCode(
  amount: number | null | undefined,
  currency: string | null | undefined,
): string {
  if (typeof amount !== "number" || !Number.isFinite(amount))
    return EMPTY_VALUE;
  const code = currency?.trim() || "THB";
  return formatMoney(cutMoney2(amount).toFixed(2), code);
}

/**
 * A stored phone, shown the way the current page shows it: a leading `+`
 * stays international, and a number without a dial code is not given one.
 */
export function displayPhone(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("+")) {
    const parsed = parsePhoneNumberFromString(trimmed);
    return parsed?.isValid() ? parsed.formatInternational() : trimmed;
  }
  return formatPhoneDisplay(trimmed) || trimmed;
}

function emailsOf(user: MemberUser | null): string[] {
  if (!user) return [];
  if (Array.isArray(user.emails) && user.emails.length > 0) {
    return user.emails.map((value) => value.trim()).filter(Boolean);
  }
  const single = user.email?.trim();
  return single ? [single] : [];
}

function mobilesOf(user: MemberUser | null): string[] {
  if (!user) return [];
  if (Array.isArray(user.mobiles) && user.mobiles.length > 0) {
    return user.mobiles.map((value) => value.trim()).filter(Boolean);
  }
  const single = user.mobile?.trim();
  return single ? [single] : [];
}

function verifiedPill(verified: boolean | undefined): MemberPill | null {
  if (verified === true) return { status: "Verified" };
  if (verified === false) return { status: "Unverified" };
  return null;
}

function standing(fromMyCashback: boolean): string {
  return fromMyCashback ? NOT_APPLICABLE : EMPTY_VALUE;
}

function tierPill(score: number): MemberPill {
  const tier = tierFromScore(score);
  switch (tier) {
    case "gold":
      return { status: "Gold tier" };
    case "bronze":
      return { label: "Bronze tier", tone: "neutral" };
    case "silver":
      return { label: "Silver tier", tone: "neutral" };
    case "platinum":
      return { label: "Platinum tier", tone: "neutral" };
    default: {
      const unreachable: never = tier;
      return unreachable;
    }
  }
}

function statusPill(status: string): MemberPill | undefined {
  if (status === "active") return { status: "Active" };
  if (!status) return undefined;
  return {
    label: status.charAt(0).toUpperCase() + status.slice(1),
    tone: "neutral",
  };
}

function cycleText(planName: string | undefined): string | null {
  const name = planName?.trim();
  if (!name) return null;
  return CYCLE_LABEL[planCycle(name)];
}

function marketLine(country: string | undefined): string | null {
  const raw = country?.trim();
  if (!raw) return null;
  const iso = parseMarketFilter(raw);
  if (!iso) return raw;
  const name = marketDisplayName(iso);
  return name.toUpperCase() === iso ? iso : `${name} (${iso})`;
}

function asIso(value: string | Date | null | undefined): string | undefined {
  if (!value) return undefined;
  return value instanceof Date ? value.toISOString() : value;
}

function textOrDash(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : EMPTY_VALUE;
}

function publisherIdOf(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object" && "$oid" in value) {
    const oid = (value as { $oid?: unknown }).$oid;
    return typeof oid === "string" && oid.trim() ? oid.trim() : null;
  }
  return null;
}

function yesNo(value: boolean | undefined): string {
  if (value === true) return "Yes";
  if (value === false) return "No";
  return EMPTY_VALUE;
}

function field(
  label: string,
  value: string,
  extra?: Omit<ProfileField, "label" | "value">,
): ProfileField {
  return { label, value, ...extra };
}

function copyField(
  label: string,
  value: string | null | undefined,
  copyLabel: string,
  mono = false,
): ProfileField {
  const text = value?.trim() || "";
  return field(label, text || EMPTY_VALUE, {
    mono: mono && Boolean(text),
    copy: text ? { text, label: copyLabel } : undefined,
  });
}

/** Same GoGoCash withdrawable words as the current tile, with guide commas. */
export function ggcHero(source: MemberSource): string {
  const words = ggcWithdrawableDisplay({
    netAmountTHB: source.ggcNet,
    isPending: source.ggcPending,
    isError: source.ggcError,
  });
  if (words === "…" || words === "Unavailable") return words;
  return memberMoney(source.ggcNet);
}

function mcbSub(source: MemberSource): string {
  const display = mcbWalletDisplay(source.mcb);
  if (display.headline === "…") return "";
  if (display.hasAmount) {
    return `+ ${memberMoney(source.mcb.detail?.availableTHB)} in the MyCashback wallet`;
  }
  if (display.headline === "Unclaimed") return "MyCashback account unclaimed";
  if (display.headline === "Not linked") return "MyCashback wallet not linked";
  return "MyCashback wallet unavailable";
}

function pendingTotal(source: MemberSource): number {
  const amount = source.totals?.find(
    (row) => row.status === "pending",
  )?.totalTHB;
  return typeof amount === "number" && Number.isFinite(amount) ? amount : 0;
}

function contactStat(
  emailVerified: boolean | undefined,
  phoneVerified: boolean | undefined,
): string | null {
  if (emailVerified == null && phoneVerified == null) return null;
  if (emailVerified === true && phoneVerified === true) return "Verified";
  if (emailVerified === false && phoneVerified !== false)
    return "Email unverified";
  if (phoneVerified === false && emailVerified !== false)
    return "Phone unverified";
  if (emailVerified === false && phoneVerified === false) return "Unverified";
  if (emailVerified === true) return "Email verified";
  return "Phone verified";
}

function headerStats(
  source: MemberSource,
  user: MemberUser | null,
): HeaderStat[] {
  const stats: HeaderStat[] = [];
  const market = marketLine(user?.country);
  if (market) stats.push({ label: "Market", value: market });

  const created =
    user?.createdAt ??
    (source.myCashbackOnly ? asIso(source.myCashback?.createdAt) : undefined);
  if (created) {
    stats.push({ label: "Member since", value: formatDate(created) });
  }

  if (source.gogoPassEnabled) {
    const membership = source.membership;
    stats.push(
      membership
        ? {
            label: "Membership",
            value: membership.tierName || EMPTY_VALUE,
            pill: statusPill(membership.status),
          }
        : { label: "Membership", value: standing(source.fromMyCashback) },
    );
  }

  const contacts = contactStat(user?.emailVerified, user?.phoneVerified);
  if (contacts) stats.push({ label: "Email and phone", value: contacts });

  stats.push({
    label: "MyCashback",
    value: user?.hasLinkedMyCashback === true ? "Linked" : "Not linked",
  });

  if (source.creditScoreEnabled) {
    const score = user?.creditScore;
    stats.push(
      typeof score === "number" && Number.isFinite(score)
        ? { label: "Credit score", value: String(score), pill: tierPill(score) }
        : { label: "Credit score", value: standing(source.fromMyCashback) },
    );
  }
  return stats;
}

function profileRows(source: MemberSource, user: MemberUser | null): HubRow[] {
  const emails = emailsOf(user);
  const phones = mobilesOf(user);
  const firstEmail = emails[0];
  const firstPhone = phones[0];
  const buyer =
    user?.buyerId?.trim() ||
    (source.myCashbackOnly ? source.myCashback?.buyerId?.trim() : "") ||
    "";
  return [
    {
      label: "Email",
      value: firstEmail ?? EMPTY_VALUE,
      pill: verifiedPill(user?.emailVerified) ?? undefined,
      aside: emails.length > 1 ? `+${emails.length - 1} more` : undefined,
      copy: firstEmail ? { text: firstEmail, label: "Copy email" } : undefined,
    },
    {
      label: "Phone",
      value: firstPhone ? displayPhone(firstPhone) : EMPTY_VALUE,
      pill: verifiedPill(user?.phoneVerified) ?? undefined,
      aside: phones.length > 1 ? `+${phones.length - 1} more` : undefined,
      copy: firstPhone ? { text: firstPhone, label: "Copy phone" } : undefined,
    },
    {
      label: "User ID",
      value: source.routeUserId || EMPTY_VALUE,
      mono: Boolean(source.routeUserId),
      copy: source.routeUserId
        ? { text: source.routeUserId, label: "Copy user ID" }
        : undefined,
    },
    {
      label: "MyCashback",
      value: user?.hasLinkedMyCashback === true ? "Linked" : "Not linked",
      aside: user?.hasLinkedMyCashback === true && buyer ? buyer : undefined,
    },
  ];
}

function benefitsRows(source: MemberSource, user: MemberUser | null): HubRow[] {
  const rows: HubRow[] = [];
  if (source.gogoPassEnabled) {
    const membership = source.membership;
    rows.push(
      membership
        ? {
            label: "GoGoPass",
            value: membership.tierName || EMPTY_VALUE,
            pill: statusPill(membership.status),
          }
        : { label: "GoGoPass", value: standing(source.fromMyCashback) },
    );
    const next = source.subscription?.nextBillingDate;
    if (next) {
      rows.push({
        label: "Next billing",
        value: `${formatDateTimeLine(next)} · ${memberMoney(source.subscription?.amount)}`,
      });
    }
    const cycle =
      cycleText(source.subscription?.planName) ??
      cycleText(user?.subscriptionPlan);
    rows.push(
      cycle
        ? {
            label: "Subscription",
            value: cycle,
            pill:
              source.subscription?.status === "active"
                ? { status: "Active" }
                : undefined,
          }
        : { label: "Subscription", value: standing(source.fromMyCashback) },
    );
  }
  if (source.creditScoreEnabled) {
    const score = user?.creditScore;
    rows.push(
      typeof score === "number" && Number.isFinite(score)
        ? {
            label: "Credit score",
            value: String(score),
            strong: true,
            pill: tierPill(score),
          }
        : { label: "Credit score", value: standing(source.fromMyCashback) },
    );
  }
  return rows;
}

function walletRows(source: MemberSource): HubRow[] {
  const wallet = source.wallet;
  let walletRow: HubRow;
  if (wallet.state === "loading") {
    walletRow = { label: "Wallet", value: "…" };
  } else if (wallet.state === "unknown") {
    walletRow = { label: "Wallet", value: "Unavailable" };
  } else if (wallet.state === "frozen") {
    walletRow = {
      label: "Wallet",
      value: "Frozen",
      pill: { status: "Frozen" },
      sub: wallet.reasonError
        ? "Could not load the freeze reason."
        : (wallet.reason ?? undefined),
    };
  } else {
    walletRow = {
      label: "Wallet",
      value: "Not frozen",
      pill: { status: "Can withdraw" },
    };
  }
  return [
    {
      label: "Cashback earned",
      value: memberMoney(
        totalEarnedCashback({ totalsByStatusAndCurrency: source.totals }),
      ),
    },
    { label: "Waiting on partners", value: memberMoney(pendingTotal(source)) },
    walletRow,
  ];
}

function byNewest(rows: readonly MemberWithdrawal[]): MemberWithdrawal[] {
  return [...rows].sort((left, right) => {
    const a = new Date(left.createdAt).getTime();
    const b = new Date(right.createdAt).getTime();
    return (Number.isNaN(b) ? 0 : b) - (Number.isNaN(a) ? 0 : a);
  });
}

function withdrawalRow(row: MemberWithdrawal): HubRow {
  const destination = row.destination.trim();
  const asked =
    typeof row.amountTotal === "number"
      ? `asked ${memberMoney(row.amountTotal)}`
      : "";
  return {
    label: formatDateTimeLine(row.createdAt),
    value: memberMoney(row.amountNet),
    strong: true,
    pill: withdrawPill(row.status),
    sub: [row.wallet, destination, asked].filter(Boolean).join(" · "),
  };
}

function attentionItems(rows: readonly MemberWithdrawal[]): AttentionItem[] {
  return byNewest(rows)
    .filter((row) => isOpenRequest(row.status))
    .map((row) => {
      const asked =
        typeof row.amountTotal === "number"
          ? memberMoney(row.amountTotal)
          : EMPTY_VALUE;
      const destination = row.destination.trim();
      const to = destination ? ` to ${destination}` : "";
      const waiting =
        row.status.trim().toLowerCase() === "awaiting_payout_details";
      return {
        id: row.id,
        title: waiting
          ? "Withdrawal waiting for payout details"
          : "Withdrawal waiting for review",
        sub: `Asked ${asked} on ${formatDateTimeLine(row.createdAt)} · ${row.wallet} wallet${to}`,
        amount: `${memberMoney(row.amountNet)} to send`,
      };
    });
}

function referralRows(referral: ReferralRead): HubRow[] {
  if (referral.state === "loading") {
    return [{ label: "Referrals", value: "…" }];
  }
  if (referral.state === "error") {
    return [{ label: "Referrals", value: "Could not load" }];
  }
  return [
    { label: "Friends joined", value: String(referral.friends) },
    { label: "Their conversions", value: String(referral.conversions) },
    {
      label: "Earned from invites",
      value: memberMoney(referral.earned),
      strong: true,
    },
    referral.inviteUrl
      ? {
          label: "Invite link",
          value: referral.inviteUrl,
          mono: true,
          copy: { text: referral.inviteUrl, label: "Copy invite link" },
        }
      : { label: "Invite link", value: EMPTY_VALUE },
  ];
}

function countLabel(count: number, word: string): string {
  return `${count} ${word}`;
}

export function buildMemberHub(source: MemberSource): MemberHubModel {
  const user = source.user;
  const heading = memberHeading(user);
  const subtitle = [user?.username?.trim(), emailsOf(user)[0]]
    .filter(Boolean)
    .join(" · ");
  const open = attentionItems(source.withdrawals);
  const pending = source.withdrawals.filter(
    (row) => row.status.trim().toLowerCase() === "pending",
  ).length;
  const cards: HubCard[] = [];
  if (open.length > 0) {
    cards.push({
      kind: "attention",
      count: countLabel(open.length, "to handle"),
      items: open,
    });
  }
  cards.push({ kind: "profile", rows: profileRows(source, user) });
  if (source.creditScoreEnabled || source.gogoPassEnabled) {
    cards.push({ kind: "benefits", rows: benefitsRows(source, user) });
  }
  cards.push({
    kind: "wallet",
    hero: ggcHero(source),
    heroSub: mcbSub(source),
    rows: walletRows(source),
  });
  cards.push({
    kind: "withdrawals",
    pendingCount: pending > 0 ? countLabel(pending, "pending") : null,
    rows: byNewest(source.withdrawals).slice(0, 5).map(withdrawalRow),
  });
  cards.push({ kind: "referrals", rows: referralRows(source.referral) });
  cards.push({ kind: "delete" });
  return {
    heading,
    initials: memberInitials(heading),
    subtitle,
    deleted: user?.fullName === DELETED_MEMBER_NAME,
    stats: headerStats(source, user),
    cards,
  };
}

function accountIds(source: MemberSource, user: MemberUser | null) {
  return {
    buyer: user?.buyerId?.trim() || source.myCashback?.buyerId?.trim() || "",
    publisher:
      user?.publisherId?.trim() ||
      publisherIdOf(source.myCashback?.publisherId) ||
      "",
    created:
      user?.createdAt ??
      (source.myCashbackOnly ? asIso(source.myCashback?.createdAt) : undefined),
    updated:
      user?.updatedAt ??
      (source.myCashbackOnly ? asIso(source.myCashback?.updatedAt) : undefined),
  };
}

function generalCards(
  source: MemberSource,
  user: MemberUser | null,
): ProfileCard[] {
  const cards: ProfileCard[] = [
    {
      title: "Name",
      fields: [
        copyField("Full name", memberFullName(user), "Copy full name"),
        copyField("First name", user?.firstName, "Copy first name"),
        copyField("Last name", user?.lastName, "Copy last name"),
        copyField("Username", user?.username, "Copy username"),
      ],
    },
    {
      title: "Personal and address",
      fields: [
        field(
          "Birth date",
          user?.birthdate ? formatDate(user.birthdate) : EMPTY_VALUE,
        ),
        field("Gender", textOrDash(user?.gender)),
        field("Address", textOrDash(user?.streetAddress)),
        field("City", textOrDash(user?.city)),
        field("Country", textOrDash(user?.country)),
        field("Zip code", textOrDash(user?.zipCode)),
      ],
    },
  ];
  if (source.creditScoreEnabled || source.gogoPassEnabled) {
    const fields: ProfileField[] = [];
    if (source.creditScoreEnabled) {
      const score = user?.creditScore;
      fields.push(
        typeof score === "number" && Number.isFinite(score)
          ? field("Credit score", String(score), { pill: tierPill(score) })
          : field("Credit score", standing(source.fromMyCashback)),
      );
    }
    if (source.gogoPassEnabled) {
      const membership = source.membership;
      fields.push(
        membership?.tierName
          ? field("Membership", membership.tierName, {
              pill:
                membership.tierName === "GoGoPass Plus"
                  ? { status: "GoGoPass Plus" }
                  : statusPill(membership.status),
            })
          : field("Membership", standing(source.fromMyCashback)),
      );
      const cycle =
        cycleText(source.subscription?.planName) ??
        cycleText(user?.subscriptionPlan);
      fields.push(
        cycle
          ? field("Subscription", cycle, {
              pill:
                source.subscription?.status === "active"
                  ? { status: "Active" }
                  : undefined,
            })
          : field("Subscription", standing(source.fromMyCashback)),
      );
    }
    cards.push({ title: "Benefits and scoring", fields });
  }
  const ids = accountIds(source, user);
  cards.push({
    title: "Account",
    fields: [
      field(
        "Account created",
        ids.created ? formatDateTimeLine(ids.created) : EMPTY_VALUE,
      ),
      field(
        "Last updated",
        ids.updated ? formatDateTimeLine(ids.updated) : EMPTY_VALUE,
      ),
      copyField("Buyer ID", ids.buyer, "Copy buyer ID", true),
      copyField("Publisher ID", ids.publisher, "Copy publisher ID", true),
    ],
  });
  return cards;
}

function myCashbackBlock(source: MemberSource): MyCashbackBlock {
  if (source.myCashbackState === "loading") return { state: "loading" };
  if (source.myCashbackState === "error") return { state: "error" };
  const user = source.myCashback;
  if (!user) return { state: "empty" };
  const meta = user.metadata;
  const phone = user.phoneNumber?.trim() || "";
  return {
    state: "ready",
    fields: [
      copyField("Buyer ID", user.buyerId, "Copy buyer ID", true),
      copyField(
        "Publisher ID",
        publisherIdOf(user.publisherId),
        "Copy publisher ID",
        true,
      ),
      field(
        "First / last name",
        [user.firstName, user.lastName].filter(Boolean).join(" ") ||
          EMPTY_VALUE,
      ),
      copyField("Email", user.email, "Copy MyCashback email"),
      phone
        ? field("Phone", displayPhone(phone), {
            copy: { text: phone, label: "Copy MyCashback phone" },
          })
        : field("Phone", EMPTY_VALUE),
      field("Email verified", yesNo(user.emailVerified)),
      field("Phone verified", yesNo(user.phoneNumberVerified)),
      field("Binded", yesNo(user.binded)),
      field("Banned", yesNo(user.banned)),
      field("Banned note", textOrDash(user.bannedNote)),
      field("Admin note", textOrDash(user.note)),
      field("Rating", user.rating != null ? String(user.rating) : EMPTY_VALUE),
      field(
        "Credit score type",
        user.creditScoreType != null
          ? String(user.creditScoreType)
          : EMPTY_VALUE,
      ),
      field("Re-seller", yesNo(user.isReSeller)),
      field("Buyer token", textOrDash(user.buyerTokenPreview), { mono: true }),
      field("Address", textOrDash(user.address)),
      field("City", textOrDash(user.city)),
      field("Zip code", textOrDash(user.zipCode)),
      field(
        "Date of birth",
        user.dateOfBirth ? formatDate(user.dateOfBirth) : EMPTY_VALUE,
      ),
      field("Line", textOrDash(user.lineIdentity)),
      field("Facebook", textOrDash(user.facebookIdentity)),
      field("Instagram", textOrDash(user.instagramIdentity)),
      field("Twitter", textOrDash(user.twitterIdentity)),
      field("Flags: TNGD token", yesNo(user.flags?.hasRequestTNGDToken)),
      field(
        "Flags: browser redirect",
        yesNo(user.flags?.isRedirectedFromBrowser),
      ),
      field(
        "Created",
        user.createdAt ? formatDateTimeLine(user.createdAt) : EMPTY_VALUE,
      ),
      field(
        "Updated",
        user.updatedAt ? formatDateTimeLine(user.updatedAt) : EMPTY_VALUE,
      ),
    ],
    bonuses: [
      field(
        "First-time bonus amount",
        meta?.firstTimeBonusAmount != null
          ? String(meta.firstTimeBonusAmount)
          : EMPTY_VALUE,
      ),
      field("Got first-time bonus", yesNo(meta?.gotFirstTimeBonus)),
      field("Stair sequence bonus", yesNo(meta?.joinedStairSequenceBonus)),
      field(
        "Stair joined at",
        meta?.joinedStairSequenceBonusAt
          ? formatDateTimeLine(meta.joinedStairSequenceBonusAt)
          : EMPTY_VALUE,
      ),
      field("VIP bonus", yesNo(meta?.joinedVipBonus)),
      field(
        "VIP joined at",
        meta?.joinedVipBonusAt
          ? formatDateTimeLine(meta.joinedVipBonusAt)
          : EMPTY_VALUE,
      ),
      field(
        "VIP expired at",
        meta?.expiredVipBonusAt
          ? formatDateTimeLine(meta.expiredVipBonusAt)
          : EMPTY_VALUE,
      ),
      field("Current language", textOrDash(meta?.currentLanguage)),
    ],
    balances: (user.balance ?? []).map((row, index) => ({
      id: row._id || `balance-${index}`,
      amount: memberMoneyCode(row.amount, row.currency),
      currency: row.currency?.trim() || EMPTY_VALUE,
      country: row.countryCode?.trim() || EMPTY_VALUE,
      updated: row.lastUpdated
        ? formatDateTimeLine(row.lastUpdated)
        : EMPTY_VALUE,
    })),
  };
}

export function buildMemberProfile(source: MemberSource): MemberProfileModel {
  const user = source.user;
  const linked = user?.hasLinkedMyCashback === true;
  const legacyEmail = user?.emailMcb?.trim() || "";
  const legacyPhone =
    linked && source.myCashback?.phoneNumber?.trim()
      ? source.myCashback.phoneNumber.trim()
      : "";
  return {
    heading: memberHeading(user),
    deleted: user?.fullName === DELETED_MEMBER_NAME,
    userId: user?._id?.trim() || source.routeUserId,
    wallet: user?.wallet?.trim() || null,
    emails: emailsOf(user).map((copy) => ({ display: copy, copy })),
    emailPill: verifiedPill(user?.emailVerified),
    legacyEmail: legacyEmail ? { value: legacyEmail, linked } : null,
    phones: mobilesOf(user).map((copy) => ({
      display: displayPhone(copy),
      copy,
    })),
    phonePill: verifiedPill(user?.phoneVerified),
    legacyPhone: legacyPhone
      ? { display: displayPhone(legacyPhone), copy: legacyPhone }
      : null,
    cards: generalCards(source, user),
    myCashback: myCashbackBlock(source),
    linkedMyCashback: linked,
  };
}
