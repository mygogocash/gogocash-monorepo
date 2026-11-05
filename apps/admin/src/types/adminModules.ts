/** Shared admin platform module types (mock-backed until real APIs ship). */

import type { WithdrawRejectionCode } from "@gogocash/contracts";

export type CreditTier = "bronze" | "silver" | "gold" | "platinum";

export interface CreditScore {
  userId: string;
  userName: string;
  email: string;
  currentScore: number;
  tier: CreditTier;
  lastUpdated: string;
  history: { date: string; score: number }[];
  factors: { name: string; weight: number; contribution: number }[];
}

export interface CreditScoreOverridePayload {
  newScore: number;
  reason: string;
  adminId: string;
}

export interface ScoringConfig {
  transactionWeight: number;
  referralWeight: number;
  membershipWeight: number;
  tiers: { name: string; min: number; max: number }[];
}

export interface MembershipTier {
  id: string;
  name: string;
  description: string;
  monthlyPrice: number;
  annualPrice: number;
  color: string;
  icon: string;
  benefits: { icon: string; label: string }[];
  cashbackRate: number;
  maxCashbackPerMonth: number;
  isActive: boolean;
  memberCount: number;
  /**
   * #5547: the price and the cashback percent as stored, for the classic tier
   * pop-up: null when the read has no finite number, so the pop-up asks for
   * one instead of showing a faked 0 (`monthlyPrice` and `cashbackRate` keep
   * 0 for the other screens). Set by the classic read.
   */
  storedPrice?: number | null;
  storedCashbackRate?: number | null;
}

export interface UserMembership {
  userId: string;
  userName: string;
  email: string;
  tierId: string;
  tierName: string;
  startDate: string;
  expiryDate: string;
  autoRenew: boolean;
  status: "active" | "expired" | "cancelled" | "pending" | "paused";
  /**
   * Who manages the row: `admin`, or the billing provider (`revenuecat`).
   * Absent when the read has none; the API treats that as an admin row.
   */
  source?: string;
}

/**
 * One member tracking link, as GET /admin/tracking-links returns it (#2882).
 * `source` is the affiliate network that issued the link (`involve`,
 * `optimise`, `accesstrade`), or `involve_xtra_click` for an Involve Xtra
 * Shop Now tap, which is recorded without minting a new link.
 */
export interface TrackingLinkRow {
  id: string;
  userId: string;
  email: string;
  source: string;
  offerId: number | null;
  offerName: string;
  deeplink: string;
  clicks: number;
  lastClickAt: string;
  createDate: string;
  updateDate: string;
}

/** Server switches admins run into, from GET /admin/feature-status (#2886). */
export type AdminFeatureKey =
  | "notification_campaign_sending"
  | "quest_revisions"
  | "brand_affiliate_linking"
  | "missing_order_evidence"
  /** INVOLVE_RECONCILIATION_ENABLED: page 22, Refresh from partner (#4207). */
  | "partner_reread";

export interface AdminFeatureStatus {
  key: AdminFeatureKey;
  label: string;
  enabled: boolean;
  /** What "off" means for an admin, and who turns it on. */
  whenOff: string;
}

/*
 * Members › Subscription (#5286). The Nest API serves snake_case lean
 * documents and takes snake_case DTOs; the typed client in
 * `@/lib/api/adminModulesApi` maps both ways, so these are what the classic
 * and the redesigned page read. Nothing here is a field the API does not
 * store: no grace days, no auto-renew, no Draft or Archived plan.
 */

/** A billing cycle as the admin names it; the API's `yearly` is `annual`. */
export type SubscriptionBillingCycle = "monthly" | "quarterly" | "annual";

/** Active or Inactive, from the plan's `is_active`. */
export type SubscriptionPlanStatus = "active" | "inactive";

