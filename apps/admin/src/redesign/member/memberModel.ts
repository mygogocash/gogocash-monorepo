/**
 * Read-only view of one member for redesign Page 3 (the hub and profile, as
 * the MemberC board draws them). Figures come from the same helpers and fields
 * the current member page already shows, plus the activity timeline (#3477)
 * and the member's tracking links (#2882).
 *
 * Last login and the sign-ins on the Login and tracking card come from the
 * sign-in log (#3478), which only the hub reads. Drawn but not served yet, so
 * shown in words: the member's missing claims (#3481). Score history and the
 * invite QR stay off this view (#3480, #3482).
 */
import { memberPendingTHB } from "@/lib/memberPendingMoney";
import { cutMoney2, type AdminV2MemberSignIn } from "@gogocash/contracts";
import { parsePhoneNumberFromString } from "libphonenumber-js";

import {
  formatWithdrawAmount,
  hasSixDecimals,
} from "@/components/withdraw/withdrawAmountBreakdown";
import {
  ggcWithdrawableDisplay,
  mcbWalletDisplay,
  totalEarnedCashback,
  type McbWalletState,
} from "@/lib/cashbackTotals";
import { tierFromScore } from "@/lib/creditTier";
import { marketDisplayName, parseMarketFilter } from "@/lib/marketFilter";
import { signInAction, signInIp } from "@/lib/memberSignIns";
import { formatDate } from "@/lib/dateFormat";
import { CYCLE_LABEL, planCycle } from "@/lib/subscriptionCycle";
import type { Subscription, UserMembership } from "@/types/adminModules";
import { trackingLinkSourceLabel } from "@/lib/trackingLinkSource";
import type { TrackingLinkRow } from "@/types/adminModules";
import type {
  MemberActivityEvent,
  MemberActivityType,
} from "@/types/memberActivity";
import { formatPhoneDisplay } from "@/utils/helper";

import {
  EMPTY_VALUE,
  formatDateTimeLine,
  formatDateTimeParts,
  formatMoney,
} from "../format";
import { memberWords } from "../ui/memberWords";
import type { StatusTone } from "../ui/statusTones";
import {
  isOpenRequest,
  withdrawBoardPill,
  withdrawDisplayStatus,
} from "../withdraw/withdrawModel";
import type { WithdrawPill } from "../withdraw/withdrawModel";

import { questPointsText, type QuestPointsRead } from "./memberQuestPoints";

/**
 * #4066: erased once the nightly purge has anonymized the member
 * (`anonymizedAt`, the member summary's own field). A scheduled deletion
 * keeps every field, and the API still takes edits then. The API never
 * sends a "User data deleted" name.
 */
function isErased(user: MemberUser | null | undefined): boolean {
  return Boolean(user?.anonymizedAt);
}

const NOT_APPLICABLE = "Not applicable (MyCashback account)";

export const DELETE_NOTE =
  "Permanently removes this member's personal data and activity from the admin view. This can't be undone.";

/** A pill, or the Withdraw board's own fill where it draws one (`toneClass`). */
export type MemberPill =
  WithdrawPill | { label: string; tone: StatusTone; toneClass?: string };

export type MemberWithdrawal = {
  id: string;
  status: string;
  /** The API's rejection code; "payout_details_expired" means the expiry job ended it (#3473). */
  rejectionCode?: string;
  createdAt: string | Date;
  amountNet: number | null;
  amountTotal: number | null;
  /** The request's currency (#3106 owner call 3): a token row prints at six decimals. Absent means baht. */
  currency?: string | null;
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
  /** #4066: when the nightly purge anonymized the member; null until then. */
  anonymizedAt?: string | null;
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

export type ActivityRead =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; events: readonly MemberActivityEvent[] };

export type TrackingRead =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; links: readonly TrackingLinkRow[] };

/** The member's newest sign-ins, newest first (#3478). */
export type SignInsRead =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; rows: readonly AdminV2MemberSignIn[] };

