/**
 * Partner Program contract — Phase 2 of #1060.
 *
 * Shape and canonicalization rules for a partner app (e.g. MiniPay) that can
 * emit user "actions" the platform reasons about. Two very different modes
 * live in the same registry and MUST NOT be conflated at the money seam:
 *
 * - `chain_receipt`   — the money path itself proves the action happened
 *                       (on-chain settlement, provider webhook signed and
 *                       reconciled). Rank-bearing points allowed.
 * - `partner_attested` — the partner tells us it happened; we cannot
 *                       independently verify. Display-only credit, never
 *                       rank-bearing.
 * - `first_party`     — first-party GoGoCash telemetry (customer app open,
 *                       tap-through). Never rank-bearing, always
 *                       display-only.
 *
 * ## Fail-closed canonicalization
 *
 * `canonicalizePartnerAction` and `canonicalizePartnerApp` refuse to coerce
 * unknown enum values into a "default that seems reasonable" — an unrecognised
 * `verification_mode` or `status` throws, so a mistyped admin form or a stale
 * migration cannot silently produce rank-bearing partner points. Rank-bearing
 * is also FORCED to false when the verification mode cannot support it, and
 * partner-attested actions asking for rank-bearing throw rather than being
 * quietly downgraded — silent downgrade would look correct in a review but
 * would drop a promise the admin thought they were making.
 *
 * ## Ledger namespaces
 *
 * `rankBearingLedgerPrefix(questId)` matches the existing `quest:${id}:task:`
 * convention used by the leaderboard writer (see
 * `apps/api/src/point/quest-task-v2-leaderboard.ts`) so partner-driven rank
 * points fold into the same quest namespace as first-party ones — one
 * money-path ledger with one idempotency space.
 *
 * `displayOnlyLedgerPrefix(partnerKey)` uses a `partnersoft:` prefix,
 * deliberately different from the money-path prefix, so a partner-attested
 * event cannot ever collide with a chain-attested one under the same
 * idempotency key. If Phase 8 flips a partner action from
 * `partner_attested` to `chain_receipt`, the prefix change itself invalidates
 * the old (display-only) idempotency keys — that's the point.
 *
 * ## Runtime duplication
 *
 * The API's SWC runtime cannot load this source-consumed package, so
 * apps/api/src/partner/partner-program.contract.ts keeps a byte-for-byte
 * copy of the logic below, fenced by
 * apps/api/src/partner/partner-program.contract-parity.spec.ts. Admin (and
 * later the customer app) imports THIS file directly and must not
 * reimplement it.
 */

export const PARTNER_STATUSES = [
  "draft",
  "sandbox",
  "live",
  "suspended",
] as const;

export type PartnerStatus = (typeof PARTNER_STATUSES)[number];

export const VERIFICATION_MODES = [
  "chain_receipt",
  "partner_attested",
  "first_party",
] as const;

export type VerificationMode = (typeof VERIFICATION_MODES)[number];

export const VALUE_KINDS = ["count", "amount_minor"] as const;

export type ValueKind = (typeof VALUE_KINDS)[number];

/** Terminal outcomes of a partner event as it lands in our ledger pipeline. */
export const PARTNER_EVENT_OUTCOMES = [
  "accepted",
  "duplicate",
  "quarantined",
  "rejected",
] as const;

export type PartnerEventOutcome = (typeof PARTNER_EVENT_OUTCOMES)[number];

/**
 * Point ledger `source_type` for every credit written by the partner
 * pipeline — rank-bearing or display-only. Downstream reconciliation joins on
 * this constant, so it must never drift between the two copies.
 */
export const PARTNER_ACTION_SOURCE_TYPE = "partner_action" as const;

export type PartnerActionSourceType = typeof PARTNER_ACTION_SOURCE_TYPE;

/** Reserved seed partner_key for the MiniPay integration. */
export const MINIPAY_PARTNER_KEY = "minipay" as const;

/**
 * Which stable identifier a partner event carries as the customer key.
 * Cross-partner joins downstream use this to find the GoGoCash user.
 */