export interface SubscriptionPlan {
  id: string;
  name: string;
  description: string;
  /** Null when the read carries no readable price. */
  price: number | null;
  /** ISO 4217; THB, the server's default, when the read carries none. */
  currency: string;
  /** Null for a cycle the admin does not know. */
  billingCycle: SubscriptionBillingCycle | null;
  features: string[];
  trialDays: number;
  status: SubscriptionPlanStatus;
  /**
   * The plan's active subscriptions, counted within the admin's markets by
   * the server. Null when the read carries none (a save's answer).
   */
  subscriberCount: number | null;
}

/** A plan add or edit: only the fields the API's plan DTOs accept. */
export interface SubscriptionPlanInput {
  name: string;
  description: string;
  price: number;
  currency?: string;
  billingCycle: SubscriptionBillingCycle;
  features?: string[];
  trialDays?: number;
  status?: SubscriptionPlanStatus;
}

/** The statuses the API stores, and the only ones its list filter accepts. */
export const SUBSCRIPTION_STATUSES = [
  "active",
  "paused",
  "cancelled",
  "expired",
] as const;

export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface Subscription {
  id: string;
  userId: string;
  /**
   * The member's username, "" when they have none. Pages then name the
   * member by `userId`, never by the email (D3), so the read keeps no email.
   */
  userName: string;
  planId: string;
  planName: string;
  billingCycle: SubscriptionBillingCycle | null;
  /** The plan's price; null when the read carries none. */
  amount: number | null;
  currency: string;
  /** `current_period_start`. */
  startDate: string;
  /** `current_period_end`: when the current period ends. */
  nextBillingDate: string;
  pausedAt: string | null;
  cancelledAt: string | null;
  /** Null for a status the admin does not know (none is stored today). */
  status: SubscriptionStatus | null;
}

/**
 * One invited friend, as the admin Referrals table reads them.
 *
 * Named for what the API actually sends. The shape this replaced described a
 * referral record that does not exist: a status nobody sets, a reward for the
 * friend that is never paid, and a qualifying transaction nothing writes. Not
 * one of its field names matched the response, so every column rendered blank
 * against the real API and looked correct only against the mock (#2604).
 *
 * There is no "invited but not signed up" row here, and there cannot be: the
 * list is built from accounts, and we hold nothing about someone who opened an
 * invite link and stopped.
 */
export interface Referral {
  /** The friend's user id. One row is one friend, so this identifies the row. */
  id: string;
  inviterId: string;
  inviterName: string;
  friendId: string;
  friendName: string;
  /** When the friend's account was created, ISO-8601. */
  createdAt: string;
  /** The friend's slots: every bonus except a voided one (#3484 S2b). */
  conversions: number;
  /** Money credited to the inviter for them: paid bonuses only, in the market's own currency. */
  earned: number;
  /** Money the inviter is owed for them that is still waiting for the partner (#3484 S2b). */
  pending: number;
}

/**
 * Where one referral bonus stands (#3484 S2b): waiting for the partner to mark
 * the friend's purchase paid, paid, or voided.
 */
export type ReferralBonusState = "pending" | "paid" | "voided";

/**
 * 18B (#4812, R119): a paid bonus the clawback took back. `open` while it can
 * still be given back; `final` once the friend's order ended rejected (never
 * given back, and its slot is freed). The bonus stays paid and in every total
 * (founder, R119); this only says so beside its amount.
 */
export type ReferralBonusTakenBack = "open" | "final";

/** One conversion that earned the inviter a bonus, as the receipt panel prints it. */
export interface ReferralReceiptLine {
  conversion_id: string;
  /** Where this line's bonus stands. */
  state: ReferralBonusState;
  /** 18B (#4812, R119): set only on a paid bonus the clawback took back. */
  takenBack?: ReferralBonusTakenBack;
  /** When the bonus was paid, ISO-8601. Null unless it is paid. */
  paid_at: string | null;
  /** What the friend received. Null on payouts written before it was recorded. */
  friend_received: number | null;
  percent: number;
  bonus: number;
}

/** Why one friend earned their inviter what the Referrals table says. */
export interface ReferralReceipt {
  inviter: { id: string; name: string };
  friend: { id: string; name: string; createdAt: string };
  maxConversions: number;
  lines: ReferralReceiptLine[];
  /** `slots` is the "N of max" tile: every bonus but a voided one (#3484 S2b M2). */
  totals: {
    slots: number;
    conversions: number;
    friendReceived: number;
    earned: number;
  };
}

