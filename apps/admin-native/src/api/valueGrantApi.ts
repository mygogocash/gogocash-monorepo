/**
 * Granting value to a user: points and conversion rewards.
 *
 * These are the two admin surfaces that MINT balance rather than move or
 * display it. They do not share an endpoint or a payload, but they share the
 * only thing that matters here — "credit N to user X, right now, with no undo".
 *
 * Modelled as one kind-parameterised call so the confirmation wording has a
 * single implementation. On this band the confirmation IS the control, and two
 * copies of it are two chances for one to say less than the other.
 */
import type { AdminApiClient } from "./client";
import { randomUUID } from "expo-crypto";

export type ValueGrantKind = "points" | "reward";

export type ValueGrant = {
  kind: ValueGrantKind;
  /** point_name / reward_type — a label, not an identifier. */
  label: string;
  amount: number;
  /** Recipient as the operator typed it. The API resolves it. */
  user: string;
  /** Rewards only. Points have no currency. */
  currency?: string;
};

/**
 * The bounded, non-PII subset of a definite reward response that is safe to
 * retain in the native command journal. The command record already carries
 * the exact normalized effect, owner, environment, and idempotency key.
 */
export type RewardGrantReceipt = Readonly<{
  conversionId: string;
  providerConversionId: string;
  memberId: string;
  status: "approved";
  amount: number;
  currency: string;
}>;

export class InvalidGrantError extends Error {}

export class InvalidRewardGrantResponseError extends Error {
  constructor() {
    super(
      "The reward endpoint returned an unverified success response. The command key was retained for safe reconciliation.",
    );
    this.name = "InvalidRewardGrantResponseError";
  }
}

const REWARD_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;
const REWARD_IDEMPOTENCY_KEY_MAX_LENGTH = 128;
const MEMBER_ID_PATTERN = /^[a-f0-9]{24}$/;

export function normalizeRewardGrantIntent(grant: ValueGrant): string {
  assertGrantable(grant);
  if (grant.kind !== "reward") {
    throw new InvalidGrantError("Only reward grants have command identity.");
  }
  return JSON.stringify({
    version: 2,
    reward_type: grant.label.trim(),
    reward_amount: Number(grant.amount),
    reward_currency: grant.currency?.trim().toUpperCase(),
    user_id: grant.user.trim().toLowerCase(),
  });
}

export function isValidRewardGrantIdempotencyKey(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= REWARD_IDEMPOTENCY_KEY_MAX_LENGTH &&
    REWARD_IDEMPOTENCY_KEY_PATTERN.test(value)
  );
}

/** Generated once when the operator stages a reward intent, never per send. */
export function createRewardGrantIdempotencyKey(): string {
  // Expo Crypto is a declared native dependency. Do not rely on Node's Web
  // Crypto leaking into Hermes, and never fall back to timestamp/Math.random.
  const key = `native-reward:${randomUUID()}`;
  if (!isValidRewardGrantIdempotencyKey(key)) {
    throw new Error("Could not create a valid reward command identity.");
  }
  return key;
}

const RECEIPT_IDENTIFIER_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const RECEIPT_CURRENCY_PATTERN = /^[A-Z]{3}$/;

export function isValidRewardGrantReceipt(
  value: unknown,
): value is RewardGrantReceipt {
  if (!value || typeof value !== "object") return false;
  const receipt = value as Partial<RewardGrantReceipt>;
  return (
    typeof receipt.conversionId === "string" &&
    RECEIPT_IDENTIFIER_PATTERN.test(receipt.conversionId) &&
    typeof receipt.providerConversionId === "string" &&
    RECEIPT_IDENTIFIER_PATTERN.test(receipt.providerConversionId) &&
    typeof receipt.memberId === "string" &&
    MEMBER_ID_PATTERN.test(receipt.memberId) &&
    receipt.status === "approved" &&
    typeof receipt.amount === "number" &&
    Number.isFinite(receipt.amount) &&
    receipt.amount > 0 &&
    typeof receipt.currency === "string" &&
    RECEIPT_CURRENCY_PATTERN.test(receipt.currency)
  );
}

