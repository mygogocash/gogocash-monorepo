import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

import {
  normalizeClaimEmail,
  normalizeThaiPhone,
  storedPhoneVariants,
} from 'src/user/mycashback-claim';

/**
 * Input rules, recipient resolution and ledger identity for an admin points
 * grant (POST /point/admin-create-point).
 *
 * Pure, and deliberately outside PointService: the service is ~3000 lines and
 * pulls in the whole quest graph, so putting these rules there would make them
 * expensive to test and easy to lose. Everything that decides WHO gets
 * credited and WHETHER a retry credits twice lives here.
 */

/**
 * Grants are namespaced away from every action the platform reads by name.
 *
 * `point_name` is free operator text and lands in the ledger's `action` field.
 * `getPoint` sums all `type: 'add'` rows regardless of action, so the grant
 * still credits the balance — but referral accounting matches
 * `action: 'referral'`, and the quest projection matches
 * `reward_quest_social:*`. Without this prefix an operator could type
 * "referral" and forge a row those consumers treat as their own payout.
 */
export const ADMIN_POINT_GRANT_ACTION_PREFIX = 'admin_grant:';

/** Ceiling on one grant, mirroring MAX_ADMIN_MONEY_AMOUNT's role for cashback. */
export const MAX_ADMIN_POINT_GRANT = 10_000_000;

export const MAX_ADMIN_POINT_NAME_LENGTH = 120;
export const MAX_ADMIN_POINT_RECIPIENT_LENGTH = 320;
export const MAX_ADMIN_POINT_REQUEST_KEY_LENGTH = 128;

/**
 * `Point.conversion_id` is read by several legacy consumers but a grant has no
 * conversion. Zero is the sentinel the existing social-reward writer already
 * uses for the same reason.
 */
export const ADMIN_POINT_GRANT_CONVERSION_ID = 0;

/**
 * Enough rows to PROVE a contact is ambiguous without scanning every duplicate.
 * The caller refuses on more than one exact match, so two would do; a small
 * margin keeps the refusal message honest if a third exists.
 */
export const ADMIN_POINT_RECIPIENT_MATCH_LIMIT = 5;

/** Same charset as the wallet adjust command key, so operators learn one rule. */
const REQUEST_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;

/**
 * A Mongo ObjectId hex string. Deliberately not `Types.ObjectId.isValid()`,
 * which also accepts any 12-character string and would turn a typo into a
 * lookup by a fabricated id.
 */
const MEMBER_ID_PATTERN = /^[a-f0-9]{24}$/i;

/**
 * C0 controls, DEL and the C1 range - none belong in an operator label.
 *
 * A code-point scan rather than a character class: a regex over control
 * characters trips `no-control-regex`, and suppressing that rule to keep a
 * one-line regex is a worse trade than five explicit lines.
 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export type AdminPointGrantCommand = Readonly<{
  /** The label exactly as the operator typed it, echoed back in the response. */
  pointName: string;
  /** The namespaced ledger action actually persisted. */
  action: string;
  points: number;
  /** Unresolved recipient: a member id, an email, or a Thai mobile. */
  recipient: string;
}>;

function requireLabel(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new BadRequestException('point_name is required.');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ADMIN_POINT_NAME_LENGTH) {
    throw new BadRequestException(
      `point_name must be between 1 and ${MAX_ADMIN_POINT_NAME_LENGTH} characters.`,
    );
  }
  if (hasControlCharacter(trimmed)) {
    throw new BadRequestException(
      'point_name must not contain control characters.',
    );
  }
  return trimmed;
}

/**
 * Points are whole units — there is no minor unit below a point.
 *
 * The balance is `sum(add) - sum(remove)` in a Mongo aggregation with no
 * rounding stage, so a fractional grant would accumulate binary-float error
 * across a member's history. Refuse it at the boundary instead.
 */
function requireWholePoints(raw: unknown): number {
  const value =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim()
        ? Number(raw.trim())
        : Number.NaN;
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_ADMIN_POINT_GRANT
  ) {
    throw new BadRequestException(
      `point_amount must be a whole number of points between 1 and ${MAX_ADMIN_POINT_GRANT}.`,
    );
  }
  return value;
}

function requireRecipient(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new BadRequestException('user is required.');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ADMIN_POINT_RECIPIENT_LENGTH) {
    throw new BadRequestException(
      'user must be a member id, email address, or mobile number.',
    );
  }
  return trimmed;
}