/** A page of referrals, plus the paying limit the counts are read against. */
export type ReferralPage = Paginated<Referral> & {
  /** `inviter_max_conversions` — the "of 10" printed under each count. */
  maxConversions: number;
};

/**
 * One referral bonus, as the admin ledger reads it, with where it stands.
 *
 * One row is one purchase by one friend that earned one inviter a bonus. The
 * friend's own cashback and the percentage applied are deliberately not here —
 * they are a click away in the receipt, which keeps the ledger narrow enough to
 * read.
 */
export interface ReferralPayoutRow {
  id: string;
  /** Where the bonus stands (#3484 S2b). */
  state: ReferralBonusState;
  /** 18B (#4812, R119): set only on a paid bonus the clawback took back. */
  takenBack?: ReferralBonusTakenBack;
  /** When the bonus was paid, ISO-8601. Empty unless it is paid. */
  paidAt: string;
  /** The friend's purchase that earned it. */
  conversionId: string;
  inviterId: string;
  inviterName: string;
  friendId: string;
  friendName: string;
  /** Money credited to the inviter, in `bonusCurrency`. */
  bonus: number;
  /**
   * #4361: the currency the bonus was credited in, from its bonus row (the
   * payout row stores none). Null when it cannot be read: no bonus row, or a
   * code that is not three letters. Never assumed to be THB.
   */
  bonusCurrency: string | null;
}

export type ReferralPayoutPage = Paginated<ReferralPayoutRow>;

/**
 * A bonus somebody is OWED and has not been paid.
 *
 * `owed` is null when we know a bonus is owed but cannot say how much — a row
 * for a person to look at, never folded in as zero. `reason` is why, which
 * decides what support tells the inviter.
 */
export interface ReferralUnpaidRow {
  id: string;
  conversionId: string;
  inviterId: string;
  inviterName: string;
  friendId: string;
  friendName: string;
  /** What the friend actually kept, which is what the share is taken from. */
  friendCashback: number;
  owed: number | null;
  reason: string;
}

export type ReferralUnpaidPage = Paginated<ReferralUnpaidRow> & {
  /**
   * Owed across EVERYTHING matching, not the page on screen. Finance opens
   * this to total it, and a page total is wrong in the quiet way that gets
   * believed.
   */
  owedTotal: number;
  /**
   * The same total split by why, counted the same way. The split decides the
   * reaction: a bonus that gave up is somebody to chase, a bonus rounded away
   * is a repayment to run once.
   */
  byReason: Record<string, { owed: number; count: number }>;
};

/**
 * The five figures above the Referral page (#2609).
 *
 * TWO ANCHORS, and the tiles say so. `inviters`, `friendsJoined`,
 * `friendsShopped` and the rate between the last two count by when the FRIEND
 * JOINED; `bonusPaid` counts by the day each paid bonus was paid, and a waiting or
 * voided one by the day it was minted. The money tile links to the payout ledger,
 * which windows on the same rule: anchoring it on the join date instead would give a
 * total the screen behind it contradicts.
 */