function verifiedRewardGrantReceipt(
  response: unknown,
  grant: ValueGrant,
  commandKey: string,
  expectedAdminId?: string,
): RewardGrantReceipt {
  if (!response || typeof response !== "object") {
    throw new InvalidRewardGrantResponseError();
  }
  const body = response as Record<string, unknown>;
  const receipt = {
    conversionId: typeof body._id === "string" ? body._id : "",
    providerConversionId:
      typeof body.provider_conversion_id === "string"
        ? body.provider_conversion_id
        : "",
    memberId:
      typeof body.user_id === "string" ? body.user_id.trim().toLowerCase() : "",
    status: body.conversion_status,
    amount: typeof body.payout === "number" ? body.payout : Number.NaN,
    currency:
      typeof body.currency === "string"
        ? body.currency.trim().toUpperCase()
        : "",
  };
  const expectedCurrency = grant.currency?.trim().toUpperCase();
  const expectedMemberId = grant.user.trim().toLowerCase();
  const actorMatches = expectedAdminId
    ? body.reward_idempotency_actor_id === expectedAdminId
    : true;
  if (
    !isValidRewardGrantReceipt(receipt) ||
    body.reward_idempotency_key !== commandKey ||
    body.quest_synthetic_reward !== true ||
    body.adv_sub1 !== grant.label.trim() ||
    receipt.memberId !== expectedMemberId ||
    receipt.amount !== grant.amount ||
    receipt.currency !== expectedCurrency ||
    !actorMatches
  ) {
    throw new InvalidRewardGrantResponseError();
  }
  return receipt;
}

/**
 * Rejected before any request. A grant is not the place to discover that the
 * server also validates: a NaN that reaches the API as `null` may be stored as
 * zero, and a negative amount is a clawback nobody authorised.
 */
export function assertGrantable(grant: ValueGrant): void {
  // Checked in the order the form is filled, top-down. Reporting the last empty
  // field first reads as "the thing I just typed is wrong".
  if (!grant.user.trim())
    throw new InvalidGrantError("A recipient is required.");
  if (
    grant.kind === "reward" &&
    !MEMBER_ID_PATTERN.test(grant.user.trim().toLowerCase())
  ) {
    throw new InvalidGrantError(
      "A reward recipient must be a 24-character hexadecimal member ID.",
    );
  }
  if (!Number.isFinite(grant.amount)) {
    throw new InvalidGrantError("Amount must be a number.");
  }
  if (grant.amount <= 0) {
    // Deliberately not "must be positive": zero is a no-op that still writes an
    // audit row, and negative is a clawback this screen does not authorise.
    throw new InvalidGrantError("Amount must be greater than zero.");
  }
  if (grant.kind === "reward" && !grant.currency?.trim()) {
    throw new InvalidGrantError("A currency is required for rewards.");
  }
  if (!grant.label.trim()) throw new InvalidGrantError("A label is required.");
}

export async function grantValue(
  client: AdminApiClient,
  grant: ValueGrant,
  idempotencyKey?: string,
  expectedAdminId?: string,
): Promise<RewardGrantReceipt | undefined> {
  assertGrantable(grant);

  if (grant.kind === "points") {
    // Note the namespace: /point/admin-create-point, NOT /admin/points.
    await client.request(
      "/point/admin-create-point",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          point_name: grant.label.trim(),
          point_amount: grant.amount,
          user: grant.user.trim(),
        }),
      },
      expectedAdminId,
    );
    return;
  }

  const commandKey = idempotencyKey?.trim();
  if (!commandKey || !isValidRewardGrantIdempotencyKey(commandKey)) {
    throw new InvalidGrantError(
      "A valid intent-scoped idempotency key is required for rewards.",
    );
  }
  const reviewedAdminId = expectedAdminId?.trim();
  if (!reviewedAdminId || reviewedAdminId.length > 128) {
    throw new InvalidGrantError(
      "The reviewed reward must be bound to the signed-in admin.",
    );
  }

  // Rewards live under /withdraw, not /reward — the route name predicts nothing.
  const response = await client.request<unknown>(
    "/withdraw/create-conversion-reward",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": commandKey,
        "X-Expected-Admin-Id": reviewedAdminId,
      },
      body: JSON.stringify({
        reward_type: grant.label.trim(),
        reward_amount: grant.amount,
        reward_currency: grant.currency?.trim(),
        user: grant.user.trim().toLowerCase(),
      }),
    },
    reviewedAdminId,
  );
  return verifiedRewardGrantReceipt(
    response,
    grant,
    commandKey,
    reviewedAdminId,
  );
}

/**
 * The confirmation line. Exported and tested because it is the safeguard: an
 * operator checks this string, not the form they just filled in.
 */
export function describeGrant(grant: ValueGrant): string {
  const amount =
    grant.kind === "points"
      ? `${grant.amount} points`
      : `${grant.amount} ${grant.currency?.trim() ?? ""}`.trim();
  const recipient =
    grant.kind === "reward"
      ? grant.user.trim().toLowerCase()
      : grant.user.trim();
  return `Credit ${amount} to ${recipient} as "${grant.label.trim()}"`;
}

export function describeRewardGrantReceipt(
  receipt: RewardGrantReceipt,
): string {
  return `Credited ${receipt.amount} ${receipt.currency} to member ${receipt.memberId}. Receipt ${receipt.conversionId}.`;
}
