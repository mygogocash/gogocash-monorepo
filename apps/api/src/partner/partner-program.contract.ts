/**
 * API RUNTIME MIRROR of packages/contracts/src/partner-program.ts.
 *
 * The canonical definition — including the full rationale for the
 * fail-closed enum handling and the two-ledger namespace split — lives in
 * the contracts package. The API's SWC build cannot load that
 * source-consumed package at runtime (same constraint that forced the
 * duplicate in apps/api/src/app-open-popup/app-open-popup.contract.ts), so
 * the logic lives twice.
 *
 * Drift is fenced by partner-program.contract-parity.spec.ts, which imports
 * both copies and compares behaviour. Change one, change the other.
 */

export const PARTNER_STATUSES = [
  'draft',
  'sandbox',
  'live',
  'suspended',
] as const;

export type PartnerStatus = (typeof PARTNER_STATUSES)[number];

export const VERIFICATION_MODES = [
  'chain_receipt',
  'partner_attested',
  'first_party',
] as const;

export type VerificationMode = (typeof VERIFICATION_MODES)[number];

export const VALUE_KINDS = ['count', 'amount_minor'] as const;

export type ValueKind = (typeof VALUE_KINDS)[number];

export const PARTNER_EVENT_OUTCOMES = [
  'accepted',
  'duplicate',
  'quarantined',
  'rejected',
] as const;

export type PartnerEventOutcome = (typeof PARTNER_EVENT_OUTCOMES)[number];

export const PARTNER_ACTION_SOURCE_TYPE = 'partner_action' as const;

export type PartnerActionSourceType = typeof PARTNER_ACTION_SOURCE_TYPE;

export const MINIPAY_PARTNER_KEY = 'minipay' as const;

export type PartnerIdentityPrimary =
  | 'wallet_address'
  | 'partner_user_id'
  | 'phone_hash';

export interface PartnerIdentityModel {
  primary: PartnerIdentityPrimary;
}

export interface PartnerAction {
  action_key: string;
  verification_mode: VerificationMode;
  rank_bearing: boolean;
  value_kind: ValueKind;
  settlement_hold_hours: number;
  per_user_cap: number | null;
  enabled: boolean;
}

export interface PartnerAppConfig {
  partner_key: string;
  status: PartnerStatus;
  actions: PartnerAction[];
  auth_mode: string;
  identity: PartnerIdentityModel;
  deeplink_key: string;
  config_revision: number;
  daily_point_cap: number | null;
}