export interface ReferralInsights {
  /** The window these figures are true for, as the API resolved it. */
  range: string;
  /** True only while the panel is pinned to Thailand. */
  currency: string;
  /** Members who got at least one friend to join in the window. */
  inviters: number;
  /** Accounts created from an invite link in the window. */
  friendsJoined: number;
  /** Of those, how many have gone on to make a purchase. */
  friendsShopped: number;
  /** `friendsShopped` over `friendsJoined`. Null when nobody joined. */
  joinToShopPercent: number | null;
  /** Bonus credited to inviters in the window, in `currency` (THB) only. */
  bonusPaid: number;
  /**
   * #4361: bonuses paid in the window in another currency, A to Z, each in
   * its own money: never added to `bonusPaid` and never converted. Empty
   * when there are none.
   */
  bonusPaidOtherCurrencies: {
    currency: string;
    count: number;
    amount: number;
    /**
     * 18B (#4812, R119): of this currency's paid bonuses, how many the clawback
     * took back. They stay in `count` and `amount`, which are gross (founder,
     * R119). Absent when the API sends none.
     */
    takenBackCount?: number;
  }[];
  /**
   * #4361: paid bonuses whose currency cannot be read; in no total. 18B
   * (#4812, R119): and in no taken-back count either.
   */
  bonusPaidCurrencyUnknown: number;
  /**
   * 18B (#4812, R119): of the THB bonuses in `bonusPaid`, how many the clawback
   * took back. They stay in `bonusPaid`, which is gross (founder, R119);
   * another currency's count is on its own line. Absent when there are none.
   */
  bonusPaidTakenBack?: number;
}

/**
 * The Referrals tab on one member's own page: the same page of friends the main
 * table shows, plus the header and totals that only make sense about one person.
 *
 * `totals` covers EVERY friend, not the page — the tiles above the table would
 * otherwise change as an operator clicked through.
 */
export type UserReferralSummary = ReferralPage & {
  user: {
    id: string;
    username: string;
    /** Empty until a code has been allocated — no code means no invite link. */
    referralCode: string;
  };
  /** Who invited this member, or null when they joined on their own. */
  invitedBy: { id: string; username: string } | null;
  /** `pending` is the bonus still waiting for the partner, beside the paid `earned` (#3484 S2b). */
  totals: {
    friends: number;
    conversions: number;
    earned: number;
    pending: number;
  };
};

/** The Conversions filter's bands on a member's Referrals tab (#4067), as the API names them. */
export type FriendConversionBand = "none" | "under_limit" | "at_limit";

/** What the friends read on a member's Referrals tab takes (#4067). */
export type ReferralFriendsQuery = {
  page?: number;
  limit?: number;
  search?: string;
  conversions?: FriendConversionBand;
  /** The first Bangkok calendar day a friend joined on, YYYY-MM-DD. */
  joined_from?: string;
};

// Missing Conversions contract lives in @gogocash/contracts (#19 P4-1);
// re-exported here so existing "@/types/adminModules" import sites keep working.
export { MISSING_ORDER_STATUSES } from "@gogocash/contracts";
export type {
  MissingOrderClaim,
  MissingOrderStatus,
} from "@gogocash/contracts";

export interface UserWallet {
  userId: string;
  userName: string;
  email: string;
  ggcBalance: number;
  cashbackBalance: number;
  pointsBalance: number;
  status: "active" | "frozen";
  lastActivity: string;
}

export interface WalletAdjustment {
  walletId: string;
  type: "credit" | "debit";
  amount: number;
  currency: "THB" | "USD";
  reason: string;
  adminId: string;
  timestamp: string;
}

export interface Transaction {
  id: string;
  userId: string;
  userName: string;
  merchantId: string;
  merchantName: string;
  amount: number;
  cashbackEarned: number;
  type: "purchase" | "refund" | "adjustment" | "transfer";
  paymentMethod: string;
  status: "completed" | "pending" | "failed" | "disputed";
  date: string;
  metadata: Record<string, unknown>;
  isFlagged: boolean;
  flagReason: string | null;
  /** Why the system ended a withdrawal, when it did (#3473). */
  rejection_code?: WithdrawRejectionCode;
}

export type DiscoverSectionType =
  "hero_banner" | "featured_merchant" | "featured_category" | "trending_offer";

export interface DiscoverItem {
  id: string;
  referenceId: string;
  displayOrder: number;
  imageUrl: string;
  title: string;
  subtitle?: string;
  ctaLink?: string;
  startDate: string;
  endDate: string;
  isActive: boolean;
}

export interface FeaturedSearchTerm {
  id: string;
  keyword: string;
  targetType: "merchant" | "category" | "offer";
  targetId: string;
  targetName: string;
  displayOrder: number;
  isActive: boolean;
}