export type PartnerIdentityPrimary =
  | "wallet_address"
  | "partner_user_id"
  | "phone_hash";

export interface PartnerIdentityModel {
  primary: PartnerIdentityPrimary;
}

export interface PartnerAction {
  /** Stable machine identifier within a partner_app. Lowercase, `[a-z0-9_-]`. */
  action_key: string;
  verification_mode: VerificationMode;
  /**
   * When true, credits from this action count toward the quest leaderboard
   * ranking. ONLY allowed when `verification_mode === "chain_receipt"`.
   * Partner-attested actions cannot flip this on without an explicit upgrade;
   * first-party actions FORCE it to false.
   */
  rank_bearing: boolean;
  value_kind: ValueKind;
  /**
   * How long we hold a credit before it becomes spendable. Chain-receipt
   * actions can hold zero; partner-attested defaults to 24h to leave room
   * for reconciliation.
   */
  settlement_hold_hours: number;
  /**
   * Max credits per user per day for this action, or null for uncapped.
   * `null` is only sensible for `count`+`chain_receipt`.
   */
  per_user_cap: number | null;
  enabled: boolean;
}

export interface PartnerAppConfig {
  partner_key: string;
  status: PartnerStatus;
  /** Distinct by `action_key`. `canonicalizePartnerApp` enforces uniqueness. */
  actions: PartnerAction[];
  /**
   * How the partner authenticates its callbacks. Free-form string so we can
   * onboard new auth mechanisms without a schema migration; validated in the
   * partner controller layer, not here.
   */
  auth_mode: string;
  identity: PartnerIdentityModel;
  /** Deeplink prefix key the customer app resolves to open the partner. */
  deeplink_key: string;
  /** Monotonic revision incremented on every save. */
  config_revision: number;
  /** Optional platform-wide daily cap in points across all this partner's actions. */
  daily_point_cap: number | null;
}

const ACTION_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const PARTNER_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireTrimmedString(
  value: unknown,
  fieldName: string,
  pattern?: RegExp,
): string {
  if (typeof value !== "string") {
    throw new Error(`${fieldName} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} required`);
  }
  if (pattern && !pattern.test(trimmed)) {
    throw new Error(
      `${fieldName} must match ${pattern.source} (got ${JSON.stringify(trimmed)})`,
    );
  }
  return trimmed;
}

function requireNonNegativeInteger(value: unknown, fieldName: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${fieldName} must be a non-negative integer`);
  }
  return parsed;
}

function optionalPositiveIntegerOrNull(
  value: unknown,
  fieldName: string,
): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${fieldName} must be null or a positive integer`);
  }
  return parsed;
}

/**
 * Runtime guard: rank-bearing is only legal on `chain_receipt`. Called both
 * from `canonicalizePartnerAction` (validation seam) and by later phases at
 * the money-path seam, so a rank-bearing credit path always agrees with the
 * static contract.
 */
export function assertRankBearingAllowed(action: {
  verification_mode: VerificationMode;
  rank_bearing: boolean;
}): void {
  if (!action.rank_bearing) return;
  if (action.verification_mode !== "chain_receipt") {
    throw new Error(
      `Rank-bearing partner actions require verification_mode='chain_receipt' (got '${action.verification_mode}')`,
    );
  }
}

/**
 * Validate one partner action from an untrusted admin payload or a stored
 * Mongo document. Throws on unknown enum values; FORCES `rank_bearing=false`
 * when the verification mode is `first_party`; rejects `rank_bearing=true`
 * on `partner_attested` rather than silently downgrading it.
 */