const ACTION_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const PARTNER_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireTrimmedString(
  value: unknown,
  fieldName: string,
  pattern?: RegExp,
): string {
  if (typeof value !== 'string') {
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

export function assertRankBearingAllowed(action: {
  verification_mode: VerificationMode;
  rank_bearing: boolean;
}): void {
  if (!action.rank_bearing) return;
  if (action.verification_mode !== 'chain_receipt') {
    throw new Error(
      `Rank-bearing partner actions require verification_mode='chain_receipt' (got '${action.verification_mode}')`,
    );
  }
}

export function canonicalizePartnerAction(raw: unknown): PartnerAction {
  if (!isRecord(raw)) {
    throw new Error('PartnerAction must be an object');
  }

  const actionKey = requireTrimmedString(
    raw.action_key,
    'PartnerAction.action_key',
    ACTION_KEY_PATTERN,
  );

  const verificationMode = raw.verification_mode;
  if (
    verificationMode !== 'chain_receipt' &&
    verificationMode !== 'partner_attested' &&
    verificationMode !== 'first_party'
  ) {
    throw new Error(
      `Unknown PartnerAction.verification_mode: ${JSON.stringify(verificationMode)}`,
    );
  }

  const valueKind = raw.value_kind;
  if (valueKind !== 'count' && valueKind !== 'amount_minor') {
    throw new Error(
      `Unknown PartnerAction.value_kind: ${JSON.stringify(valueKind)}`,
    );
  }

  const rawRankBearing = raw.rank_bearing === true;
  let rankBearing = rawRankBearing;
  if (verificationMode === 'first_party') {
    rankBearing = false;
  } else if (rawRankBearing && verificationMode === 'partner_attested') {
    throw new Error(
      "PartnerAction.rank_bearing=true requires verification_mode='chain_receipt'; partner_attested actions are display-only",
    );
  }

  const settlementHoldHours = requireNonNegativeInteger(
    raw.settlement_hold_hours,
    'PartnerAction.settlement_hold_hours',
  );

  const perUserCap = optionalPositiveIntegerOrNull(
    raw.per_user_cap,
    'PartnerAction.per_user_cap',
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

export function canonicalizePartnerApp(raw: unknown): PartnerAppConfig {
  if (!isRecord(raw)) {
    throw new Error('PartnerAppConfig must be an object');
  }

  const partnerKey = requireTrimmedString(
    raw.partner_key,
    'PartnerAppConfig.partner_key',
    PARTNER_KEY_PATTERN,
  );

  const status = raw.status;
  if (
    status !== 'draft' &&
    status !== 'sandbox' &&
    status !== 'live' &&
    status !== 'suspended'
  ) {
    throw new Error(
      `Unknown PartnerAppConfig.status: ${JSON.stringify(status)}`,
    );
  }

  const authMode = requireTrimmedString(
    raw.auth_mode,
    'PartnerAppConfig.auth_mode',
  );

  const deeplinkKey = requireTrimmedString(
    raw.deeplink_key,
    'PartnerAppConfig.deeplink_key',
  );

  if (!isRecord(raw.identity)) {
    throw new Error('PartnerAppConfig.identity must be an object');
  }
  const primary = raw.identity.primary;
  if (
    primary !== 'wallet_address' &&
    primary !== 'partner_user_id' &&
    primary !== 'phone_hash'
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
    'PartnerAppConfig.config_revision',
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
                'PartnerAppConfig.daily_point_cap must be null or a non-negative integer',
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

export function rankBearingLedgerPrefix(questId: string): string {
  const cleaned = typeof questId === 'string' ? questId.trim() : '';
  if (!cleaned) {
    throw new Error('rankBearingLedgerPrefix requires a non-empty questId');
  }
  return `quest:${cleaned}:task:`;
}

export function displayOnlyLedgerPrefix(partnerKey: string): string {
  const cleaned = typeof partnerKey === 'string' ? partnerKey.trim() : '';
  if (!cleaned) {
    throw new Error('displayOnlyLedgerPrefix requires a non-empty partnerKey');
  }
  return `partnersoft:${cleaned}:`;
}

/**
 * See packages/contracts/src/partner-program.ts for the full rationale on
 * why three verification modes coexist here — this file is a runtime mirror
 * and the parity spec pins the two seeds together.
 */
export const MINIPAY_DRAFT_ACTIONS: readonly PartnerAction[] = Object.freeze([
  Object.freeze({
    action_key: 'signup',
    verification_mode: 'first_party',
    rank_bearing: false,
    value_kind: 'count',
    settlement_hold_hours: 0,
    per_user_cap: 1,
    enabled: true,
  }),
  Object.freeze({
    action_key: 'login',
    verification_mode: 'first_party',
    rank_bearing: false,
    value_kind: 'count',
    settlement_hold_hours: 0,
    per_user_cap: 1,
    enabled: true,
  }),
  Object.freeze({
    action_key: 'ecosystem_interaction',
    verification_mode: 'partner_attested',
    rank_bearing: false,
    value_kind: 'count',
    settlement_hold_hours: 24,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: 'transfer',
    verification_mode: 'chain_receipt',
    rank_bearing: true,
    value_kind: 'amount_minor',
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: 'withdraw',
    verification_mode: 'chain_receipt',
    rank_bearing: true,
    value_kind: 'amount_minor',
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: 'deposit',
    verification_mode: 'chain_receipt',
    rank_bearing: true,
    value_kind: 'amount_minor',
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: 'pay',
    verification_mode: 'chain_receipt',
    rank_bearing: true,
    value_kind: 'amount_minor',
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
  Object.freeze({
    action_key: 'stake',
    verification_mode: 'chain_receipt',
    rank_bearing: true,
    value_kind: 'amount_minor',
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
  }),
]) as readonly PartnerAction[];