/** The member's open missing-conversion claims (#3481): all, and the New ones. */
export type ClaimsRead =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; open: number; fresh: number };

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
  activity: ActivityRead;
  tracking: TrackingRead;
  claims: ClaimsRead;
  /**
   * #3478: the newest sign-ins. Only the hub fills it, the one view that
   * draws them, so a section page never reads (or logs a read of) sign-ins
   * it does not show. Absent reads as loading.
   */
  signIns?: SignInsRead;
  /**
   * #4068: the member's points on the live GGQ. Only the Profile details
   * section fills it, the one page that draws it. Absent reads as loading.
   */
  questPoints?: QuestPointsRead;
};

export type HubRow = {
  label: string;
  value: string;
  strong?: boolean;
  mono?: boolean;
  pill?: MemberPill;
  /** Caption text at the row's right end; `asideMono` for an ID. */
  aside?: string;
  asideMono?: boolean;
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

/** The timeline dot's colour family, as the board colours each kind. */
export type ActivityTone =
  "pending" | "approved" | "tracked" | "plus" | "info" | "violet" | "danger";

export type TimelineItem = {
  id: string;
  when: string;
  title: string;
  sub: string;
  tone: ActivityTone;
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
  | {
      kind: "activity";
      items: readonly TimelineItem[];
      /** In place of the list when it is empty or could not load. */
      note: string | null;
    }
  | {
      kind: "login";
      rows: readonly HubRow[];
      /** Under the rows when a read failed; in their place when there are none. */
      note: string | null;
    }
  | { kind: "referrals"; rows: readonly HubRow[] }
  /** #5723 slice 2.4: a Super Admin's way to the Messages tab; reads nothing. */
  | { kind: "messages" }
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
  /** An empty value with a pill draws the pill on its own. */
  label: string;
  value: string;
  mono?: boolean;
  /** `ink-faint`, as the board prints "Hidden". */
  faint?: boolean;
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
  /** The amount alone, as the board's table prints it ("380.00"). */
  amount: string;
  currency: string;
  country: string;
  date: string;
  time: string;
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

/** The chip every section page draws beside its title: "SJ Somchai Jaidee · somchai.p". */
export type MemberChip = { initials: string; text: string };

export type MemberProfileModel = {
  heading: string;
  chip: MemberChip;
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
 * Name card fields the mock still carries for the profile board. D3 / #3667
 * decided the member *cell* uses the username; these optional mock fields are
 * not a live personal-data source.
 */
export function memberFullName(user: MemberUser | null | undefined): string {
  if (!user) return "";
  return (
    user.fullName?.trim() ||
    [user.firstName, user.lastName].filter(Boolean).join(" ")
  );
}

/**
 * The member's name on their own pages (heading, breadcrumb, back links): the
 * mock's name card while it carries one, else the username (D3, #3667), else
 * the user ID. Never a placeholder name such as "Member".
 */
export function memberHeading(
  user: MemberUser | null | undefined,
  routeUserId?: string,
): string {
  return (
    memberFullName(user) ||
    memberWords(user?.username, user?._id?.trim() || routeUserId)
  );
}

function memberChip(
  user: MemberUser | null | undefined,
  routeUserId: string,
): MemberChip {
  const heading = memberHeading(user, routeUserId);
  const username = user?.username?.trim();
  return {
    initials: memberInitials(heading),
    text:
      username && username !== heading ? `${heading} · ${username}` : heading,
  };
}

function memberInitials(heading: string): string {
  const words = heading.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (!first) return "?";
  const second = words[1];
  if (!second) return first.slice(0, 2).toUpperCase();
  return `${first[0] ?? ""}${second[0] ?? ""}`.toUpperCase();
}

/** Cut, then the guide's `1,290.00 THB`. Unreadable input is an em dash. */
function memberMoney(amount: number | null | undefined): string {
  if (typeof amount !== "number" || !Number.isFinite(amount))
    return EMPTY_VALUE;
  return formatMoney(cutMoney2(amount).toFixed(2));
}

function memberMoneyCode(
  amount: number | null | undefined,
  currency: string | null | undefined,
): string {
  if (typeof amount !== "number" || !Number.isFinite(amount))
    return EMPTY_VALUE;
  const code = currency?.trim() || "THB";
  return formatMoney(cutMoney2(amount).toFixed(2), code);
}

/**
 * A withdrawal's own amount in its own currency: a baht figure is cut to
 * satang and a token figure keeps its six decimals, both cut, never rounded
 * (#3106 owner call 3). A row with no currency is baht.
 */
function withdrawalMoney(
  amount: number | null | undefined,
  currency: string | null | undefined,
): string {
  if (typeof amount !== "number" || !Number.isFinite(amount))
    return EMPTY_VALUE;
  const code = currency?.trim() || "THB";
  return `${formatWithdrawAmount(amount, code)} ${code}`;
}

/**
 * A stored phone, shown the way the current page shows it: a leading `+`
 * stays international, and a number without a dial code is not given one.
 */
function displayPhone(raw: string): string {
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

/** The profile's tier pill: the tier's own word, as Profile details draws it. */
function tierWordPill(score: number): MemberPill {
  const tier = tierFromScore(score);
  const word = tier.charAt(0).toUpperCase() + tier.slice(1);
  return { label: word, tone: tier === "gold" ? "gold" : "neutral" };
}

/** `14/06/2023 · 10:05:12`: the board's record dates, to the second. */
function toTheSecond(value: string | Date): string {
  const { date, time } = formatDateTimeParts(value, { seconds: true });
  return time ? `${date} · ${time}` : date;
}

/** One address of lines: the street, then city and zip, then the country. */
function addressLines(user: MemberUser | null): string {
  const raw = user?.country?.trim() ?? "";
  const iso = raw ? parseMarketFilter(raw) : null;
  const lines = [
    user?.streetAddress?.trim(),
    [user?.city?.trim(), user?.zipCode?.trim()].filter(Boolean).join(" "),
    iso ? marketDisplayName(iso) : raw,
  ].filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : EMPTY_VALUE;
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
function ggcHero(source: MemberSource): string {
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

/** Pending plus yet to consume (#5503), as the dashboard counts open money. */
function pendingTotal(source: MemberSource): number {
  return memberPendingTHB(source.totals);
}

/**
 * The newest row of the sign-in log (#3478), in the viewer's zone like every
 * other time on the hub; Not recorded while the log holds none for this
 * member.
 */
function lastLoginText(read: SignInsRead | undefined): string {
  if (!read || read.state === "loading") return "…";
  if (read.state === "error") return "Could not load";
  const newest = read.rows[0];
  return newest ? formatDateTimeLine(newest.at) : "Not recorded";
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
  stats.push({ label: "Last login", value: lastLoginText(source.signIns) });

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
      asideMono: true,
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
        // In the plan's own currency: a VND plan never reads THB (#5514).
        value: `${formatDateTimeLine(next)} · ${memberMoneyCode(
          source.subscription?.amount,
          source.subscription?.currency,
        )}`,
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
    claimsRow(source.claims),
    walletRow,
  ];
}

/** "2 open" with the New ones in a pill, as the board's Wallet card draws it. */
function claimsRow(claims: ClaimsRead): HubRow {
  const label = "Missing claims";
  if (claims.state === "loading") return { label, value: "…" };
  if (claims.state === "error") return { label, value: "Unavailable" };
  if (claims.open === 0) return { label, value: "None open" };
  return {
    label,
    value: `${claims.open} open`,
    ...(claims.fresh > 0
      ? { pill: { label: `${claims.fresh} new`, tone: "warning" as const } }
      : {}),
  };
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
      ? `asked ${withdrawalMoney(row.amountTotal, row.currency)}`
      : "";
  return {
    label: formatDateTimeLine(row.createdAt),
    value: withdrawalMoney(row.amountNet, row.currency),
    // The board sets only the request still waiting in bold.
    strong: isOpenRequest(row.status),
    pill: withdrawBoardPill(
      withdrawDisplayStatus({
        status: row.status,
        rejection_code: row.rejectionCode,
      }),
    ),
    sub: [row.wallet, destination, asked].filter(Boolean).join(" · "),
  };
}

const ACTIVITY_TONES: Record<MemberActivityType, ActivityTone> = {
  withdrawal_requested: "pending",
  withdrawal_approved: "approved",
  withdrawal_paid: "approved",
  withdrawal_rejected: "danger",
  withdrawal_returned: "info",
  cashback_tracked: "tracked",
  cashback_approved: "approved",
  reward: "plus",
  invite_reward: "approved",
  wallet_credit: "violet",
  wallet_debit: "violet",
  points_earned: "plus",
  points_removed: "tracked",
  invite_joined: "info",
  gogopass_initial: "approved",
  gogopass_renewal: "approved",
  gogopass_product_change: "info",
  gogopass_cancel: "tracked",
  gogopass_uncancel: "approved",
  gogopass_billing_issue: "pending",
  gogopass_expiration: "tracked",
  gogopass_refund: "danger",
  gogopass_refund_reversed: "pending",
  gogopass_transfer: "info",
};

/** The board's Activity card: the newest events that fit its 340px. */
const ACTIVITY_FITS = 5;
/** The board's Login and tracking card: the newest rows that fit. */
const LOGIN_FITS = 7;

function activityAmount(event: MemberActivityEvent): string | null {
  if (typeof event.amount !== "number" || !Number.isFinite(event.amount)) {
    return null;
  }
  // #4069 S1d (Option A): GoGoPass billing events carry normal major units
  // with their own ISO currency code, cut (never rounded) to 2 decimals. Never
  // invent "THB" when the currency code is absent or invalid.
  if (event.related_type === "gogopass_billing") {
    const code = event.currency?.trim().toUpperCase() ?? "";
    return /^[A-Z]{3}$/.test(code) ? formatMoney(event.amount, code) : null;
  }
  if (event.currency === "POINTS") return `${event.amount} points`;
  // A token event keeps its six decimals, cut, as its withdrawal row does
  // (#3106 owner call 3). Baht and any other currency stay at satang.
  if (hasSixDecimals(event.currency)) {
    return withdrawalMoney(event.amount, event.currency);
  }
  return memberMoneyCode(event.amount, event.currency);
}

function timeOf(value: string): number {
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/** Activity events as the board's timeline lines, newest first. */
export function activityTimeline(
  events: readonly MemberActivityEvent[],
): TimelineItem[] {
  return [...events]
    .sort((a, b) => timeOf(b.occurred_at) - timeOf(a.occurred_at))
    .map((event) => {
      const amount = activityAmount(event);
      return {
        id: event.id,
        when: formatDateTimeLine(event.occurred_at),
        title: amount ? `${event.title} · ${amount}` : event.title,
        sub: event.detail?.trim() ?? "",
        tone: ACTIVITY_TONES[event.type],
      };
    });
}

function activityCard(read: ActivityRead): HubCard {
  if (read.state !== "ready") {
    return {
      kind: "activity",
      items: [],
      note: read.state === "loading" ? "…" : "Could not load the activity.",
    };
  }
  const items = activityTimeline(read.events).slice(0, ACTIVITY_FITS);
  return {
    kind: "activity",
    items,
    note: items.length > 0 ? null : "No activity yet.",
  };
}

const UNVERIFIED_PILL: MemberPill = { label: "Unverified", tone: "warning" };

/**
 * Login and tracking: the newest sign-ins (#3478) and the brand links the
 * member opened, newest first together, in the viewer's zone like every
 * other time on the hub. The list waits for both reads, and a read that
 * failed is named, so a missing answer never reads as "none".
 */
function loginCard(
  read: TrackingRead,
  signIns: SignInsRead | undefined,
): HubCard {
  const signInRead: SignInsRead = signIns ?? { state: "loading" };
  if (read.state === "loading" || signInRead.state === "loading") {
    return { kind: "login", rows: [], note: "…" };
  }
  const opened = (row: TrackingLinkRow) => row.lastClickAt || row.createDate;
  const logins = (signInRead.state === "ready" ? signInRead.rows : []).map(
    (entry) => {
      const ip = signInIp(entry);
      return {
        at: timeOf(entry.at),
        row: {
          label: formatDateTimeLine(entry.at),
          value: signInAction(entry),
          pill: ip.unverified ? UNVERIFIED_PILL : undefined,
          aside: ip.text,
          asideMono: ip.known ? true : undefined,
        },
      };
    },
  );
  const brands =
    read.state === "ready"
      ? read.links.map((row) => ({
          at: timeOf(opened(row)),
          row: {
            label: formatDateTimeLine(opened(row)),
            value: `Opened ${row.offerName.trim() || "a brand"}`,
            aside: trackingLinkSourceLabel(row.source) || undefined,
          },
        }))
      : [];
  const failed =
    signInRead.state === "error" && read.state === "error"
      ? "Could not load the history."
      : signInRead.state === "error"
        ? "Could not load the sign-ins."
        : read.state === "error"
          ? "Could not load the brand links."
          : null;
  const rows = [...logins, ...brands]
    .sort((a, b) => b.at - a.at)
    // A line under the list takes the last row's place in the 340px card.
    .slice(0, failed ? LOGIN_FITS - 1 : LOGIN_FITS)
    .map((item) => item.row);
  return {
    kind: "login",
    rows,
    note:
      rows.length > 0 ? failed : (failed ?? "No sign-ins or brand links yet."),
  };
}

function attentionItems(rows: readonly MemberWithdrawal[]): AttentionItem[] {
  return byNewest(rows)
    .filter((row) => isOpenRequest(row.status))
    .map((row) => {
      const asked =
        typeof row.amountTotal === "number"
          ? withdrawalMoney(row.amountTotal, row.currency)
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
        amount: `${withdrawalMoney(row.amountNet, row.currency)} to send`,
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

export function buildMemberHub(
  source: MemberSource,
  /**
   * `messages`: the Messages card (#5723 slice 2.4), for a Super Admin only,
   * since the API's Messages read is `@Roles('superadmin')`.
   */
  options: { messages?: boolean } = {},
): MemberHubModel {
  const user = source.user;
  const heading = memberHeading(user, source.routeUserId);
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
  cards.push(activityCard(source.activity));
  cards.push(loginCard(source.tracking, source.signIns));
  if (options.messages) cards.push({ kind: "messages" });
  cards.push({ kind: "referrals", rows: referralRows(source.referral) });
  cards.push({ kind: "delete" });
  return {
    heading,
    initials: memberInitials(heading),
    subtitle,
    deleted: isErased(user),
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
        field("First name", textOrDash(user?.firstName)),
        field("Last name", textOrDash(user?.lastName)),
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
        field("Address", addressLines(user)),
      ],
    },
  ];
  if (source.creditScoreEnabled || source.gogoPassEnabled) {
    const fields: ProfileField[] = [];
    if (source.creditScoreEnabled) {
      const score = user?.creditScore;
      fields.push(
        typeof score === "number" && Number.isFinite(score)
          ? field("Credit score", String(score), {
              pill: tierWordPill(score),
            })
          : field("Credit score", standing(source.fromMyCashback)),
      );
    }
    if (source.gogoPassEnabled) {
      // The board draws the plan and the cycle as pills on their own.
      const tierName = source.membership?.tierName?.trim();
      fields.push(
        tierName
          ? field("Membership", "", {
              pill: {
                label: tierName,
                tone: /plus/i.test(tierName) ? "plus" : "neutral",
              },
            })
          : field("Membership", standing(source.fromMyCashback)),
      );
      const cycle =
        cycleText(source.subscription?.planName) ??
        cycleText(user?.subscriptionPlan);
      fields.push(
        cycle
          ? field("Subscription", "", {
              pill: { label: cycle, tone: "neutral" },
            })
          : field("Subscription", standing(source.fromMyCashback)),
      );
      // #4068: a MyCashback-only account has no GoGoCash user, so no points.
      fields.push(
        source.myCashbackOnly
          ? field("Quest points", standing(source.fromMyCashback))
          : field(
              "Quest points",
              questPointsText(source.questPoints ?? { state: "loading" }),
            ),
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
        ids.created ? toTheSecond(ids.created) : EMPTY_VALUE,
      ),
      field(
        "Last updated",
        ids.updated ? toTheSecond(ids.updated) : EMPTY_VALUE,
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
    // The board fills its three columns row by row in this order; the buyer
    // token is never printed.
    fields: [
      field("Buyer ID", user.buyerId?.trim() || EMPTY_VALUE, {
        mono: Boolean(user.buyerId?.trim()),
      }),
      field("Buyer token", "Hidden", { faint: true }),
      field("Publisher ID", publisherIdOf(user.publisherId) || EMPTY_VALUE, {
        mono: Boolean(publisherIdOf(user.publisherId)),
      }),
      field("Address", textOrDash(user.address)),
      field(
        "First / last name",
        [user.firstName?.trim(), user.lastName?.trim()]
          .filter(Boolean)
          .join(" / ") || EMPTY_VALUE,
      ),
      field("City", textOrDash(user.city)),
      field("Email", textOrDash(user.email)),
      field("Zip code", textOrDash(user.zipCode)),
      field("Phone", phone ? displayPhone(phone) : EMPTY_VALUE),
      field(
        "Date of birth",
        user.dateOfBirth ? formatDate(user.dateOfBirth) : EMPTY_VALUE,
      ),
      field("Email verified", yesNo(user.emailVerified)),
      field("Line", textOrDash(user.lineIdentity)),
      field("Phone verified", yesNo(user.phoneNumberVerified)),
      field("Facebook", textOrDash(user.facebookIdentity)),
      field("Binded", yesNo(user.binded)),
      field("Instagram", textOrDash(user.instagramIdentity)),
      field("Banned", yesNo(user.banned)),
      field("Twitter", textOrDash(user.twitterIdentity)),
      field("Banned note", textOrDash(user.bannedNote)),
      field("Flags: TNGD token", yesNo(user.flags?.hasRequestTNGDToken)),
      field("Admin note", textOrDash(user.note)),
      field(
        "Flags: browser redirect",
        yesNo(user.flags?.isRedirectedFromBrowser),
      ),
      field("Rating", user.rating != null ? String(user.rating) : EMPTY_VALUE),
      field(
        "Created",
        user.createdAt ? toTheSecond(user.createdAt) : EMPTY_VALUE,
      ),
      field(
        "Credit score type",
        user.creditScoreType != null
          ? String(user.creditScoreType)
          : EMPTY_VALUE,
      ),
      field(
        "Updated",
        user.updatedAt ? toTheSecond(user.updatedAt) : EMPTY_VALUE,
      ),
      field("Re-seller", yesNo(user.isReSeller)),
    ],
    bonuses: [
      field(
        "First-time bonus amount",
        typeof meta?.firstTimeBonusAmount === "number"
          ? cutMoney2(meta.firstTimeBonusAmount).toFixed(2)
          : EMPTY_VALUE,
      ),
      field("Got first-time bonus", yesNo(meta?.gotFirstTimeBonus)),
      field("Stair sequence bonus", yesNo(meta?.joinedStairSequenceBonus)),
      field("Stair joined at", dateOnly(meta?.joinedStairSequenceBonusAt)),
      field("VIP bonus", yesNo(meta?.joinedVipBonus)),
      field("VIP joined at", dateOnly(meta?.joinedVipBonusAt)),
      field("VIP expired at", dateOnly(meta?.expiredVipBonusAt)),
      field("Current language", textOrDash(meta?.currentLanguage)),
    ],
    balances: (user.balance ?? []).map((row, index) => {
      const when = row.lastUpdated
        ? formatDateTimeParts(row.lastUpdated)
        : { date: EMPTY_VALUE, time: "" };
      return {
        id: row._id || `balance-${index}`,
        amount:
          typeof row.amount === "number" && Number.isFinite(row.amount)
            ? formatMoney(cutMoney2(row.amount).toFixed(2), "").trim()
            : EMPTY_VALUE,
        currency: row.currency?.trim() || EMPTY_VALUE,
        country: row.countryCode?.trim() || EMPTY_VALUE,
        date: when.date,
        time: when.time,
      };
    }),
  };
}

function dateOnly(value: string | Date | null | undefined): string {
  return value ? formatDate(value) : EMPTY_VALUE;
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
    heading: memberHeading(user, source.routeUserId),
    chip: memberChip(user, source.routeUserId),
    deleted: isErased(user),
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