export function normalizeAdminPointGrant(input: {
  point_name?: unknown;
  point_amount?: unknown;
  user?: unknown;
}): AdminPointGrantCommand {
  const pointName = requireLabel(input?.point_name);
  return {
    pointName,
    action: `${ADMIN_POINT_GRANT_ACTION_PREFIX}${pointName}`,
    points: requireWholePoints(input?.point_amount),
    recipient: requireRecipient(input?.user),
  };
}

export type AdminPointRecipientLookup =
  | { kind: 'id'; id: string }
  | { kind: 'email'; normalized: string; storedCandidates: string[] }
  | { kind: 'mobile'; normalized: string; storedCandidates: string[] };

/**
 * Decide how to find the recipient, exactly, or refuse.
 *
 * The form collects "email or mobile", so accepting only a member id would
 * break the screen this contract repairs. But `user.schema.ts` records why
 * looseness is dangerous here: a recycled Thai mobile matched by a tolerant
 * query silently re-targets whose balance moves. So every branch produces
 * EXACT stored values for an indexed `$in`, never a regex, and the caller
 * re-compares each returned row before crediting.
 */
export function adminPointRecipientLookup(
  recipient: string,
): AdminPointRecipientLookup {
  const trimmed = recipient.trim();
  if (MEMBER_ID_PATTERN.test(trimmed)) {
    return { kind: 'id', id: trimmed.toLowerCase() };
  }

  const email = normalizeClaimEmail(trimmed);
  if (email) {
    // users.email stores mixed case and a case-insensitive regex cannot use the
    // index, so ask for both spellings and compare in memory.
    return {
      kind: 'email',
      normalized: email,
      storedCandidates: [...new Set([trimmed, email])],
    };
  }

  const phone = normalizeThaiPhone(trimmed);
  if (phone) {
    return {
      kind: 'mobile',
      normalized: phone,
      storedCandidates: storedPhoneVariants(phone),
    };
  }

  throw new BadRequestException(
    'user must be a member id, a valid email address, or a full Thai mobile number.',
  );
}

/**
 * The durable identity of one grant, backed by the partial-unique index on
 * `points.idempotency_key`.
 *
 * Two modes, because neither caller sends an Idempotency-Key header:
 *
 *   effect  (default) — derived from recipient + label + amount. A repeat of
 *                       the same grant collides, and the service reports a
 *                       CONFLICT rather than a silent replay reporting success.
 *                       This mirrors add-conversion refusing a duplicate
 *                       order_id: on a money path the honest answer to
 *                       "did this already happen?" is yes, not a fresh receipt.
 *   request           — derived from a caller-supplied key. An exact retry
 *                       replays the first row, and two deliberate identical
 *                       grants under different keys both land. The escape
 *                       hatch is explicit rather than implied.
 *
 * Bounded well under the 512-character limit `addPointsToUser` enforces,
 * because the variable-length parts are hashed rather than concatenated.
 */
export function adminPointLedgerKey(input: {
  userId: string;
  action: string;
  points: number;
  requestKey?: string;
}): string {
  if (input.requestKey) {
    return `admin-point:key:v1:${createHash('sha256')
      .update(JSON.stringify({ version: 1, request_key: input.requestKey }))
      .digest('hex')}`;
  }
  return `admin-point:effect:v1:${createHash('sha256')
    .update(
      JSON.stringify({
        version: 1,
        user_id: input.userId,
        action: input.action,
        points: input.points,
      }),
    )
    .digest('hex')}`;
}

/**
 * An absent or blank header means "no request key" — the stricter,
 * effect-keyed mode. Present but malformed is an error rather than a silent
 * downgrade, so a client that intends idempotency learns its key was unusable.
 */
export function requireAdminPointRequestKey(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(
      'The Idempotency-Key header you provided is not valid.',
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.length > MAX_ADMIN_POINT_REQUEST_KEY_LENGTH ||
    !REQUEST_KEY_PATTERN.test(trimmed)
  ) {
    throw new BadRequestException(
      'The Idempotency-Key header you provided is not valid.',
    );
  }
  return trimmed;
}

/** Unique-index race on the ledger key: another writer already inserted. */
export function isPointLedgerDuplicateKeyError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === 11000
  );
}
