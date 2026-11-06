import type {
  AdminV2ReferralPayoutsQuery,
  AdminV2RewardHistoryStatus,
  AdminV2RewardRowStatus,
  AdminV2RewardScheduleNotGivenCode,
  AdminV2TransactionType,
  AuthPlatform,
  AuthProviderAvailability,
  AuthProviderId,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";
import type {
  BlacklistKeyword,
  BoostRule,
  CreditScore,
  CreditTier,
  DiscoverItem,
  DiscoverSectionType,
  FeaturedSearchTerm,
  MembershipTier,
  MissingOrderClaim,
  Paginated,
  Referral,
  ReferralClaim,
  ReferralFriendsQuery,
  ReferralFunnel,
  ReferralJourney,
  ReferralInsights,
  ReferralPage,
  ReferralPayoutPage,
  ReferralUnpaidPage,
  ReferralBonusState,
  ReferralBonusTakenBack,
  ReferralReceipt,
  ScoringConfig,
  SearchRule,
  SearchRuleInput,
  Subscription,
  SubscriptionBillingCycle,
  SubscriptionPlan,
  SubscriptionPlanInput,
  SubscriptionStatus,
  Transaction,
  UserMembership,
  TrackingLinkRow,
  UserReferralSummary,
  UserWallet,
  WalletAdjustment,
} from "@/types/adminModules";
import { SUBSCRIPTION_STATUSES } from "@/types/adminModules";
import type {
  AffiliateCatalogSourceCoverage,
  AffiliateSyncOffersResponse,
  ClearRefusal,
  PartnerListAcceptPreview,
  PartnerListAcceptResult,
  PartnerListStatus,
  StuckReservationRow,
  TrackingLivenessListResponse,
  TrackingLivenessRow,
  TrackingLivenessRun,
} from "@/types/api";

function qp(obj: Record<string, string | number | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === "") continue;
    p.set(k, String(v));
  }
  return p;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function dataArray<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (isRecord(payload) && Array.isArray(payload.data)) {
    return payload.data as T[];
  }
  return [];
}

function membershipTierFromApi(value: unknown): MembershipTier | null {
  if (!isRecord(value)) return null;
  const id = String(value.id ?? value._id ?? "").trim();
  if (!id) return null;
  const rawBenefits = Array.isArray(value.benefits) ? value.benefits : [];
  return {
    id,
    name: String(value.name ?? "Unnamed tier"),
    description: String(value.description ?? ""),
    // The API's fields first (#5547): a mock write merges them next to the
    // mock's own camelCase ones, as the redesign's read expects.
    monthlyPrice: numberOrDefault(value.price ?? value.monthlyPrice, 0),
    annualPrice: numberOrDefault(value.annualPrice, 0),
    color: String(value.color ?? "#64748b"),
    icon: String(value.icon ?? "star"),
    benefits: rawBenefits.flatMap((benefit) => {
      if (typeof benefit === "string") {
        return [{ icon: "check", label: benefit }];
      }
      if (!isRecord(benefit) || typeof benefit.label !== "string") return [];
      return [
        {
          icon: String(benefit.icon ?? "check"),
          label: benefit.label,
        },
      ];
    }),
    cashbackRate: numberOrDefault(
      value.cashback_bonus_percent ?? value.cashbackRate,
      0,
    ),
    maxCashbackPerMonth: numberOrDefault(value.maxCashbackPerMonth, 0),
    isActive:
      typeof value.is_active === "boolean"
        ? value.is_active
        : value.isActive === true,
    memberCount: numberOrDefault(value.memberCount, 0),
    storedPrice: finiteOrNull(value.price ?? value.monthlyPrice),
    storedCashbackRate: finiteOrNull(
      value.cashback_bonus_percent ?? value.cashbackRate,
    ),
  };
}