export interface BoostRule {
  id: string;
  targetType: "merchant" | "category" | "offer";
  targetId: string;
  targetName: string;
  boostScore: number;
  isActive: boolean;
  expiryDate: string | null;
}

export interface BlacklistKeyword {
  id: string;
  keyword: string;
  addedBy: string;
  addedDate: string;
  notes: string;
}

export type SearchRuleTreatment = "pinned" | "boost" | "blocked";

export interface SearchRule {
  id: string;
  offer_id: string;
  offer_name?: string;
  treatment: SearchRuleTreatment;
  keywords: string[];
  weight?: number;
  is_active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type SearchRuleInput = {
  offer_id: string;
  treatment: SearchRuleTreatment;
  keywords: string[];
  weight?: number;
  is_active: boolean;
};

export type Paginated<T> = {
  data: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

/**
 * The invite funnel: where an invited friend stops (B4/A1).
 *
 * `ReferralInsights` above counts MEMBERS — people who already joined. This
 * counts the journey before that, including everyone who never arrived, which
 * is the half the programme was blind to.
 *
 * Every nullable field below means "not measured", never zero. A rate out of
 * nothing is a question nobody answered, and printing 0% would answer it with a
 * claim the data does not support.
 */
export interface ReferralFunnelStep {
  /** A step from the API's vocabulary; always all of them, in order. */
  step: string;
  /** How many people got this far. Zero is a real answer. */
  reached: number;
  /** Lost between the step above and this one. Null on the first step. */
  lost: number | null;
  lostPercent: number | null;
}

export interface ReferralFunnelDevice {
  device: string;
  opened: number;
  joined: number;
  /** Null when nobody opened on this device. */
  joinPercent: number | null;
}

export interface ReferralFunnelDeadLink {
  referralCode: string;
  opened: number;
  /** Of those, how many were shown who invited them. */
  shown: number;
  deadPercent: number;
}

/**
 * One member saying "somebody invited me, and it was not counted" (C3/A3).
 *
 * A request, never a payment. Approving one writes the inviter onto the
 * friend's account, which is what the bonus engine reads at conversion time —
 * so the inviter earns from the friend's NEXT approved conversion. Settled
 * purchases are not reopened.
 */
export interface ReferralClaim {
  id: string;
  claimantId: string;
  claimantName: string;
  inviterId: string;
  inviterName: string;
  /** Which detail the inviter gave: email, phone, or user_id. */
  namedBy: string;
  /** That detail, masked (`friend•••`): the only form stored (#3672). */
  masked: string;
  /** `route` when our invite tracking saw the friend arrive on this invite. */
  evidence: string;
  /** Only on rows filed through the friend-side form this replaced. */
  referralCode: string;
  /**
   * `pending` (an account matched) or `unmatched` (none did, #3672) while it
   * waits; `approved` or `rejected` once settled.
   */
  status: string;
  filedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  decidedReason: string | null;
}

/**
 * One invited friend's own path (A2).
 *
 * `ReferralFunnel` above counts a whole market. This is the same question asked
 * about the single person whose row an operator opened.
 *
 * Only a friend who created an account can be read this way. A visitor who
 * never signed up has no member page — they are counted on the funnel screen
 * and never listed one by one.
 */
export interface ReferralJourneyStep {
  step: string;
  reached: boolean;
  /** Null when reached but untimed: the trail needs the friend's agreement. */
  reachedAt: string | null;
}

export interface ReferralJourney {
  referralCode: string;
  device: string;
  linkShape: string | null;
  consentGranted: boolean;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  convertedAt: string | null;
  /** The furthest step reached — this friend's own stopping point. */
  stoppedAt: string | null;
  steps: ReferralJourneyStep[];
}

export interface ReferralFunnel {
  range: string;
  steps: ReferralFunnelStep[];
  devices: ReferralFunnelDevice[];
  /** Only codes actually losing people, worst first. */
  deadLinks: ReferralFunnelDeadLink[];
  /** The retention proof: what is still held, and when the next row goes. */
  holding: { visitors: number; nextDeletion: string | null };
}