export function canonicalizePartnerAction(raw: unknown): PartnerAction {
  if (!isRecord(raw)) {
    throw new Error("PartnerAction must be an object");
  }

  const actionKey = requireTrimmedString(
    raw.action_key,
    "PartnerAction.action_key",
    ACTION_KEY_PATTERN,
  );

  const verificationMode = raw.verification_mode;
  if (
    verificationMode !== "chain_receipt" &&
    verificationMode !== "partner_attested" &&
    verificationMode !== "first_party"
  ) {
    throw new Error(
      `Unknown PartnerAction.verification_mode: ${JSON.stringify(verificationMode)}`,
    );
  }

  const valueKind = raw.value_kind;
  if (valueKind !== "count" && valueKind !== "amount_minor") {
    throw new Error(
      `Unknown PartnerAction.value_kind: ${JSON.stringify(valueKind)}`,
    );
  }

  const rawRankBearing = raw.rank_bearing === true;
  // first_party is client-side telemetry — it can never carry rank weight.
  // We force here rather than throw so a client that dumps every action
  // through the same code path does not have to know the rule; the schema
  // is the enforcement.
  let rankBearing = rawRankBearing;
  if (verificationMode === "first_party") {
    rankBearing = false;
  } else if (rawRankBearing && verificationMode === "partner_attested") {
    // partner_attested defaults display-only. Turning it rank-bearing without
    // an explicit chain-receipt upgrade would let a partner mint leaderboard
    // points without the settlement side of the ledger.
    throw new Error(
      "PartnerAction.rank_bearing=true requires verification_mode='chain_receipt'; partner_attested actions are display-only",
    );
  }

  const settlementHoldHours = requireNonNegativeInteger(
    raw.settlement_hold_hours,
    "PartnerAction.settlement_hold_hours",
  );

  const perUserCap = optionalPositiveIntegerOrNull(
    raw.per_user_cap,
    "PartnerAction.per_user_cap",
  );

  const enabled = raw.enabled !== false;

  const action: PartnerAction = {
    action_key: actionKey,
    verification_mode: verificationMode,
    rank_bearing: rankBearing,
    value_kind: valueKind,
    settlement_hold_hours: settlementHoldHours,
    per_user_cap: perUserCap,
    enabled,
  };
  assertRankBearingAllowed(action);
  return action;
}

/**
 * Validate a whole partner app config. Throws on unknown status/keys and on
 * duplicate action_keys. Never coerces silently.
 */
export function canonicalizePartnerApp(raw: unknown): PartnerAppConfig {
  if (!isRecord(raw)) {
    throw new Error("PartnerAppConfig must be an object");
  }

  const partnerKey = requireTrimmedString(
    raw.partner_key,
    "PartnerAppConfig.partner_key",
    PARTNER_KEY_PATTERN,
  );

  const status = raw.status;
  if (
    status !== "draft" &&
    status !== "sandbox" &&
    status !== "live" &&
    status !== "suspended"
  ) {
    throw new Error(
      `Unknown PartnerAppConfig.status: ${JSON.stringify(status)}`,
    );
  }

  const authMode = requireTrimmedString(
    raw.auth_mode,
    "PartnerAppConfig.auth_mode",
  );

  const deeplinkKey = requireTrimmedString(
    raw.deeplink_key,
    "PartnerAppConfig.deeplink_key",
  );

  if (!isRecord(raw.identity)) {
    throw new Error("PartnerAppConfig.identity must be an object");
  }
  const primary = raw.identity.primary;
  if (
    primary !== "wallet_address" &&
    primary !== "partner_user_id" &&
    primary !== "phone_hash"
  ) {
    throw new Error(
      `Unknown PartnerAppConfig.identity.primary: ${JSON.stringify(primary)}`,
    );
  }

  const rawActions = Array.isArray(raw.actions) ? raw.actions : [];
  const actions = rawActions.map(canonicalizePartnerAction);
  const seenActionKeys = new Set<string>();
  for (const action of actions) {
    if (seenActionKeys.has(action.action_key)) {
      throw new Error(
        `Duplicate PartnerAction.action_key: ${action.action_key}`,
      );
    }
    seenActionKeys.add(action.action_key);
  }

  const configRevision = requireNonNegativeInteger(
    raw.config_revision ?? 0,
    "PartnerAppConfig.config_revision",
  );

  const dailyPointCap =
    raw.daily_point_cap === undefined
      ? null
      : raw.daily_point_cap === null
        ? null
        : (() => {
            const parsed = Number(raw.daily_point_cap);
            if (!Number.isSafeInteger(parsed) || parsed < 0) {
              throw new Error(
                "PartnerAppConfig.daily_point_cap must be null or a non-negative integer",
              );
            }
            return parsed;
          })();

  return {
    partner_key: partnerKey,
    status,
    actions,
    auth_mode: authMode,
    identity: { primary },
    deeplink_key: deeplinkKey,
    config_revision: configRevision,
    daily_point_cap: dailyPointCap,
  };
}