function numberOrDefault(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

const CREDIT_TIERS: readonly CreditTier[] = [
  "bronze",
  "silver",
  "gold",
  "platinum",
];

function creditTierFromApi(value: unknown): CreditTier {
  // The API stores the tier capitalised ("Bronze"); the UI keys its badge map
  // and its filter options off the lowercase union.
  //
  // An unrecognised tier passes through rather than snapping to the lowest one.
  // The scoring config lets an operator rename tiers, so the union can drift
  // from what is stored, and the badge renders this value as its own label and
  // writes it to the CSV export — showing a member in a tier they are not in
  // would be worse than the unstyled badge an unknown value degrades to. An
  // absent tier stays empty, which is what the screen rendered before.
  const normalised = String(value ?? "").toLowerCase();
  return (
    CREDIT_TIERS.find((tier) => tier === normalised) ??
    (normalised as CreditTier)
  );
}

/*
 * The admin list endpoints hand back raw Mongo documents — snake_case, `_id`
 * rather than `id`. These mappers are the one place that difference is
 * reconciled, matching `membershipTierFromApi` above.
 *
 * Without them the row identity fields land as `undefined`, which React reports
 * as "Each child in a list should have a unique key" (every row keyed
 * `undefined`), and on the credit-score screen the CSV export throws outright
 * on `userName.replace` of an absent field.
 */
function creditScoreFromApi(value: unknown): CreditScore {
  const row = isRecord(value) ? value : {};
  return {
    userId: String(row.userId ?? row._id ?? ""),
    userName: String(row.userName ?? row.username ?? ""),
    email: String(row.email ?? ""),
    currentScore: numberOrDefault(row.currentScore ?? row.credit_score, 0),
    tier: creditTierFromApi(row.tier ?? row.credit_tier),
    lastUpdated: String(
      row.lastUpdated ?? row.updatedAt ?? row.createdAt ?? "",
    ),
    history: Array.isArray(row.history)
      ? (row.history as CreditScore["history"])
      : [],
    factors: Array.isArray(row.factors)
      ? (row.factors as CreditScore["factors"])
      : [],
  };
}

function transactionFromApi(value: unknown): Transaction {
  const row = isRecord(value) ? value : {};
  return {
    ...(row as Partial<Transaction>),
    id: String(row.id ?? row._id ?? ""),
    userId: String(row.userId ?? row.user_id ?? ""),
    merchantName: String(row.merchantName ?? row.offer_name ?? ""),
    amount: numberOrDefault(row.amount, 0),
    date: String(row.date ?? ""),
    isFlagged:
      typeof row.isFlagged === "boolean" ? row.isFlagged : row.flagged === true,
  } as Transaction;
}

/** `user_id` / `tier_id` arrive populated, or as a bare id if the ref is gone. */
function refId(value: unknown): string {
  return String(isRecord(value) ? (value._id ?? "") : (value ?? ""));
}

function userMembershipFromApi(value: unknown): UserMembership {
  const row = isRecord(value) ? value : {};
  const user = isRecord(row.user_id) ? row.user_id : {};
  const tier = isRecord(row.tier_id) ? row.tier_id : {};
  return {
    userId: String(row.userId ?? refId(row.user_id)),
    userName: String(row.userName ?? user.username ?? ""),
    email: String(row.email ?? user.email ?? ""),
    tierId: String(row.tierId ?? refId(row.tier_id)),
    tierName: String(row.tierName ?? tier.name ?? ""),
    startDate: String(row.startDate ?? row.start_date ?? ""),
    expiryDate: String(row.expiryDate ?? row.end_date ?? ""),
    autoRenew:
      typeof row.autoRenew === "boolean"
        ? row.autoRenew
        : row.will_renew === true,
    status: String(row.status ?? "") as UserMembership["status"],
    ...(typeof row.source === "string" && row.source.trim()
      ? { source: row.source.trim() }
      : {}),
  };
}

function trackingLinkFromApi(value: unknown): TrackingLinkRow {
  const row = isRecord(value) ? value : {};
  return {
    id: String(row._id ?? ""),
    userId: String(row.user_id ?? ""),
    email: String(row.email ?? ""),
    source: String(row.source ?? ""),
    offerId: typeof row.offer_id === "number" ? row.offer_id : null,
    offerName: String(row.offer_name ?? ""),
    deeplink: String(row.deeplink ?? ""),
    clicks: numberOrDefault(row.clicks, 0),
    lastClickAt: String(row.last_click_at ?? ""),
    createDate: String(row.createdAt ?? ""),
    updateDate: String(row.updatedAt ?? ""),
  };
}

function emptyPage<T>(page = 1, limit = 10): Paginated<T> {
  return {
    data: [],
    page,
    limit,
    total: 0,
    totalPages: 0,
  };
}

function paginated<T>(
  payload: unknown,
  params: { page?: number; limit?: number } = {},
): Paginated<T> {
  const page = params.page ?? 1;
  const limit = params.limit ?? 10;

  if (Array.isArray(payload)) {
    return {
      data: payload as T[],
      page,
      limit,
      total: payload.length,
      totalPages: payload.length > 0 ? Math.ceil(payload.length / limit) : 0,
    };
  }

  if (!isRecord(payload)) return emptyPage<T>(page, limit);

  const rows = dataArray<T>(payload);
  // The Nest list endpoints answer `{ data, meta: { total, page, limit,
  // totalPages } }`, so counts read from the top level are always absent and
  // fall back to "however many rows this page happened to hold" — which renders
  // as a single page no matter how deep the collection actually is. Prefer
  // `meta`, keeping the flat reads for endpoints that do inline the counts.
  const meta = isRecord(payload.meta) ? payload.meta : {};
  return {
    data: rows,
    page: numberOrDefault(payload.page ?? meta.page, page),
    limit: numberOrDefault(payload.limit ?? meta.limit, limit),
    total: numberOrDefault(payload.total ?? meta.total, rows.length),
    totalPages: numberOrDefault(
      payload.totalPages ?? meta.totalPages,
      rows.length > 0 ? Math.ceil(rows.length / limit) : 0,
    ),
  };
}

function isNotFound(error: unknown): boolean {
  if (isRecord(error) && error.status === 404) return true;
  return (
    isRecord(error) && isRecord(error.response) && error.response.status === 404
  );
}

/* Credit score */
export async function getCreditScores(params: {
  page?: number;
  limit?: number;
  search?: string;
  tier?: string;
  minScore?: number;
  maxScore?: number;
}) {
  const { data } = await client.get<Paginated<CreditScore>>(
    "/admin/credit-scores",
    {
      params: qp(params),
    },
  );
  const page = paginated<unknown>(data, params);
  return { ...page, data: page.data.map(creditScoreFromApi) };
}

export async function getCreditScoreConfig() {
  const { data } = await client.get<ScoringConfig>(
    "/admin/credit-scores/config",
  );
  return data;
}

export async function putCreditScoreConfig(body: ScoringConfig) {
  const { data } = await client.put<{
    success: boolean;
    config: ScoringConfig;
  }>("/admin/credit-scores/config", body);
  return data;
}

/**
 * #4070: `GET /admin/credit-scores/:userId` answers `{ user: { _id, email,
 * username, credit_score, credit_tier, createdAt }, breakdown }`
 * (credit-scores.service.ts `getUserDetail`), not the `CreditScore` names.
 * Read as a `CreditScore`, every field was undefined, so the live card showed
 * 0 and the tier fell back to Bronze. The API sends no time the score last
 * changed (`createdAt` is when the account was opened), so `lastUpdated`
 * stays empty; `history` and `factors` are read only when the answer carries
 * them.
 */
function creditScoreDetailFromApi(value: unknown): CreditScore | null {
  if (!isRecord(value) || !isRecord(value.user)) return null;
  const user = value.user;
  return {
    userId: String(user._id ?? ""),
    userName: String(user.username ?? ""),
    email: String(user.email ?? ""),
    currentScore: numberOrDefault(user.credit_score, 0),
    tier: creditTierFromApi(user.credit_tier),
    lastUpdated: "",
    history: Array.isArray(value.history)
      ? (value.history as CreditScore["history"])
      : [],
    factors: Array.isArray(value.factors)
      ? (value.factors as CreditScore["factors"])
      : [],
  };
}

export async function getCreditScoreDetail(userId: string) {
  if (!userId) return null;
  try {
    const { data } = await client.get<unknown>(
      `/admin/credit-scores/${userId}`,
    );
    return creditScoreDetailFromApi(data);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

type CreditScoreAuditRow = {
  adminId: string;
  /** #4070: who made the change, as stored on the row; "" on older rows. */
  adminLabel: string;
  adminRole: string;
  fromScore: number;
  toScore: number;
  reason: string;
  timestamp: string;
};

/**
 * The API answers its stored `creditscoreaudits` rows (`admin_id`,
 * `admin_label`, `admin_role`, `previous_score`, `new_score`, `createdAt`), and
 * the mock serves the same shape (#4070). The camelCase names are still read
 * for older fixtures.
 */
function creditScoreAuditFromApi(value: unknown): CreditScoreAuditRow {
  const row = isRecord(value) ? value : {};
  const text = (...keys: string[]) =>
    String(keys.map((key) => row[key]).find((v) => v != null) ?? "");
  const score = (...keys: string[]) =>
    numberOrDefault(
      keys.map((key) => row[key]).find((v) => v != null),
      0,
    );
  return {
    adminId: text("adminId", "admin_id"),
    adminLabel: text("adminLabel", "admin_label"),
    adminRole: text("adminRole", "admin_role"),
    fromScore: score("fromScore", "previous_score"),
    toScore: score("toScore", "new_score"),
    reason: text("reason"),
    timestamp: text("timestamp", "createdAt"),
  };
}

export async function getCreditScoreAudit(
  userId: string,
): Promise<CreditScoreAuditRow[]> {
  if (!userId) return [];
  try {
    const { data } = await client.get<unknown>(
      `/admin/credit-scores/${userId}/audit`,
    );
    return dataArray<unknown>(data).map(creditScoreAuditFromApi);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
}

/**
 * #4070: the API takes the acting admin from the session, and its
 * `OverrideCreditScoreDto` declares only `newScore` and `reason`. The global
 * ValidationPipe (`forbidNonWhitelisted`) answers 400 to any other body key,
 * so only these two are sent, whatever the caller passes.
 */
export async function putCreditScoreOverride(
  userId: string,
  body: { newScore: number; reason: string },
) {
  const { data } = await client.put(`/admin/credit-scores/${userId}/override`, {
    newScore: body.newScore,
    reason: body.reason,
  });
  return data;
}

/* Membership */
export async function getMembershipStats() {
  const { data } = await client.get<unknown>("/admin/membership/stats");
  const payload = isRecord(data) ? data : {};
  const optionalNumber = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;

  return {
    totalActiveMembers: numberOrDefault(
      payload.totalActiveMembers ?? payload.active_memberships,
      0,
    ),
    newThisMonth: numberOrDefault(
      payload.newThisMonth ?? payload.new_this_month,
      0,
    ),
    revenueMtd: optionalNumber(payload.revenueMtd ?? payload.revenue_mtd),
    churnRate: optionalNumber(payload.churnRate ?? payload.churn_rate),
  };
}

export async function getMembershipTiers() {
  const { data } = await client.get<unknown>("/admin/membership/tiers");
  return dataArray<unknown>(data).flatMap((value) => {
    const tier = membershipTierFromApi(value);
    return tier ? [tier] : [];
  });
}

/*
 * #5547: a tier save or add goes through the redesign's `createTier` and
 * `updateTier` (`redesign/membership/membershipApi.ts`), which send the API's
 * own fields. The camelCase writers that were here sent a body the API refuses
 * (`forbidNonWhitelisted`), so they are gone.
 */

export async function deleteMembershipTier(id: string) {
  const { data } = await client.delete(`/admin/membership/tiers/${id}`);
  return data;
}

export async function getMembershipUsers(params: {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  tierId?: string;
  sort?: string;
  autoRenew?: string;
}) {
  const { data } = await client.get<unknown>("/admin/membership/users", {
    params: qp(params),
  });
  const page = paginated<unknown>(data, params);
  return { ...page, data: page.data.map(userMembershipFromApi) };
}

export async function getTrackingLinks(params: {
  page?: number;
  limit?: number;
  search?: string;
  userId?: string;
}) {
  const { data } = await client.get<unknown>("/admin/tracking-links", {
    params: qp(params),
  });
  const page = paginated<unknown>(data, params);
  return { ...page, data: page.data.map(trackingLinkFromApi) };
}

export async function putMembershipUserTier(userId: string, tierId: string) {
  const { data } = await client.put(`/admin/membership/users/${userId}/tier`, {
    tierId,
  });
  return data;
}

export async function putMembershipUserCancel(userId: string) {
  const { data } = await client.put(
    `/admin/membership/users/${userId}/cancel`,
    {},
  );
  return data;
}

export async function putMembershipUserAction(
  userId: string,
  action: "cancel" | "pause" | "resume" | "extend",
  // `reason`: membership cancel only; its DTO requires one (#5469).
  body?: { days?: number; reason?: string },
) {
  const { data } = await client.put(
    `/admin/membership/users/${userId}/${action}`,
    body ?? {},
  );
  return data;
}

/* Subscription */
export async function getSubscriptionStats() {
  const { data } = await client.get<unknown>("/admin/subscription/stats");
  const payload = isRecord(data) ? data : {};
  const statusCounts = isRecord(payload.by_status) ? payload.by_status : {};
  const count = (value: unknown): number =>
    Math.max(0, Math.trunc(numberOrDefault(value, 0)));

  return {
    totalSubscriptions: Object.values(statusCounts).reduce<number>(
      (total, value) => total + count(value),
      0,
    ),
    activeSubscriptions: count(statusCounts.active),
    cancelledSubscriptions: count(statusCounts.cancelled),
    activePlanValue: Math.max(0, numberOrDefault(payload.total_revenue, 0)),
  };
}

/*
 * The API serves plans and subscriptions as snake_case lean documents and
 * takes snake_case DTOs whose ValidationPipe refuses any unknown field
 * (#5286). These map both ways, so the pages read the shapes in
 * `@/types/adminModules` and a save sends only what the DTO accepts.
 */

const CYCLE_FROM_API: Readonly<Record<string, SubscriptionBillingCycle>> = {
  monthly: "monthly",
  quarterly: "quarterly",
  yearly: "annual",
};

const CYCLE_TO_API: Readonly<Record<SubscriptionBillingCycle, string>> = {
  monthly: "monthly",
  quarterly: "quarterly",
  annual: "yearly",
};

function cycleFromApi(value: unknown): SubscriptionBillingCycle | null {
  return typeof value === "string" && Object.hasOwn(CYCLE_FROM_API, value)
    ? CYCLE_FROM_API[value]
    : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A document's `_id`, from the id itself or from a populated document. */
function documentId(value: unknown): string {
  if (isRecord(value)) return documentId(value._id);
  return textOf(value);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** ISO 4217; THB, the server's default, when none can be read. */
function currencyOf(value: unknown): string {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(code) ? code : "THB";
}

function isoText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  return "";
}

function subscriptionStatusOf(value: unknown): SubscriptionStatus | null {
  return (SUBSCRIPTION_STATUSES as readonly unknown[]).includes(value)
    ? (value as SubscriptionStatus)
    : null;
}

function subscriptionPlanFromApi(value: unknown): SubscriptionPlan | null {
  if (!isRecord(value)) return null;
  return {
    id: documentId(value._id),
    name: textOf(value.name),
    description: textOf(value.description),
    price: finiteOrNull(value.price),
    currency: currencyOf(value.currency),
    billingCycle: cycleFromApi(value.billing_cycle),
    features: Array.isArray(value.features)
      ? value.features.filter(
          (feature): feature is string => typeof feature === "string",
        )
      : [],
    // The server's defaults: no trial, and a plan is active unless set off.
    trialDays: finiteOrNull(value.trial_days) ?? 0,
    status: value.is_active === false ? "inactive" : "active",
    subscriberCount: finiteOrNull(value.subscriber_count),
  };
}

/**
 * A plan add or edit as the DTO reads it. Each field is picked by name, so a
 * caller that passes a whole plan as read (its id, status, count) never sends
 * a field the API would refuse.
 */
function subscriptionPlanToApi(
  input: Partial<SubscriptionPlanInput>,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) body.name = input.name;
  if (input.description !== undefined) body.description = input.description;
  if (input.price !== undefined) body.price = input.price;
  if (input.currency !== undefined) body.currency = input.currency;
  if (input.billingCycle !== undefined) {
    body.billing_cycle = CYCLE_TO_API[input.billingCycle];
  }
  if (input.features !== undefined) body.features = input.features;
  if (input.trialDays !== undefined) body.trial_days = input.trialDays;
  if (input.status !== undefined) body.is_active = input.status === "active";
  return body;
}

function subscriptionFromApi(value: unknown): Subscription | null {
  if (!isRecord(value)) return null;
  const user = isRecord(value.user_id) ? value.user_id : {};
  const plan = isRecord(value.plan_id) ? value.plan_id : {};
  return {
    id: documentId(value._id),
    userId: documentId(value.user_id),
    userName: textOf(user.username),
    planId: documentId(value.plan_id),
    planName: textOf(plan.name),
    billingCycle: cycleFromApi(plan.billing_cycle),
    amount: finiteOrNull(plan.price),
    currency: currencyOf(plan.currency),
    startDate: isoText(value.current_period_start),
    nextBillingDate: isoText(value.current_period_end),
    pausedAt: isoText(value.paused_at) || null,
    cancelledAt: isoText(value.cancelled_at) || null,
    status: subscriptionStatusOf(value.status),
  };
}

function present<T>(value: T | null): value is T {
  return value !== null;
}

/** Each plan with its active subscribers in the admin's markets. */
export async function getSubscriptionPlans(): Promise<SubscriptionPlan[]> {
  const { data } = await client.get<unknown>("/admin/subscription/plans");
  return dataArray<unknown>(data).map(subscriptionPlanFromApi).filter(present);
}

export async function postSubscriptionPlan(input: SubscriptionPlanInput) {
  const { data } = await client.post<unknown>(
    "/admin/subscription/plans",
    subscriptionPlanToApi(input),
  );
  return subscriptionPlanFromApi(data);
}

/** Sends only the fields given, so a field nobody touched is not rewritten. */
export async function putSubscriptionPlan(
  id: string,
  changes: Partial<SubscriptionPlanInput>,
) {
  const { data } = await client.put<unknown>(
    `/admin/subscription/plans/${id}`,
    subscriptionPlanToApi(changes),
  );
  return subscriptionPlanFromApi(data);
}

export async function deleteSubscriptionPlan(id: string) {
  const { data } = await client.delete(`/admin/subscription/plans/${id}`);
  return data;
}

/**
 * The query DTO's fields only: the API refuses `plan` or `autoRenew`. The
 * search matches email and username only; one member's subscriptions are
 * read by `userId`, a 24-hex user ID (#5514).
 */
export async function getSubscriptions({
  page,
  limit,
  search,
  status,
  planId,
  userId,
}: {
  page?: number;
  limit?: number;
  search?: string;
  status?: SubscriptionStatus;
  planId?: string;
  userId?: string;
}): Promise<Paginated<Subscription>> {
  const { data } = await client.get<unknown>(
    "/admin/subscription/subscriptions",
    { params: qp({ page, limit, search, status, planId, userId }) },
  );
  const read = paginated<unknown>(data, { page, limit });
  return {
    ...read,
    data: read.data.map(subscriptionFromApi).filter(present),
  };
}

/** One subscription, mapped as the list maps its rows. */
export async function getSubscriptionDetail(id: string) {
  const { data } = await client.get<unknown>(
    `/admin/subscription/subscriptions/${id}`,
  );
  return subscriptionFromApi(data);
}

export async function putSubscriptionAction(
  id: string,
  action: "cancel" | "pause" | "resume" | "extend",
  body?: { days?: number },
) {
  const { data } = await client.put(
    `/admin/subscription/subscriptions/${id}/${action}`,
    body ?? {},
  );
  return data;
}

/* Referral */
/** One row exactly as `GET /admin/referrals` sends it. */
interface ReferralRowResponse {
  _id?: string;
  username?: string;
  referred_by?: string;
  referrer_username?: string;
  createdAt?: string;
  conversions?: number;
  earned?: number;
  pending?: number;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * #3484 S2b: a payout's state as the API sends it. Anything other than paid or
 * voided reads as pending, so a value the screen does not know is never shown
 * as paid.
 */
function bonusState(value: unknown): ReferralBonusState {
  return value === "paid" || value === "voided" ? value : "pending";
}

/**
 * 18B (#4812, R119): `taken_back` as the API sends it on a paid bonus the
 * clawback took back. Only `open` and `final` are read; anything else, or
 * nothing, is absent, so a value the screen does not know never says taken
 * back.
 */
function takenBackOf(value: unknown): { takenBack?: ReferralBonusTakenBack } {
  return value === "open" || value === "final" ? { takenBack: value } : {};
}

/**
 * 18B (#4812, R119): a count of bonuses taken back, as the insights send it.
 * Only a whole number, never below 0, is read; anything else is not.
 */
function wholeCountOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

/**
 * One API row to one table row. Shared by the whole-programme list and by one
 * member's own tab so the two screens read identically — the same reason the
 * server builds both from one query.
 */
function toReferralRow(row: ReferralRowResponse): Referral {
  return {
    id: row._id ?? "",
    inviterId: row.referred_by ?? "",
    inviterName: row.referrer_username ?? "",
    friendId: row._id ?? "",
    friendName: row.username ?? "",
    createdAt: row.createdAt ?? "",
    conversions: num(row.conversions),
    earned: num(row.earned),
    pending: num(row.pending),
  };
}

/**
 * A page of invited friends.
 *
 * The API answers `{ data, meta }` in snake_case; every table in this app reads
 * a flat `Paginated`. Translating here is what lets the mock speak the API's own
 * shape instead of the UI's — the divergence that let this screen pass locally
 * while rendering blank columns against the real system (#2604).
 */
export async function getReferrals(params: {
  page?: number;
  limit?: number;
  search?: string;
}): Promise<ReferralPage> {
  const { data } = await client.get<{
    data?: ReferralRowResponse[];
    meta?: {
      page?: number;
      limit?: number;
      total?: number;
      totalPages?: number;
      max_conversions?: number;
    };
  }>("/admin/referrals", { params: qp(params) });

  const meta = data?.meta ?? {};
  return {
    data: (data?.data ?? []).map(toReferralRow),
    page: meta.page ?? params.page ?? 1,
    limit: meta.limit ?? params.limit ?? 10,
    total: num(meta.total),
    totalPages: meta.totalPages ?? 1,
    // Falling back to the shipped limit rather than 0: a 0 would print
    // "3 of 0" under every count, which reads as nobody being able to earn.
    maxConversions: meta.max_conversions ?? 10,
  };
}

/**
 * The payout ledger: every referral bonus actually paid.
 *
 * The API answers snake_case; every table here reads camelCase. `conversionId`
 * is carried as a STRING even though the API sends a number — it is an
 * identifier to copy and paste, never a figure to do arithmetic on, and a long
 * one would lose its last digits to a float.
 *
 * `state` (#4195 BE-30b) keeps one frame's rows, paid or "Waiting or voided",
 * as `AdminV2ReferralPayoutsQuery` types it.
 */
export async function getReferralPayouts(params: {
  page?: number;
  limit?: number;
  search?: string;
  from?: string;
  to?: string;
  state?: AdminV2ReferralPayoutsQuery["state"];
}): Promise<ReferralPayoutPage> {
  const { data } = await client.get<{
    data?: {
      _id?: string;
      state?: string;
      /** 18B (#4812, R119): a paid bonus the clawback took back. */
      taken_back?: string;
      paid_at?: string;
      conversion_id?: number | string;
      inviter?: { _id?: string; username?: string };
      friend?: { _id?: string; username?: string };
      bonus?: number;
      /** #4361: the bonus row's currency; null when it cannot be read. */
      bonus_currency?: string | null;
    }[];
    meta?: {
      page?: number;
      limit?: number;
      total?: number;
      totalPages?: number;
    };
  }>("/admin/referral-payouts", { params: qp(params) });

  const meta = data?.meta ?? {};
  return {
    data: (data?.data ?? []).map((row) => ({
      id: row._id ?? "",
      state: bonusState(row.state),
      ...takenBackOf(row.taken_back),
      paidAt: row.paid_at ?? "",
      conversionId:
        row.conversion_id === undefined || row.conversion_id === null
          ? ""
          : String(row.conversion_id),
      inviterId: row.inviter?._id ?? "",
      inviterName: row.inviter?.username ?? "",
      friendId: row.friend?._id ?? "",
      friendName: row.friend?.username ?? "",
      bonus: num(row.bonus),
      // #4361: null, never THB, when the API cannot read the currency.
      bonusCurrency: row.bonus_currency || null,
    })),
    page: meta.page ?? params.page ?? 1,
    limit: meta.limit ?? params.limit ?? 20,
    total: num(meta.total),
    totalPages: meta.totalPages ?? 1,
  };
}

/**
 * Every inviter bonus owed and not paid.
 *
 * The mirror of `getReferralPayouts`. That list only ever shows money that WAS
 * paid, so an inviter who was never paid appears nowhere on it — and the honest
 * answer to "I got nothing" looks identical to "you earned nothing".
 */
export async function getReferralUnpaid(params: {
  page?: number;
  limit?: number;
}): Promise<ReferralUnpaidPage> {
  const { data } = await client.get<{
    data?: {
      _id?: string;
      conversion_id?: number | string;
      inviter?: { _id?: string; username?: string };
      friend?: { _id?: string; username?: string };
      friend_cashback?: number;
      owed?: number | null;
      reason?: string;
    }[];
    meta?: {
      page?: number;
      limit?: number;
      total?: number;
      totalPages?: number;
      owedTotal?: number;
      byReason?: Record<string, { owed?: number; count?: number }>;
    };
  }>("/admin/referral-unpaid", { params: qp(params) });

  const meta = data?.meta ?? {};
  return {
    data: (data?.data ?? []).map((row) => ({
      id: row._id ?? "",
      conversionId:
        row.conversion_id === undefined || row.conversion_id === null
          ? ""
          : String(row.conversion_id),
      inviterId: row.inviter?._id ?? "",
      inviterName: row.inviter?.username ?? "",
      friendId: row.friend?._id ?? "",
      friendName: row.friend?.username ?? "",
      friendCashback: num(row.friend_cashback),
      // null is carried through, not coerced. "We cannot value this" and
      // "nothing is owed" are different facts and the screen prints them
      // differently.
      owed:
        row.owed === null || row.owed === undefined ? null : Number(row.owed),
      reason: row.reason ?? "",
    })),
    page: meta.page ?? params.page ?? 1,
    limit: meta.limit ?? params.limit ?? 20,
    total: num(meta.total),
    totalPages: meta.totalPages ?? 1,
    owedTotal: num(meta.owedTotal),
    byReason: Object.fromEntries(
      Object.entries(meta.byReason ?? {}).map(([reason, v]) => [
        reason,
        { owed: num(v?.owed), count: num(v?.count) },
      ]),
    ),
  };
}

/**
 * The five figures above the Referral page.
 *
 * The API answers snake_case; every screen here reads camelCase.
 * `joinToShopPercent` is carried through as `null` rather than coerced to 0 —
 * "nobody joined" and "nobody who joined has shopped" are different facts and
 * the panel prints them differently.
 */
export async function getReferralInsights(params: {
  range?: string;
}): Promise<ReferralInsights> {
  const { data } = await client.get<{
    range?: string;
    currency?: string;
    inviters?: number;
    friends_joined?: number;
    friends_shopped?: number;
    join_to_shop_percent?: number | null;
    bonus_paid?: number;
    bonus_paid_other_currencies?: {
      currency?: string;
      count?: number;
      amount?: number;
      /**
       * 18B (#4812, R119): of these, how many were taken back; sent only when >
       * 0.
       */
      taken_back_count?: number;
    }[];
    bonus_paid_currency_unknown?: number;
    /**
     * 18B (#4812, R119): of the THB bonuses, how many were taken back; sent
     * only when > 0.
     */
    bonus_paid_taken_back?: number;
  }>("/admin/referral-insights", { params: qp(params) });

  const takenBack = wholeCountOf(data?.bonus_paid_taken_back);
  return {
    range: data?.range ?? params.range ?? "30d",
    currency: data?.currency ?? "THB",
    inviters: num(data?.inviters),
    friendsJoined: num(data?.friends_joined),
    friendsShopped: num(data?.friends_shopped),
    joinToShopPercent:
      typeof data?.join_to_shop_percent === "number"
        ? data.join_to_shop_percent
        : null,
    bonusPaid: num(data?.bonus_paid),
    // #4361: what Bonus paid (THB only) leaves out. Each other currency keeps
    // its own code and money; nothing is converted or added to THB.
    bonusPaidOtherCurrencies: (data?.bonus_paid_other_currencies ?? []).map(
      (other) => {
        // 18B (#4812, R119): how many of this currency's bonuses were taken
        // back; its count and money stay gross (founder, R119).
        const takenBackCount = wholeCountOf(other.taken_back_count);
        return {
          currency: other.currency ?? "",
          count: num(other.count),
          amount: num(other.amount),
          ...(takenBackCount === undefined ? {} : { takenBackCount }),
        };
      },
    ),
    bonusPaidCurrencyUnknown: num(data?.bonus_paid_currency_unknown),
    // 18B (#4812, R119): of the THB bonuses in Bonus paid, how many were taken
    // back, read only above 0; Bonus paid above stays gross (founder, R119).
    ...(takenBack !== undefined && takenBack > 0
      ? { bonusPaidTakenBack: takenBack }
      : {}),
  };
}

/**
 * The invite funnel: where an invited friend stops.
 *
 * Recording is always on since #3101, so zeros mean nobody opened an invite
 * link in the range, not that recording was switched off.
 */
export async function getReferralClaims(params: {
  status?: string;
  page?: string;
  limit?: string;
}): Promise<{ items: ReferralClaim[]; total: number }> {
  const { data } = await client.get<{
    items?: {
      id?: string;
      claimant_id?: string;
      claimant_name?: string;
      inviter_id?: string;
      inviter_name?: string;
      referral_code?: string;
      status?: string;
      filed_at?: string | null;
      decided_at?: string | null;
      decided_by?: string | null;
      decided_reason?: string | null;
      evidence?: string | null;
      masked?: string | null;
      named_by?: string | null;
    }[];
    total?: number;
  }>("/admin/referral-claims", { params: qp(params) });

  return {
    items: (data?.items ?? []).map((row) => ({
      id: row?.id ?? "",
      claimantId: row?.claimant_id ?? "",
      claimantName: row?.claimant_name ?? "",
      inviterId: row?.inviter_id ?? "",
      inviterName: row?.inviter_name ?? "",
      namedBy: row?.named_by ?? "",
      masked: row?.masked ?? "",
      evidence: row?.evidence ?? "",
      referralCode: row?.referral_code ?? "",
      status: row?.status ?? "",
      filedAt: row?.filed_at ?? null,
      decidedAt: row?.decided_at ?? null,
      decidedBy: row?.decided_by ?? null,
      decidedReason: row?.decided_reason ?? null,
    })),
    total: num(data?.total),
  };
}

/**
 * Settle one claim. The ONLY write in the referral admin surface, and the
 * reason it answers a status rather than throwing on refusal: "the friend
 * gained an inviter while this waited" is a real outcome an operator has to
 * read, not an error.
 */
export async function decideReferralClaim(
  claimId: string,
  /** `friend_id`: for a report no account matched, the account found by hand. */
  body: { approve: boolean; friend_id?: string; reason?: string },
): Promise<{ settled: boolean; status: string }> {
  const { data } = await client.post<{ settled?: boolean; status?: string }>(
    `/admin/referral-claims/${encodeURIComponent(claimId)}/decide`,
    body,
  );
  return { settled: data?.settled === true, status: data?.status ?? "" };
}

export async function getFriendJourney(
  friendId: string,
): Promise<ReferralJourney[]> {
  const { data } = await client.get<{
    journeys?: {
      referral_code?: string;
      device?: string;
      link_shape?: string | null;
      consent_granted?: boolean;
      first_seen_at?: string | null;
      last_seen_at?: string | null;
      converted_at?: string | null;
      stopped_at?: string | null;
      steps?: {
        step?: string;
        reached?: boolean;
        reached_at?: string | null;
      }[];
    }[];
  }>(`/admin/referrals/${encodeURIComponent(friendId)}/journey`);

  return (data?.journeys ?? []).map((row) => ({
    referralCode: row?.referral_code ?? "",
    device: row?.device ?? "unknown",
    linkShape: row?.link_shape ?? null,
    consentGranted: row?.consent_granted === true,
    firstSeenAt: row?.first_seen_at ?? null,
    lastSeenAt: row?.last_seen_at ?? null,
    convertedAt: row?.converted_at ?? null,
    stoppedAt: row?.stopped_at ?? null,
    steps: (row?.steps ?? []).map((step) => ({
      step: step?.step ?? "",
      reached: step?.reached === true,
      reachedAt: step?.reached_at ?? null,
    })),
  }));
}

export async function getReferralFunnel(params: {
  range?: string;
}): Promise<ReferralFunnel> {
  const { data } = await client.get<{
    range?: string;
    steps?: {
      step?: string;
      reached?: number;
      lost?: number | null;
      lost_percent?: number | null;
    }[];
    devices?: {
      device?: string;
      opened?: number;
      joined?: number;
      join_percent?: number | null;
    }[];
    dead_links?: {
      referral_code?: string;
      opened?: number;
      shown?: number;
      dead_percent?: number;
    }[];
    holding?: { visitors?: number; next_deletion?: string | null };
  }>("/admin/referral-funnel", { params: qp(params) });

  // `?? null` rather than `num()` on every rate: null means "not measured", and
  // collapsing it to 0 would turn an unanswered question into a false answer.
  return {
    range: data?.range ?? params.range ?? "30d",
    steps: (data?.steps ?? []).map((row) => ({
      step: row?.step ?? "",
      reached: num(row?.reached),
      lost: typeof row?.lost === "number" ? row.lost : null,
      lostPercent:
        typeof row?.lost_percent === "number" ? row.lost_percent : null,
    })),
    devices: (data?.devices ?? []).map((row) => ({
      device: row?.device ?? "unknown",
      opened: num(row?.opened),
      joined: num(row?.joined),
      joinPercent:
        typeof row?.join_percent === "number" ? row.join_percent : null,
    })),
    deadLinks: (data?.dead_links ?? []).map((row) => ({
      referralCode: row?.referral_code ?? "",
      opened: num(row?.opened),
      shown: num(row?.shown),
      deadPercent: num(row?.dead_percent),
    })),
    holding: {
      visitors: num(data?.holding?.visitors),
      nextDeletion: data?.holding?.next_deletion ?? null,
    },
  };
}

/**
 * The Referrals tab on one member's own page.
 *
 * Rows are translated by the SAME mapper as the main list, because the API
 * builds them with the same code: two mappers here would be two places for the
 * screens to start disagreeing about what one friend earned.
 */
export async function getUserReferralSummary(
  userId: string,
  params: ReferralFriendsQuery = {},
): Promise<UserReferralSummary> {
  const { data } = await client.get<{
    user?: { _id?: string; username?: string; referral_code?: string };
    invited_by?: { _id?: string; username?: string } | null;
    totals?: {
      friends?: number;
      conversions?: number;
      earned?: number;
      pending?: number;
    };
    data?: ReferralRowResponse[];
    meta?: {
      page?: number;
      limit?: number;
      total?: number;
      totalPages?: number;
      max_conversions?: number;
    };
  }>(`/admin/referrals/user/${encodeURIComponent(userId)}`, {
    params: qp(params),
  });

  const meta = data?.meta ?? {};
  const totals = data?.totals ?? {};
  return {
    user: {
      id: data?.user?._id ?? userId,
      username: data?.user?.username ?? "",
      referralCode: data?.user?.referral_code ?? "",
    },
    // Null, never an empty object: "joined on their own" is a fact the header
    // states out loud, and a blank name beside a filled one reads as a failure.
    invitedBy: data?.invited_by?._id
      ? {
          id: data.invited_by._id,
          username: data.invited_by.username ?? "",
        }
      : null,
    totals: {
      friends: num(totals.friends),
      conversions: num(totals.conversions),
      earned: num(totals.earned),
      pending: num(totals.pending),
    },
    data: (data?.data ?? []).map(toReferralRow),
    page: meta.page ?? params.page ?? 1,
    limit: meta.limit ?? params.limit ?? 10,
    total: num(meta.total),
    totalPages: meta.totalPages ?? 1,
    maxConversions: meta.max_conversions ?? 10,
  };
}

/**
 * The receipt behind one referral row.
 *
 * Translated here for the same reason the list is: the API answers snake_case
 * and every screen in this app reads camelCase. Numbers are defended because a
 * missing figure must print as a dash, never as a zero somebody could read as
 * "this friend earned nothing".
 */
export async function getReferralReceipt(
  friendId: string,
): Promise<ReferralReceipt> {
  const { data } = await client.get<{
    inviter?: { _id?: string; username?: string };
    friend?: { _id?: string; username?: string; createdAt?: string };
    max_conversions?: number;
    lines?: {
      conversion_id?: string;
      state?: string;
      /** 18B (#4812, R119): a paid bonus the clawback took back. */
      taken_back?: string;
      paid_at?: string | null;
      friend_received?: number | null;
      percent?: number;
      bonus?: number;
    }[];
    totals?: {
      slots?: number;
      conversions?: number;
      friend_received?: number;
      earned?: number;
    };
  }>(`/admin/referrals/${encodeURIComponent(friendId)}/receipt`);

  return {
    inviter: {
      id: data?.inviter?._id ?? "",
      name: data?.inviter?.username ?? "",
    },
    friend: {
      id: data?.friend?._id ?? "",
      name: data?.friend?.username ?? "",
      createdAt: data?.friend?.createdAt ?? "",
    },
    maxConversions: num(data?.max_conversions),
    lines: (data?.lines ?? []).map((line) => ({
      conversion_id: line.conversion_id ?? "",
      state: bonusState(line.state),
      ...takenBackOf(line.taken_back),
      paid_at: line.paid_at ?? null,
      friend_received:
        typeof line.friend_received === "number" &&
        Number.isFinite(line.friend_received)
          ? line.friend_received
          : null,
      percent: num(line.percent),
      bonus: num(line.bonus),
    })),
    totals: {
      conversions: num(data?.totals?.conversions),
      slots: num(data?.totals?.slots),
      friendReceived: num(data?.totals?.friend_received),
      earned: num(data?.totals?.earned),
    },
  };
}

/* Missing orders */
export async function getMissingOrderStats() {
  const { data } = await client.get<{
    /** Claim counts per status; `pending` is New (not sent to the partner). */
    byStatus?: Record<string, number>;
    pendingReview: number;
    approvedWeek: number;
    rejectedWeek: number;
    avgResolutionHours: number;
    /** #3676: when the oldest claim still to send was filed; null when none. */
    oldestPendingAt?: string | null;
    /**
     * #3502 frame counts. `approved` is not paid yet. `paid` is the partner
     * paid word. `stageCountCapped` means the paid split did not read every
     * approved claim.
     */
    byStage?: {
      toSend: number;
      submitted: number;
      approved: number;
      paid: number;
      rejected: number;
      /** #3115: sent 30 or more days ago, no partner record yet. Absent on an older API. */
      noAnswer?: number;
    };
    stageCountCapped?: boolean;
  }>("/admin/missing-orders/stats");
  return data;
}

export async function getMissingOrders(params: {
  page?: number;
  limit?: number;
  search?: string;
  /** One status, or a comma list such as `pending,under_review` (#3481). */
  status?: string;
  from?: string;
  to?: string;
  offerId?: string;
  /** Only this member's claims (#3481). */
  userId?: string;
  /** Partner network: involve, optimise, manual, accesstrade, impact (#3502). */
  partner?: string;
  /** Frame: to_send, submitted, approved, paid, rejected (#3502), or no_answer (#3115). */
  stage?: string;
}) {
  const { data } = await client.get<Paginated<MissingOrderClaim>>(
    "/admin/missing-orders",
    {
      params: qp(params),
    },
  );
  const payload: unknown = data;
  if (isRecord(payload) && isRecord(payload.meta)) {
    const rows = dataArray<MissingOrderClaim>(payload);
    return {
      data: rows,
      page: numberOrDefault(payload.meta.page, params.page ?? 1),
      limit: numberOrDefault(payload.meta.limit, params.limit ?? 10),
      total: numberOrDefault(payload.meta.total, rows.length),
      totalPages: numberOrDefault(
        payload.meta.totalPages,
        rows.length > 0 ? Math.ceil(rows.length / (params.limit ?? 10)) : 0,
      ),
    };
  }
  return paginated<MissingOrderClaim>(payload, params);
}

export async function getMissingOrderDetail(id: string) {
  const { data } = await client.get<MissingOrderClaim>(
    `/admin/missing-orders/${id}`,
  );
  return data;
}

// #3115: there is no approve or reject call. Only the partner's own record
// decides a claim (the API's partner-record sync).
// #3503: there is no undo or assign call. Submit is one-way, and nobody is
// assigned a claim.

/**
 * New → Sent to partner: an admin sent this claim to the partner's claim tool.
 * One-way (#3503): the API records who and when, and nothing undoes it.
 */
export async function putMissingOrderSubmit(id: string) {
  const { data } = await client.put(`/admin/missing-orders/${id}/submit`, {});
  return data;
}

export async function postMissingOrderNote(id: string, note: string) {
  const { data } = await client.post(`/admin/missing-orders/${id}/notes`, {
    text: note,
  });
  return data;
}

/* Wallet */
export async function getWalletDetail(userId: string) {
  const { data } = await client.get<{
    wallet: UserWallet;
    recentTransactions: Transaction[];
  }>(`/admin/wallets/${userId}`);
  return data;
}

export async function getWalletAdjustments(userId: string) {
  const { data } = await client.get<{ data: WalletAdjustment[] }>(
    `/admin/wallets/${userId}/adjustments`,
  );
  return data.data;
}

/** #3479: freezing or unfreezing needs a stated reason (5-500 characters). */
export async function putWalletFreeze({
  userId,
  reason,
}: {
  userId: string;
  reason: string;
}) {
  const { data } = await client.put(`/admin/wallets/${userId}/freeze`, {
    reason,
  });
  return data;
}

export async function putWalletUnfreeze({
  userId,
  reason,
}: {
  userId: string;
  reason: string;
}) {
  const { data } = await client.put(`/admin/wallets/${userId}/unfreeze`, {
    reason,
  });
  return data;
}

/** One row of a member's freeze log (#3479). Older rows carry no reason or role. */
export type WalletFreezeLogRow = {
  occurred_at: string;
  action: "wallet.frozen" | "wallet.unfrozen";
  reason: string | null;
  actor_label: string | null;
  actor_role: string | null;
};

export async function getWalletFreezeLog(
  userId: string,
  params: { page?: number; limit?: number } = {},
) {
  const { data } = await client.get<{
    data: WalletFreezeLogRow[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }>(`/admin/wallets/${userId}/freeze-log`, {
    params: { page: params.page ?? 1, limit: params.limit ?? 20 },
  });
  return data;
}

export async function postWalletAdjust(
  userId: string,
  body: {
    type: "credit" | "debit";
    amount: number;
    currency: WalletAdjustment["currency"];
    reason: string;
    /** #3483: a credit with a type is the one reward record. */
    reward_kind?: RewardHistoryKind;
    reference?: string;
    /** #3114: a compensation names its order: partner, shop offer ID, order number. */
    order_partner?: "involve";
    order_shop_offer_id?: number;
    order_number?: string;
  },
  idempotencyKey: string,
) {
  const { data } = await client.post(`/admin/wallets/${userId}/adjust`, body, {
    headers: { "Idempotency-Key": idempotencyKey },
  });
  return data;
}

/* Rewards and compensation (#3483) */
export type RewardHistoryKind = "prize" | "giveaway" | "compensation";

/** One row of `GET /admin/rewards`: any of the three reward record shapes. */
export type RewardHistoryRow = {
  given_at: string | null;
  user_id: string | null;
  username: string | null;
  reward_kind: RewardHistoryKind | null;
  amount: number;
  currency: string;
  reason: string | null;
  reference: string | null;
  given_by: string | null;
  /** #3504 S2b: `scheduled_reward` is a later payout not paid (yet). */
  source: "wallet_adjustment" | "reward_conversion" | "scheduled_reward";
  source_id: string;
  /** #3504 S2b: `given`, or a later payout's state. An older API sends none: given. */
  status?: AdminV2RewardRowStatus;
  /** The later payout this row is, or that paid it. */
  scheduled_id?: string;
  /** When the later payout was set to pay (UTC). */
  pay_at?: string;
  /** On a row a later payout paid: paid more than 5 minutes after `pay_at`. */
  late?: boolean;
  /** On a `not_given` row. */
  not_given_code?: AdminV2RewardScheduleNotGivenCode;
  /** On a `cancelled` row: when, by whom (the admin's name) and why. */
  cancelled_at?: string;
  cancelled_by?: string;
  cancel_reason?: string;
};

export async function getRewardHistory(
  params: {
    page?: number;
    limit?: number;
    user?: string;
    kind?: RewardHistoryKind;
    from?: string;
    to?: string;
    /** #4178: the admin ID from `getRewardGivers`. */
    given_by?: string;
    /** #4178: part of a username, member ID, reason or reference. */
    q?: string;
    /** #3504 S2b: a later payout's state, or `all`; omit for `given`, today's answer. */
    status?: AdminV2RewardHistoryStatus;
  } = {},
) {
  const { data } = await client.get<{
    data: RewardHistoryRow[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }>("/admin/rewards", { params });
  return data;
}

/**
 * #4178: one admin in the Given by filter of `GET /admin/rewards`: an ID and a
 * username, never an email.
 */
export type RewardGiver = { id: string; name: string };

/** #4178: the admins who gave a reward this admin can see. */
export async function getRewardGivers(): Promise<RewardGiver[]> {
  const { data } = await client.get<{ data: RewardGiver[] }>(
    "/admin/rewards/givers",
  );
  return dataArray<RewardGiver>(data);
}

export async function resolveCashbackRequest(
  conversionId: number,
  action: "approve" | "reject",
  reason?: string,
) {
  const { data } = await client.post(
    `/admin/wallets/cashback-request/${conversionId}`,
    { action, reason },
  );
  return data;
}

/* Transactions */
export async function getTransactions(params: {
  page?: number;
  limit?: number;
  search?: string;
  type?: string;
  status?: string;
}) {
  const { data } = await client.get<Paginated<Transaction>>(
    "/admin/transactions",
    {
      params: qp(params),
    },
  );
  const page = paginated<unknown>(data, params);
  return { ...page, data: page.data.map(transactionFromApi) };
}

/**
 * Export (`GET /admin/transactions/export`, support and up). The API sends
 * text/csv; the admin mock still answers `{ csv }` (mockAdminFeatures.ts), so
 * both are read, and anything else is no file. A leading byte-order mark is
 * dropped from either, as a browser drops it, so the page adds exactly one.
 * Read as the redesign's `exportTransactionsCsv` reads it (#5304: reading
 * `data.csv` from the API's text gave a file that said "undefined").
 */
export async function getTransactionExport(): Promise<string> {
  const { data } = await client.get<unknown>("/admin/transactions/export");
  const csv =
    typeof data === "string"
      ? data
      : isRecord(data) && typeof data.csv === "string"
        ? data.csv
        : null;
  if (csv === null) throw new Error("The server sent no file.");
  return csv.replace(/^\uFEFF/, "");
}

/**
 * One transaction (`GET /admin/transactions/:id`): the API's mapped row with
 * the stored record as `raw`. `transactionFromApi` keeps every field it does
 * not rename, so the classic window reads the flag from this answer as the
 * redesign does (`readFlagState`: `_id`, `flagged`, `status`, `raw`). The id
 * is encoded, as the flag write's is.
 */
export async function getTransactionDetail(id: string) {
  const { data } = await client.get<Transaction>(
    `/admin/transactions/${encodeURIComponent(id)}`,
  );
  return transactionFromApi(data);
}

/** What the API's `FlagTransactionDto` reads: all three fields are required. */
type TransactionFlagWrite = {
  id: string;
  type: AdminV2TransactionType;
  flagged: boolean;
  /** Trimmed, 1 to 500 characters: the API refuses anything else. */
  reason: string;
};

/**
 * Flag or Remove flag (`PUT /admin/transactions/:id/flag`, approver with
 * conversion:manage). Without `type` the API answers 400 and saves nothing
 * (#5304). Clearing a flag releases a hold, so the classic page sends
 * `flagged: false` only on an admin's flag (`TransactionDetail.tsx`).
 */
export async function putTransactionFlag({
  id,
  type,
  flagged,
  reason,
}: TransactionFlagWrite): Promise<unknown> {
  const { data } = await client.put<unknown>(
    `/admin/transactions/${encodeURIComponent(id)}/flag`,
    { type, flagged, reason },
  );
  return data;
}

/* Discover */
export async function getDiscoverSections() {
  // GET /admin/discover/sections returns the section array itself, not a
  // `{ sections }` envelope. Reading `.sections` yielded undefined on every
  // call, which TanStack Query rejects outright ("Query data cannot be
  // undefined"), so the Discover screen could never render a section.
  const { data } = await client.get<
    {
      id: string;
      type: DiscoverSectionType;
      items: DiscoverItem[];
    }[]
  >("/admin/discover/sections");
  return Array.isArray(data) ? data : [];
}

export async function putDiscoverReorder(
  type: DiscoverSectionType,
  order: string[],
) {
  const { data } = await client.put(
    `/admin/discover/sections/${type}/reorder`,
    { order },
  );
  return data;
}

export async function postDiscoverItem(
  type: DiscoverSectionType,
  body: Partial<DiscoverItem>,
) {
  const { data } = await client.post<DiscoverItem>(
    `/admin/discover/sections/${type}/items`,
    body,
  );
  return data;
}

export async function putDiscoverItem(
  type: DiscoverSectionType,
  id: string,
  body: Partial<DiscoverItem>,
) {
  const { data } = await client.put(
    `/admin/discover/sections/${type}/items/${id}`,
    body,
  );
  return data;
}

export async function deleteDiscoverItem(
  type: DiscoverSectionType,
  id: string,
) {
  const { data } = await client.delete(
    `/admin/discover/sections/${type}/items/${id}`,
  );
  return data;
}

/* Search */
/**
 * The admin social-login matrix (#1823).
 *
 * Absent platforms and providers are omitted by the API rather than defaulted to
 * false — an omission means "no opinion recorded", and every client falls back to
 * its own compiled default. The UI must therefore render three states, not two:
 * on, off, and never configured.
 *
 * Query key `"base"` is the omit-market document (`/auth-providers`). A country
 * page must use the ISO so a VN fetch cannot paint the base screen.
 */
export function authProviderAvailabilityQueryKey(market?: string) {
  return ["admin", "auth-provider-availability", market ?? "base"] as const;
}

function authProviderAvailabilityPath(market?: string): string {
  const query = qp({ market });
  const suffix = query.toString() ? `?${query}` : "";
  return `/admin/auth-provider-availability${suffix}`;
}

export async function getAuthProviderAvailability(market?: string) {
  const { data } = await client.get<AuthProviderAvailability>(
    authProviderAvailabilityPath(market),
  );
  return data ?? {};
}

/**
 * PATCH a list of cell changes, never the whole matrix: two admins editing
 * different platforms in separate tabs must not overwrite each other's untouched
 * cells.
 *
 * Returns 409 with the rule text when the result would leave iOS offering a
 * third-party provider without Sign in with Apple. The caller must surface that
 * message — it names the App Store guideline, which is the only thing that makes
 * the refusal actionable.
 */
export async function patchAuthProviderAvailability(
  changes: ReadonlyArray<{
    platform: AuthPlatform;
    provider: AuthProviderId;
    enabled: boolean;
  }>,
  market?: string,
) {
  // The wire shape is the API's UpdateAuthProviderAvailabilityDto: a
  // platform-keyed matrix, validated with forbidNonWhitelisted — any other
  // top-level key is rejected with 400 before the 4.8 rail is even consulted.
  // The per-cell list stays the function's signature because it matches how
  // the matrix component stages edits; only the body is reshaped.
  const body: Partial<
    Record<AuthPlatform, Partial<Record<AuthProviderId, boolean>>>
  > = {};
  for (const { platform, provider, enabled } of changes) {
    (body[platform] ??= {})[provider] = enabled;
  }

  const { data } = await client.patch<AuthProviderAvailability>(
    authProviderAvailabilityPath(market),
    body,
  );
  return data ?? {};
}

export async function getSearchRules() {
  const { data } = await client.get<{ data: SearchRule[] }>(
    "/admin/search/rules",
  );
  return dataArray<SearchRule>(data);
}

export async function postSearchRule(body: SearchRuleInput) {
  const { data } = await client.post<SearchRule>("/admin/search/rules", body);
  return data;
}

export async function putSearchRule(
  id: string,
  body: Partial<SearchRuleInput>,
) {
  const { data } = await client.put<SearchRule>(
    `/admin/search/rules/${id}`,
    body,
  );
  return data;
}

export async function deleteSearchRule(id: string) {
  const { data } = await client.delete<{ success: boolean }>(
    `/admin/search/rules/${id}`,
  );
  return data;
}

export async function getFeaturedTerms() {
  const { data } = await client.get<{ data: FeaturedSearchTerm[] }>(
    "/admin/search/featured-terms",
  );
  return data.data;
}

export async function postFeaturedTerm(body: Partial<FeaturedSearchTerm>) {
  const { data } = await client.post<FeaturedSearchTerm>(
    "/admin/search/featured-terms",
    body,
  );
  return data;
}

export async function putFeaturedTerm(
  id: string,
  body: Partial<FeaturedSearchTerm>,
) {
  const { data } = await client.put(`/admin/search/featured-terms/${id}`, body);
  return data;
}

export async function deleteFeaturedTerm(id: string) {
  const { data } = await client.delete(`/admin/search/featured-terms/${id}`);
  return data;
}

export async function putFeaturedTermsReorder(order: string[]) {
  const { data } = await client.put("/admin/search/featured-terms/reorder", {
    order,
  });
  return data;
}

export async function getBoostRules() {
  const { data } = await client.get<{ data: BoostRule[] }>(
    "/admin/search/boost-rules",
  );
  return data.data;
}

export async function postBoostRule(body: Partial<BoostRule>) {
  const { data } = await client.post<BoostRule>(
    "/admin/search/boost-rules",
    body,
  );
  return data;
}

export async function putBoostRule(id: string, body: Partial<BoostRule>) {
  const { data } = await client.put(`/admin/search/boost-rules/${id}`, body);
  return data;
}

export async function deleteBoostRule(id: string) {
  const { data } = await client.delete(`/admin/search/boost-rules/${id}`);
  return data;
}

export async function getSearchBlacklist() {
  const { data } = await client.get<{ data: BlacklistKeyword[] }>(
    "/admin/search/blacklist",
  );
  return data.data;
}

export async function postSearchBlacklist(body: Partial<BlacklistKeyword>) {
  const { data } = await client.post<BlacklistKeyword>(
    "/admin/search/blacklist",
    body,
  );
  return data;
}

export async function deleteSearchBlacklist(id: string) {
  const { data } = await client.delete(`/admin/search/blacklist/${id}`);
  return data;
}

export async function postSearchBlacklistImport(keywords: string[]) {
  const { data } = await client.post("/admin/search/blacklist/import", {
    keywords,
  });
  return data;
}

export async function getAffiliateCatalogCoverage() {
  const { data } = await client.get<{
    sources: AffiliateCatalogSourceCoverage[];
  }>("/admin/affiliate/catalog-coverage");
  return data.sources;
}

export async function postAffiliateSyncOffers() {
  const { data } = await client.post<AffiliateSyncOffersResponse>(
    "/admin/affiliate/sync-offers",
  );
  return data;
}

/* Stuck reservations (affiliate mint) */
export async function getStuckReservations() {
  const { data } = await client.get<{ rows: StuckReservationRow[] }>(
    "/admin/affiliate/stuck-reservations",
  );
  return data.rows;
}

export async function postStuckReservationsClear(reservationIds: string[]) {
  const { data } = await client.post<{
    cleared: number;
    refused: Array<{ reservation_id: string; reason: ClearRefusal }>;
  }>("/admin/affiliate/stuck-reservations/clear", {
    reservation_ids: reservationIds,
  });
  return data;
}

export async function getTrackingLivenessList(query: {
  page?: number;
  limit?: number;
  hop_class?: string;
  partner_availability?: string;
  search?: string;
  market?: string;
}): Promise<TrackingLivenessListResponse> {
  const { data } = await client.get<TrackingLivenessListResponse>(
    `/admin/tracking-liveness?${qp(query).toString()}`,
  );
  return data;
}

export async function getTrackingLivenessRun(
  runId: string,
): Promise<TrackingLivenessRun> {
  const { data } = await client.get<TrackingLivenessRun>(
    `/admin/tracking-liveness/runs/${runId}`,
  );
  return data;
}

export async function postTrackingLivenessProbe(
  id: string,
): Promise<TrackingLivenessRow> {
  const { data } = await client.post<TrackingLivenessRow>(
    `/admin/tracking-liveness/${id}/probe`,
  );
  return data;
}

export async function postTrackingLivenessCatalogProbe(): Promise<{
  run_id: string;
  status: string;
}> {
  const { data } = await client.post<{ run_id: string; status: string }>(
    "/admin/tracking-liveness/catalog-probe",
  );
  return data;
}

export async function postTrackingLivenessRelink(
  id: string,
): Promise<TrackingLivenessRow> {
  const { data } = await client.post<TrackingLivenessRow>(
    `/admin/tracking-liveness/${id}/relink`,
  );
  return data;
}

export async function postTrackingLivenessRelinkScan(): Promise<{
  run_id: string;
  status: string;
}> {
  const { data } = await client.post<{ run_id: string; status: string }>(
    "/admin/tracking-liveness/relink-scan",
  );
  return data;
}

export async function postTrackingLivenessUnhide(
  id: string,
  body: { override?: boolean; reason?: string } = {},
): Promise<TrackingLivenessRow> {
  const { data } = await client.post<TrackingLivenessRow>(
    `/admin/tracking-liveness/${id}/unhide`,
    body,
  );
  return data;
}

export async function postTrackingLivenessClearOverride(
  id: string,
): Promise<TrackingLivenessRow> {
  const { data } = await client.post<TrackingLivenessRow>(
    `/admin/tracking-liveness/${id}/clear-override`,
  );
  return data;
}

export async function postTrackingLivenessCatalogSync(): Promise<{
  run_id: string;
  status: string;
}> {
  const { data } = await client.post<{ run_id: string; status: string }>(
    "/admin/tracking-liveness/catalog-sync",
  );
  return data;
}

/**
 * #3112 accept this list: the short-list guard's state per partner. Every
 * admin may read it.
 */
export async function getPartnerLists(): Promise<{
  data: PartnerListStatus[];
}> {
  const { data } = await client.get<{ data: PartnerListStatus[] }>(
    "/admin/partner-lists",
  );
  return data;
}

/** Super admin only. Shows what accepting the refused list changes. */
export async function postPartnerListAcceptPreview(
  source: PartnerListStatus["source"],
): Promise<PartnerListAcceptPreview> {
  const { data } = await client.post<PartnerListAcceptPreview>(
    `/admin/partner-lists/${encodeURIComponent(source)}/accept/preview`,
  );
  return data;
}

/**
 * Super admin only. Accepts exactly the refused list the preview showed; a
 * newer list since answers 409 and has to be previewed again.
 */
export async function postPartnerListAccept(
  source: PartnerListStatus["source"],
  body: {
    reason: string;
    confirm: true;
    refused_at: string;
    refused_count: number;
  },
): Promise<PartnerListAcceptResult> {
  const { data } = await client.post<PartnerListAcceptResult>(
    `/admin/partner-lists/${encodeURIComponent(source)}/accept`,
    body,
  );
  return data;
}