/**
 * Ledger key prefix for rank-bearing partner credits — folds into the
 * existing quest-task namespace so the leaderboard writer treats them
 * identically to first-party quest task points.
 */
export function rankBearingLedgerPrefix(questId: string): string {
  const cleaned = typeof questId === "string" ? questId.trim() : "";
  if (!cleaned) {
    throw new Error("rankBearingLedgerPrefix requires a non-empty questId");
  }
  return `quest:${cleaned}:task:`;
}

/**
 * Ledger key prefix for display-only partner credits. Distinct from the
 * rank-bearing prefix on purpose — an idempotency key minted under
 * `partnersoft:` MUST NOT accidentally match a real quest credit if a
 * partner action is later promoted to `chain_receipt`.
 */
export function displayOnlyLedgerPrefix(partnerKey: string): string {
  const cleaned = typeof partnerKey === "string" ? partnerKey.trim() : "";
  if (!cleaned) {
    throw new Error("displayOnlyLedgerPrefix requires a non-empty partnerKey");
  }
  return `partnersoft:${cleaned}:`;
}

/**
 * Draft action seed for the MiniPay integration.
 *
 * Three verification modes coexist here on purpose, because the epic maps
 * different real-world events to different levels of trust:
 *
 * - `signup` / `login` — first-party GoGoCash telemetry. The customer app
 *   knows when the account was created or authenticated; there is no partner
 *   attestation and no chain settlement. Rank-bearing is FORCED to false by
 *   the contract, and per_user_cap=1 makes them lifetime-once (they never
 *   accrue day-over-day).
 * - `ecosystem_interaction` — MiniPay telling us the user did something
 *   inside its own UI that we cannot independently verify. Display-only
 *   credit; never rank-bearing.
 * - `transfer`, `withdraw`, `deposit`, `pay`, `stake` — real on-chain
 *   money-moving actions. The postback carries a chain receipt we
 *   independently verify (Phase 6+), so these are the ONLY rank-bearing
 *   entries in the seed. `amount_minor` is the value_kind because we credit
 *   proportional to the settled amount in minor units, not per event.
 *
 * If a later phase adds new actions here, the same rule applies — rank
 * weight only ever attaches to a `chain_receipt` action, and the contract's
 * `canonicalizePartnerAction` refuses to load anything else.
 */
export const MINIPAY_DRAFT_ACTIONS: readonly PartnerAction[] = Object.freeze([
  Object.freeze({
    action_key: "signup",
    verification_mode: "first_party",
    rank_bearing: false,
    value_kind: "count",
    settlement_hold_hours: 0,
    per_user_cap: 1,
    enabled: true,
  }),
  Object.freeze({
    action_key: "login",
    verification_mode: "first_party",
    rank_bearing: false,
    value_kind: "count",
    settlement_hold_hours: 0,
    per_user_cap: 1,
    enabled: true,
  }),
  Object.freeze({
    action_key: "ecosystem_interaction",
    verification_mode: "partner_attested",
    rank_bearing: false,
    value_kind: "count",
    settlement_hold_hours: 24,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: "transfer",
    verification_mode: "chain_receipt",
    rank_bearing: true,
    value_kind: "amount_minor",
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: "withdraw",
    verification_mode: "chain_receipt",
    rank_bearing: true,
    value_kind: "amount_minor",
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: "deposit",
    verification_mode: "chain_receipt",
    rank_bearing: true,
    value_kind: "amount_minor",
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: "pay",
    verification_mode: "chain_receipt",
    rank_bearing: true,
    value_kind: "amount_minor",
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: "stake",
    verification_mode: "chain_receipt",
    rank_bearing: true,
    value_kind: "amount_minor",
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
]) as readonly PartnerAction[];
