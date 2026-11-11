import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import mongoose, { ClientSession, Connection, Model, Types } from 'mongoose';
import {
  adminV2MemberName,
  type AdminV2MemberName,
  type AdminV2StrandedAccountsResponse,
} from '@gogocash/contracts';

import {
  ORDER_NUMBER_KEY_FIELDS,
  orderNumberKeysOf,
} from 'src/admin/rewards/compensation-order';
import {
  canonicalConversionStatus,
  isReleasableOriginalConversionStatus,
  isReleasableQuarantineReason,
  movesFinalConversionStatusBackwards,
  RELEASABLE_QUARANTINE_REASONS,
} from 'src/common/conversion-status';
import {
  ConversionIngestService,
  type ClaimAttachChange,
} from 'src/involve/conversion-ingest.service';
import {
  currentKeepNote,
  holdKeepOf,
  isHoldKept,
  keepNoteVersion,
  legacyHoldKeepOf,
} from 'src/involve/hold-keep-record';
import {
  hasHoldReleaseField,
  holdReleaseOf,
} from 'src/involve/hold-release-receipt';
import { normalizeConversionStatus } from 'src/involve/involve-postback.mapper';
import {
  applyPostbackIntegrityQuarantine,
  OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON,
  UNATTRIBUTED_LINK_REASON,
} from 'src/involve/postback-attribution';
import {
  buildCohortAggregationPipeline,
  compileAuditSummary,
  type CohortAuditStats,
} from 'src/involve/involve-pending-audit.util';
import {
  collectionQuarantineEvidenceLookups,
  countQuarantineClicks,
  maskQuarantineRef,
  QUARANTINE_EVIDENCE_BUCKETS,
  readQuarantineEvidence,
  type QuarantineEvidence,
  type QuarantineEvidenceBucket,
  type QuarantineEvidenceCollection,
  type QuarantineEvidenceLookups,
  type QuarantineLink,
} from 'src/involve/quarantine-evidence';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { adjudicateMyCashbackLink } from 'src/user/mycashback-adjudication';
import {
  observeMyCashbackAccount,
  type MyCashbackObservationModels,
} from 'src/user/mycashback-adjudication-observations';
import { maskTail } from 'src/user/mycashback-backfill-claims';
import {
  assertMyCashbackLinkSubject,
  writeAdjudicatedLink,
} from 'src/user/mycashback-link-subject';
import { User } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import {
  INVOLVE_NEVER_STORED_FLOOR_COHORT,
  INVOLVE_RECONCILIATION_BOUNDS,
} from 'src/withdraw/cronjob/involve-reconciliation-cohorts';
import {
  involveCohortRange,
  JobService,
  type InvolveCohortPreviewRow,
} from 'src/withdraw/cronjob/job.service';
import { isInvolveReconciliationEnabled } from 'src/withdraw/involve-reconciliation-enabled';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import { AdminService } from '../admin.service';
import { assertInvolveReconciliationEnabled } from '../involve-reconciliation-gate';
import { isHqCountrySet, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { roleHasAccess } from '../user-admin/schemas/user-admin.schema';
import {
  decimalText,
  sumDecimals,
  sumDecimalsByCurrency,
} from './exact-decimal';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  type AdminMoneyOperationKind,
  type AdminMoneyOperationStatus,
  type AdminMoneyPreviewKind,
} from './schemas/admin-money-operation.schema';
import { isMyCashbackAdjudicationEnabled } from './mycashback-adjudication-enabled';
import {
  heldMemberId,
  heldShopTarget,
  logErrorText,
  NO_SHOP,
  readHeldShop,
  type HeldShop,
} from './held-click-proof-shop';
import {
  HELD_CONVERSION_RULES,
  heldConversionRuleFor,
} from './held-conversion-rules';
import { isAdminPartnerRefreshApplyEnabled } from './partner-refresh-enabled';
import {
  claimFenceRefusal,
  claimMatchState,
  claimRefsByOrderNumber,
  matchClaims,
  unclaimedAttachBlock,
  type ClaimFenceRefusal,
  type ClaimMatch,
  type ClaimRef,
} from './unclaimed-claims';
import {
  INVOLVE_CONVERSION_ID,
  INVOLVE_REREAD_MAX_IDS,
  type PartnerRefreshPartner,
} from './dto/money-operation.dto';

export const MONEY_OPERATIONS_HQ_ONLY =
  'Money and attribution decisions are HQ-only.';
const PREVIEW_TTL_MS = 15 * 60 * 1000;
/** A `running` lock older than this is treated as a crashed run. */
const OPERATION_LOCK_STALE_MS = 30 * 60 * 1000;
/**
 * A month re-read may run for the older-month budget (30 minutes) plus its
 * page reads, so its lock is not taken over before that could finish.
 */
const REFRESH_LOCK_STALE_MS = 90 * 60 * 1000;

/**
 * How long a `running` run of `operation` holds its lock before it counts as
 * crashed: a month re-read and partner refresh (every mode) 90 minutes, the
 * rest 30. #5862 R-L4: routes share a partner re-read's lock, so the run
 * that holds it decides, never the route that asks to take it over.
 */
function lockStaleMsOf(operation: AdminMoneyOperationKind): number {
  return operation === 'involve.refresh' || operation === 'partner.refresh'
    ? REFRESH_LOCK_STALE_MS
    : OPERATION_LOCK_STALE_MS;
}

/**
 * #5862 R-L4: the "one run per target" lock of a partner re-read. The month
 * Apply, the IDs box and partner refresh re-read the same targets, so all
 * three build their key here: one per partner and month, and one per
 * sorted, de-duplicated ID set, whichever route asks and in whatever order
 * the IDs were typed. A partner refresh of a month filtered to one offer
 * still re-reads the whole month, so the offer is not part of the key.
 */
export function partnerRereadLockKey(
  partner: string,
  target: { cohort: string } | { conversion_ids: readonly string[] },
): string {
  if ('cohort' in target) return `reread:${partner}:month:${target.cohort}`;
  const ids = [...new Set(target.conversion_ids)].sort();
  return `reread:${partner}:ids:${ids.join(',')}`;
}
/**
 * Pages of 100 partner rows the "Refresh from partner" preview reads (5,000
 * rows). The preview runs inside one admin request; the apply keeps the
 * re-read's own per-run limits.
 */
const REFRESH_PREVIEW_MAX_PAGES = 50;
const HELD_LIST_LIMIT = 500;
const STRANDED_LIST_LIMIT = 200;
const QUARANTINED = 'quarantined';
/** The Unclaimed list: one page, 50 rows unless the caller asks for fewer. */
const UNCLAIMED_DEFAULT_LIMIT = 50;
/**
 * Most open missing-order claims the fence reads. More than this is not read
 * at all: the claims are unreadable, and the attach fails closed (#3108).
 */
const CLAIM_SCAN_LIMIT = 5_000;
const CLAIM_READ_MAX_TIME_MS = 5_000;
const CLAIM_FIELDS =
  '_id user_id order_id orderId status offer_snapshot createdAt';
const UNCLAIMED_FIELDS = [
  ...new Set([
    'conversion_id',
    'source',
    'offer_id',
    'offer_name',
    'market',
    'payout',
    'sale_amount',
    'currency',
    'datetime_conversion',
    'ingest_fx_pending',
    'createdAt',
    'raw.original_conversion_status',
    ...ORDER_NUMBER_KEY_FIELDS,
  ]),
].join(' ');

/**
 * Why a held row cannot be released, in the order the reviewed-release path
 * (#1874, `ConversionIngestService.releaseQuarantinedAttribution`) checks
 * them, plus the persisted refusal the conversion table also honours. The
 * screen shows the same answer the release path would give.
 */
type HeldReleaseRefusal =
  | 'already_released'
  | 'not_quarantined'
  | 'fx_pending'
  | 'wrong_flag_reason'
  | 'original_status_missing'
  | 'original_status_not_releasable'
  | 'integrity_hold'
  | 'refused_earlier';

/**
 * #5185 (founder decision, 7 Nov 2026): the preview could not read the click
 * proof of a row that names a member (its shop read failed), so Release stays
 * off until a preview reads it. Checked after the row's own refusals: a row
 * the release path would refuse anyway keeps that answer.
 */
const CLICK_PROOF_UNREAD = 'click_proof_unread';

/**
 * #5185 (founder decision, 7 Nov 2026): the decide releases only what its
 * preview offered. The Release refusal the stored preview showed, or null
 * when it offered Release (or stored no Release part to read).
 */
function previewedReleaseRefusal(preview: {
  summary?: unknown;
}): string | null {
  const summary =
    preview.summary && typeof preview.summary === 'object'
      ? (preview.summary as Record<string, unknown>)
      : {};
  const release =
    summary.release && typeof summary.release === 'object'
      ? (summary.release as Record<string, unknown>)
      : {};
  if (release.possible !== false) return null;
  return typeof release.refusal === 'string' ? release.refusal : null;
}

/**
 * Why Keep cannot record a decision on a held row (#5218): the row is no
 * longer an open reviewable hold. On a kept row a Keep changes only the note
 * (founder option B, #5218 round 3); the decide refuses the same note again
 * as `already_kept`, a row kept since an admin's preview as
 * `kept_since_preview`, and a note changed since the preview as
 * `note_changed`.
 */
type HeldKeepRefusal = 'not_an_open_hold';

/** What a first Keep does, in the preview's words. */
const HELD_KEEP_EFFECT =
  'Stays held and unpaid. A later reviewed release is still possible.';

/** What a second Keep does on a kept row (#5218 round 3, option B). */
const HELD_KEEP_NOTE_EFFECT =
  'Changes the note only. The hold, its status and the money stay as they are.';

/** The Keep part of a stored preview's summary, as the admin saw it. */
function previewedKeepOf(preview: { summary?: unknown }): {
  noteOnly: boolean;
  note: string | null;
} {
  const summary =
    preview.summary && typeof preview.summary === 'object'
      ? (preview.summary as Record<string, unknown>)
      : {};
  const keep =
    summary.keep && typeof summary.keep === 'object'
      ? (summary.keep as Record<string, unknown>)
      : {};
  return {
    noteOnly: keep.note_only === true,
    note: typeof keep.current_note === 'string' ? keep.current_note : null,
  };
}

/** #5185: board 1B counts the clicks "in the 30 days before the order". */
const CLICK_PROOF_WINDOW_DAYS = 30;
const CLICK_PROOF_WINDOW_MS = CLICK_PROOF_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/**
 * #5185: the Review panel's facts for one held row, sent only when the caller
 * asks for them (`include_review`).
 */
type HeldReview = {
  /** The member the row names, 24 hex in lower case; null when none. */
  memberId: string | null;
  memberName: AdminV2MemberName;
  /**
   * Null when the row names no member (`memberId` null too), or when its shop
   * was not read (`memberId` set): its read failed, or an earlier shop read
   * in the same call did (`HeldReviewLoad.shopFailure`).
   */
  clickProof: {
    window_days: number;
    /** Null when the order date cannot be read, so no window can be placed. */
    this_shop_clicks: number | null;
    other_clicks: number | null;
    first_link_at: Date | null;
  } | null;
};

/**
 * #5185: what one list or preview call with `include_review` shares across
 * its rows' Review facts: the usernames from its one read (empty when that
 * read failed, #5696 review L1), each member and shop's links read once, and
 * the first failed shop read. After that failure no new shop is read in the
 * call, and one line is logged for the call, not one per row (#5696 review
 * L4).
 */
type HeldReviewLoad = {
  usernames: Map<string, unknown>;
  shops: Map<string, Promise<HeldShop>>;
  shopFailure: { conversionId: string; error: unknown; rows: number } | null;
};

type ConfirmFields = {
  reason: string;
  confirm: true;
  preview_token: string;
  idempotency_key: string;
};

type ApplyOutcome = {
  status: Extract<AdminMoneyOperationStatus, 'completed' | 'refused'>;
  result: Record<string, unknown>;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};

/**
 * #5211: how one ID of an Involve re-read batch ended (review L3).
 * `changed` and `unchanged` compare our stored status before and after the
 * read. `not_stored`: Involve sent the row, but our checks stored none (no
 * row before or after). `not_found`: Involve did not send exactly one row for
 * the ID (the per-ID re-read's `INVOLVE_CONVERSION_SYNC_CARDINALITY_MISMATCH`,
 * which an unknown ID gets). `read_failed`: any other failure, reading Involve
 * or storing its row. `before` and `after` are our stored status, or null when
 * we hold no row: nothing else about the conversion or its member is kept.
 */
type InvolveIdReread = {
  conversion_id: string;
  ok: boolean;
  outcome: 'changed' | 'unchanged' | 'not_stored' | 'not_found' | 'read_failed';
  before: string | null;
  after: string | null;
};

/**
 * The claims the fence read for one order, and the refusal it gave, if any. A
 * refusal may carry no claims (the read failed, or the order names no number).
 */
type ClaimFence =
  | { refusal: null; orderNumbers: string[]; match: ClaimMatch }
  | {
      refusal: ClaimFenceRefusal;
      orderNumbers: string[];
      match: ClaimMatch | null;
    };

/**
 * One partner row's commission before it is summed. #5211 round 2 (review
 * M1): `unreadable` marks a never-stored row whose payout the ingest would
 * hold as out of range, so its amount is not known and is never added.
 */
type PreviewMoney = { amount: unknown; currency: unknown; unreadable?: true };

/**
 * A count and its exact commission per currency. `payout_unknown`, sent only
 * when above 0, counts the rows whose commission is not known (round 2).
 */
type PreviewTotal = {
  count: number;
  payout_by_currency: Record<string, string>;
  payout_unknown?: number;
};

/** A never-stored row of the month preview: its status and its commission. */
type NewPreviewRow = { next: string; money: PreviewMoney };

/**
 * #5211: adds one row's commission to its group in the month preview. The
 * keys are status words, Involve's among them, so the groups live in a Map:
 * a word such as `constructor` or `__proto__` is a group of its own, never a
 * property every object already has.
 */
function groupMoney(
  groups: Map<string, PreviewMoney[]>,
  key: string,
  money: PreviewMoney,
): void {
  const list = groups.get(key) ?? [];
  list.push(money);
  groups.set(key, list);
}

/**
 * #5211: one list's count and its exact commission per currency
 * (`sumDecimalsByCurrency`, never binary floats). A row with no amount is
 * counted and adds no money. Round 2 (review M1): neither does a row whose
 * amount is not known, and `payout_unknown` says how many there are.
 */
function countAndPayout(money: readonly PreviewMoney[]): PreviewTotal {
  const unknown = money.filter((row) => row.unreadable).length;
  return {
    count: money.length,
    payout_by_currency: sumDecimalsByCurrency(money),
    ...(unknown > 0 ? { payout_unknown: unknown } : {}),
  };
}

/**
 * #5211: the month preview's shape per key, shared by `transitions` and
 * `new_rows_by_status`: each key in order, with its `countAndPayout`.
 */
function countsWithPayout(
  groups: ReadonlyMap<string, readonly PreviewMoney[]>,
): Record<string, PreviewTotal> {
  return Object.fromEntries(
    [...groups]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, money]) => [key, countAndPayout(money)]),
  );
}

/**
 * #5211 round 2 (review M1): a never-stored row's commission, its payout read
 * as the ingest reads it, so no payout can fail the preview. No payout, null
 * or blank text is no amount. A payout the ingest's own amount guard holds as
 * `amount_out_of_range` (text that is not a number, a number that is not
 * finite, or more than MAX_CONVERSION_AMOUNT), or one that is neither a
 * number nor text, is not known: it adds no money. Any other payout adds the
 * number the ingest stores, written out exactly.
 */
function newRowMoney(row: Record<string, unknown>): PreviewMoney {
  const { payout, currency } = row;
  if (
    payout === undefined ||
    payout === null ||
    (typeof payout === 'string' && payout.trim() === '')
  ) {
    return { amount: undefined, currency };
  }
  if (
    (typeof payout !== 'number' && typeof payout !== 'string') ||
    applyPostbackIntegrityQuarantine({ payout }).flag_reason ===
      OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON
  ) {
    return { amount: undefined, currency, unreadable: true };
  }
  return { amount: plainDecimalText(Number(payout)), currency };
}

/**
 * A finite number as plain decimal text: the shortest digits that read back
 * as the same number, as `String` gives them, with an exponent written out.
 * An amount the guard lets through is at most MAX_CONVERSION_AMOUNT, so only
 * one under 1e-6 prints with an exponent: 1e-7 is "0.0000001".
 */
function plainDecimalText(value: number): string {
  const text = String(value);
  const tiny = /^(-?)(\d)(?:\.(\d+))?e-(\d+)$/.exec(text);
  if (!tiny) return text;
  const [, sign, lead, rest = '', exponent] = tiny;
  return `${sign}0.${'0'.repeat(Number(exponent) - 1)}${lead}${rest}`;
}

/**
 * #5211 round 2 (review L1): what makes two reads of one Involve conversion
 * one row: its ID as a whole number, so '77' and 77 are one ID, as the
 * stored-row read matches them. Any other ID has no key.
 */
function conversionIdKey(id: unknown): string | null {
  const text =
    typeof id === 'number' || typeof id === 'string' ? String(id).trim() : '';
  const value = text === '' ? Number.NaN : Number(text);
  return Number.isSafeInteger(value) ? String(value) : null;
}

/** Stable JSON: object keys sorted, so equal inputs hash equally. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(
    value instanceof Date ? value.toISOString() : (value ?? null),
  );
}

function hashState(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

/** The exact request a claim-attach preview and apply are bound to (#3103). */
function claimAttachParams(input: {
  conversion_id: string;
  user_id: string;
  order_id: string;
}) {
  const params = {
    conversion_id: String(input.conversion_id ?? '').trim(),
    user_id: String(input.user_id ?? '')
      .trim()
      .toLowerCase(),
    order_id: String(input.order_id ?? '').trim(),
  };
  if (!/^\d{1,20}$/.test(params.conversion_id)) {
    throw new BadRequestException('conversion_id must be an Involve id.');
  }
  if (!/^[a-f0-9]{24}$/.test(params.user_id)) {
    throw new BadRequestException('user_id must be a member id.');
  }
  if (!params.order_id) {
    throw new BadRequestException('order_id is required.');
  }
  return params;
}

/**
 * What a claim-attach preview and its apply are bound to (#3108 slice 3): the
 * claims, the order numbers, and the row fingerprint the ingest checked. The
 * keys are in canonical order, so the hash is stable.
 */
function claimAttachState(
  rowHash: string,
  fence: { orderNumbers: readonly string[]; match: ClaimMatch },
) {
  return {
    claims: claimMatchState(fence.match),
    order_numbers: [...fence.orderNumbers],
    row: rowHash,
  };
}

/** `member_claim` when a member claimed the order, otherwise `no_claim`. */
function evidenceKindOf(match: ClaimMatch): 'member_claim' | 'no_claim' {
  return match.claimant_ids.length === 0 ? 'no_claim' : 'member_claim';
}

/** #5862 R-L2: on the client allowlist (`feature-error-codes.ts`). */
const CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN = 'CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN';

/**
 * #5862 R-L2: with no member's claim behind it, an attach rests on one
 * admin's reading of the click log alone, so it is a Super Admin's to make.
 * Any other rank (Admin, a custom role holding conversion:manage, the
 * Accountant) gets 403 with its own code; the claimed cases are unchanged.
 * Checked on the fence the preview read and again on the one the apply
 * reads, before anything is written.
 */
function assertNoClaimAttachAllowed(match: ClaimMatch, actor: AdminActor) {
  if (evidenceKindOf(match) !== 'no_claim') return;
  if (roleHasAccess(actor.role, 'superadmin')) return;
  throw new ForbiddenException({
    code: CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN,
    message:
      'No missing-order claim names this order, so only a Super Admin can attach a member to it. Nothing was attached.',
  });
}

/** #5211: which per-row reason an Involve re-read failure gets. */
function involveRereadFailure(error: unknown): 'not_found' | 'read_failed' {
  return error instanceof Error &&
    error.message === 'INVOLVE_CONVERSION_SYNC_CARDINALITY_MISMATCH'
    ? 'not_found'
    : 'read_failed';
}

/** #5211 review L3: one ID's row, from our stored status around its read. */
function involveRereadRow(
  conversionId: string,
  before: string | null,
  after: string | null,
  failure: 'not_found' | 'read_failed' | null,
): InvolveIdReread {
  if (failure !== null) {
    return {
      conversion_id: conversionId,
      ok: false,
      outcome: failure,
      before,
      after,
    };
  }
  return {
    conversion_id: conversionId,
    ok: true,
    outcome:
      after === null
        ? 'not_stored'
        : after === before
          ? 'unchanged'
          : 'changed',
    before,
    after,
  };
}

/**
 * #5211: the IDs of one re-read batch, each once, in the order typed: 1 to 20
 * Involve conversion IDs, digits only. The DTO refuses the same; this is the
 * service's own fence for any other caller.
 */
function involveRereadIds(raw: readonly string[] | undefined): string[] {
  const ids = [...new Set(raw ?? [])];
  if (ids.length === 0) {
    throw new BadRequestException('Send at least one Involve conversion ID.');
  }
  if (ids.length > INVOLVE_REREAD_MAX_IDS) {
    throw new BadRequestException(
      `Send at most ${INVOLVE_REREAD_MAX_IDS} Involve conversion IDs at a time.`,
    );
  }
  if (!ids.every((id) => INVOLVE_CONVERSION_ID.test(id))) {
    throw new BadRequestException('Involve conversion IDs are digits only.');
  }
  return ids;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

function maskEmail(email: unknown): string {
  if (typeof email !== 'string' || !email.includes('@')) return '(none)';
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

function rawOf(row: Record<string, unknown>): Record<string, unknown> {
  const raw = row.raw;
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/**
 * A reviewable hold that is still open: held for a reason the reviewed
 * release accepts, with no release receipt (#3108). The list's `open_hold`
 * and Keep's refusal (#5218) both read it. #5185 review round 1 (L2): no
 * `hold_release` at all, readable or not, the condition the Keep's write and
 * the release's write land on (`hasHoldReleaseField`), so the screen never
 * offers a Keep that its write would refuse.
 */
function isOpenHeldRow(row: Record<string, unknown>): boolean {
  return (
    row.conversion_status === QUARANTINED &&
    isReleasableQuarantineReason(row.flag_reason) &&
    !hasHoldReleaseField(row)
  );
}

/**
 * #5185 (founder decision, 7 Nov 2026): a preview without include_review
 * still reads the row's shop, the read Release waits for, but no username:
 * its facts are never sent or stored.
 */
function heldShopReadLoad(): HeldReviewLoad {
  return { usernames: new Map(), shops: new Map(), shopFailure: null };
}

/**
 * #5185 (founder decision, 7 Nov 2026): the row names a member, but its click
 * proof could not be read in this call (page 17 says "Could not be read this
 * time" on every proof line). A row that names no member has no proof to
 * read, so it is not this.
 */
function isClickProofUnread(facts: HeldReview): boolean {
  return facts.memberId !== null && facts.clickProof === null;
}

/**
 * #5185: the evidence lookups for ONE list or preview call: each member's
 * links are read once and shared by every row that names the member.
 */
function memoizedLookups(
  lookups: QuarantineEvidenceLookups,
): QuarantineEvidenceLookups {
  const links = new Map<string, Promise<QuarantineLink[]>>();
  return {
    linkedOffers(candidateUserIds) {
      const key = candidateUserIds.map((id) => String(id)).join(',');
      const known = links.get(key);
      if (known) return known;
      const read = lookups.linkedOffers(candidateUserIds);
      links.set(key, read);
      return read;
    },
    offerBrands: (offerIds) => lookups.offerBrands(offerIds),
  };
}

/** #5185: the order's date, or null when the stored value is not a date. */
function orderDateOf(row: Record<string, unknown>): Date | null {
  const at = row.datetime_conversion;
  return at instanceof Date && Number.isFinite(at.getTime()) ? at : null;
}

/**
 * #5185 (#5370 review): where the click window ends, the earlier of the
 * stored order time and the row's first ingest (`createdAt`). An Involve
 * postback's time has no zone and ingest read it in the API server's zone,
 * so it can be stored hours late; the order cannot have happened after it
 * reached us, so a tap after that never counts as before the order. Null when
 * the order date cannot be read; a first ingest that is not a date is ignored.
 */
function clickWindowEndOf(row: Record<string, unknown>): Date | null {
  const orderedAt = orderDateOf(row);
  if (orderedAt === null) return null;
  const ingestedAt = row.createdAt;
  return ingestedAt instanceof Date &&
    Number.isFinite(ingestedAt.getTime()) &&
    ingestedAt.getTime() < orderedAt.getTime()
    ? ingestedAt
    : orderedAt;
}

/** A stored amount as exact decimal text, or null when it is not a plain decimal. */
function safeDecimalText(value: unknown): string | null {
  try {
    return decimalText(value);
  } catch {
    return null;
  }
}

/** THB entries of a MyCashback balance, summed exactly (mirrors sumMyCashbackThb). */
function myCashbackThb(balance: unknown): string {
  if (!Array.isArray(balance)) return '0';
  const amounts: Array<number | string> = [];
  for (const entry of balance) {
    if (!entry || typeof entry !== 'object') continue;
    const { amount, currency } = entry as {
      amount?: unknown;
      currency?: unknown;
    };
    const code =
      typeof currency === 'string' ? currency.trim().toUpperCase() : '';
    if (code.length > 0 && code !== 'THB') continue;
    if (typeof amount === 'number' && Number.isFinite(amount))
      amounts.push(amount);
  }
  return sumDecimals(amounts);
}

/** 24 hex characters: the stranded search reads them as an account id. */
const STRANDED_ACCOUNT_ID = /^[0-9a-f]{24}$/i;

/** The stranded search's phone: digits only, a leading "+66" read as "0". */
function strandedPhoneDigits(value: string): string {
  const text = value.trim();
  const digits = text.replace(/\D/g, '');
  return text.startsWith('+66') ? `0${digits.slice(2)}` : digits;
}

/**
 * #4195 BE-29: whether `search` (trimmed, not blank) names this stranded
 * account, as agreed in `packages/contracts/src/admin-v2-money-home.ts`.
 * Exact matches only, never part of a value:
 * - 24 hex characters: the account id, case ignored;
 * - text with "@": the email, case ignored;
 * - anything else: the buyer id exactly as stored, or the phone, both sides
 *   read by `strandedPhoneDigits`.
 */
function strandedAccountMatches(
  row: Record<string, unknown>,
  search: string,
): boolean {
  if (STRANDED_ACCOUNT_ID.test(search)) {
    return String(row._id).toLowerCase() === search.toLowerCase();
  }
  if (search.includes('@')) {
    return (
      typeof row.email === 'string' &&
      row.email.toLowerCase() === search.toLowerCase()
    );
  }
  if (typeof row.buyerId === 'string' && row.buyerId === search) return true;
  const digits = strandedPhoneDigits(search);
  return (
    digits !== '' &&
    typeof row.phoneNumber === 'string' &&
    strandedPhoneDigits(row.phoneNumber) === digits
  );
}

/**
 * Admin screens for the money and attribution decisions that used to need a
 * developer script (#2889). Every write here:
 *
 * 1. is previewed first — the apply names a preview this admin made for the
 *    same target in the last 15 minutes, and the state it described is
 *    re-checked, so nothing is written that the operator did not see;
 * 2. carries `confirm: true` and a reason;
 * 3. is idempotent on a client `idempotency_key` (a retry replays the first
 *    answer) and exclusive per target (a second concurrent run gets 409);
 * 4. goes through the SAME code the scripts used — the reviewed release
 *    (#1874, SEC-9 holds included, FX-pending rows refused), the adjudication
 *    fence, the bounded forward-only Involve re-read (#3098) — never a raw
 *    status write;
 * 5. writes an audit row with actor, before, after and reason.
 *
 * Every money rule stays where it was. This class decides only who may ask,
 * what they were shown, and whether they asked twice.
 */
@Injectable()
export class AdminMoneyOperationsService {
  private readonly logger = new Logger(AdminMoneyOperationsService.name);
  private indexSetup?: Promise<void>;
  private indexSetupError?: unknown;

  constructor(
    @InjectModel(AdminMoneyOperation.name)
    private readonly operationModel: Model<AdminMoneyOperation>,
    @InjectModel(AdminMoneyOperationPreview.name)
    private readonly previewModel: Model<AdminMoneyOperationPreview>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminService: AdminService,
    private readonly conversionIngest: ConversionIngestService,
    private readonly jobService: JobService,
    private readonly adminActivity: AdminActivityService,
    @InjectModel(MissionOrder.name)
    private readonly claimModel: Model<MissionOrder>,
  ) {}

  // ---------------------------------------------------------------------------
  // Held conversions: the reviewable holds (#1874, SEC-9)
  // ---------------------------------------------------------------------------

  /**
   * Conversions held for a reason the reviewed release accepts: a missing
   * click record (`unmatched_attribution`) and the SEC-9 postback-trust holds
   * (`predates_mint`, `unconfirmed_first_approval`). Other holds guard other
   * threats and have no Release here, as in the conversion table.
   */
  /**
   * #4955 — static SEC-9 hold rules the redesign Held page can show. Auto
   * decide stays off until the founder rule + security review land.
   */
  listHeldConversionRules(access: AdminGeoAccess) {
    this.assertHq(access);
    return { rules: [...HELD_CONVERSION_RULES] };
  }

  /**
   * #5185: `includeReview` adds each row's member, D3 name and click proof
   * (page 17's Review panel asks for them). Without it nothing more is read
   * and the rows carry no username, as the classic panel and the dashboard
   * read them.
   */
  async listHeldConversions(
    access: AdminGeoAccess,
    options: { includeReview?: boolean } = {},
  ) {
    this.assertHq(access);
    const rows = (await this.conversionModel
      .find({
        conversion_status: QUARANTINED,
        flag_reason: mongoose.trusted({
          $in: [...RELEASABLE_QUARANTINE_REASONS],
        }),
      } as never)
      .select({
        conversion_id: 1,
        offer_id: 1,
        offer_name: 1,
        user_id: 1,
        aff_sub1: 1,
        payout: 1,
        // #3484 S2b (S2a r2 L12): the status word and the sale amount were missing,
        // so every row read `not_quarantined` and "No longer held".
        conversion_status: 1,
        sale_amount: 1,
        currency: 1,
        market: 1,
        flag_reason: 1,
        ingest_fx_pending: 1,
        createdAt: 1,
        datetime_conversion: 1,
        hold_release: 1,
        // #5218: the Keep record, which `kept` reads first.
        hold_keep: 1,
        raw: 1,
        // #5185: the first link is judged by the order's network and merchant.
        merchant_id: 1,
        source: 1,
      })
      .sort({ createdAt: 1 })
      .limit(HELD_LIST_LIMIT + 1)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];

    const truncated = rows.length > HELD_LIST_LIMIT;
    const page = rows.slice(0, HELD_LIST_LIMIT);
    const review = options.includeReview === true;
    const lookups = memoizedLookups(this.evidenceLookups(review));
    const load = review ? await this.heldReviewLoad(page) : null;
    const evidence = Object.fromEntries(
      QUARANTINE_EVIDENCE_BUCKETS.map((bucket) => [bucket, 0]),
    ) as Record<QuarantineEvidenceBucket, number>;
    const byReason: Record<string, number> = Object.fromEntries(
      RELEASABLE_QUARANTINE_REASONS.map((reason) => [reason, 0]),
    );

    const out: Record<string, unknown>[] = [];
    for (const row of page) {
      const read = await readQuarantineEvidence(row, lookups);
      evidence[read.bucket] += 1;
      const reason = String(row.flag_reason ?? '');
      byReason[reason] = (byReason[reason] ?? 0) + 1;
      out.push(
        this.heldRowView(
          row,
          read.bucket,
          load ? await this.heldReview(row, read, load) : null,
        ),
      );
    }
    if (load) this.logHeldShopFailure(load);

    return {
      rows: out,
      total: out.length,
      truncated,
      evidence,
      by_reason: byReason,
      payout_by_currency: sumDecimalsByCurrency(
        page.map((row) => ({ amount: row.payout, currency: row.currency })),
      ),
    };
  }

  async previewHeldConversion(
    conversionIdInput: string,
    actor: AdminActor,
    access: AdminGeoAccess,
    options: { includeReview?: boolean } = {},
  ) {
    this.assertHq(access);
    const conversionId = conversionIdInput.trim();
    const row = await this.loadConversion(conversionId);
    const review = options.includeReview === true;
    const read = await readQuarantineEvidence(
      row,
      this.evidenceLookups(review),
    );
    // #5185 (founder decision, 7 Nov 2026): every preview reads the click
    // proof Release depends on (the row's shop), so no caller can release on
    // proof the server could not read by leaving include_review out. Only
    // include_review reads the username and sends the facts.
    const load = review ? await this.heldReviewLoad([row]) : heldShopReadLoad();
    const facts = await this.heldReview(row, read, load);
    this.logHeldShopFailure(load);
    const view = this.heldRowView(
      row,
      read.bucket,
      review ? facts : null,
      isClickProofUnread(facts),
    );
    const keepRefusal = this.heldKeepRefusal(row);
    const kept = isHoldKept(row);
    // #5218 round 3 (founder option B): on a kept open hold Keep is offered
    // only as a note change, with the note the row is kept on now.
    const noteOnly = keepRefusal === null && kept;
    const summary = {
      ...view,
      release: view.release,
      keep: {
        possible: keepRefusal === null,
        effect: noteOnly ? HELD_KEEP_NOTE_EFFECT : HELD_KEEP_EFFECT,
        // #5218: why not, when not, as `release.refusal` does.
        refusal: keepRefusal,
        note_only: noteOnly,
        current_note: kept ? currentKeepNote(row) : null,
      },
    };
    return this.savePreview(
      'held_conversion',
      actor,
      { conversion_id: conversionId },
      this.heldState(row),
      summary,
    );
  }

  async decideHeldConversion(
    input: ConfirmFields & {
      conversion_id: string;
      decision: 'release' | 'keep';
    },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    const conversionId = input.conversion_id.trim();
    const params = { conversion_id: conversionId };
    const operation: AdminMoneyOperationKind =
      input.decision === 'release'
        ? 'held_conversion.release'
        : 'held_conversion.keep';

    return this.runApply(
      {
        operation,
        lockKey: `held:${conversionId}`,
        params: { ...params, decision: input.decision },
        actor,
        input,
        requirePreview: () =>
          this.requirePreview(
            'held_conversion',
            actor,
            params,
            input.preview_token,
          ),
      },
      async (preview) => {
        const row = await this.loadConversion(conversionId);
        this.assertPreviewCurrent(preview.state_hash, this.heldState(row));
        const raw = rawOf(row);
        const before = {
          conversion_status: row.conversion_status,
          flag_reason: row.flag_reason,
          original_conversion_status: raw.original_conversion_status ?? null,
          payout: decimalText(row.payout),
          currency: row.currency ?? null,
          ingest_fx_pending: row.ingest_fx_pending === true,
        };

        if (input.decision === 'release') {
          // The same answer the screen showed. A row the release path would
          // refuse (a row still waiting for an FX rate among them) is never
          // sent to it from here, so this screen cannot release more than the
          // conversion table can. #5185 (founder decision, 7 Nov 2026): nor
          // more than its preview offered, so a preview that could not read
          // the click proof refuses Release as `click_proof_unread` until a
          // new preview reads it.
          const refusal =
            this.heldReleaseRefusal(row) ?? previewedReleaseRefusal(preview);
          if (refusal) {
            await this.adminActivity.append({
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'conversion.quarantine_release_refused',
              entity_type: 'conversion',
              entity_id: conversionId,
              summary: `Release refused for held conversion ${conversionId}: ${refusal}`,
              metadata: {
                idempotency_key: input.idempotency_key,
                reason: input.reason,
                refusal,
                before,
              },
            });
            return {
              status: 'refused',
              result: { released: false, reason: refusal },
              before,
            };
          }
          const after = {
            conversion_status: raw.original_conversion_status ?? null,
          };
          // The existing reviewed-release path (#1874): lifecycle transition,
          // its ten refusals, and the audit row committed with the release.
          // #5185 (founder decision, 7 Nov 2026): it reads the click proof
          // itself unless the caller's preview read it; this preview did
          // (the check above), so it is not read twice.
          const result = (await this.adminService.releaseQuarantinedConversion(
            { conversion_id: conversionId, note: input.reason },
            actor,
            access,
            {
              source: 'admin_money_operations',
              idempotency_key: input.idempotency_key,
              reason: input.reason,
              before,
              after,
            },
            { clickProofReadByPreview: true },
          )) as Record<string, unknown>;
          if (result.released === true) {
            return { status: 'completed', result, before, after };
          }
          await this.adminActivity.append({
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'conversion.quarantine_release_refused',
            entity_type: 'conversion',
            entity_id: conversionId,
            summary: `Release refused for held conversion ${conversionId}: ${String(result.reason)}`,
            metadata: {
              idempotency_key: input.idempotency_key,
              reason: input.reason,
              refusal: result.reason,
              before,
            },
          });
          return { status: 'refused', result, before };
        }

        // KEEP: records the decision; moves no money and no status. A closed
        // hold is refused before the transaction, so nothing is written.
        const keepRefusal = this.heldKeepRefusal(row);
        if (keepRefusal) {
          return {
            status: 'refused',
            result: { kept: false, reason: keepRefusal },
            before,
          };
        }
        // #5218 round 3 (founder option B): on a kept row, a note change.
        if (isHoldKept(row)) {
          return this.changeKeepNote(
            row,
            conversionId,
            input,
            actor,
            preview,
            before,
          );
        }
        const after = { ...before, hold_kept_by: actor.label || actor.id };
        const kept = await this.inTransaction(async (session) => {
          const matched = await this.conversionIngest.recordQuarantineKeep(
            conversionId,
            {
              keptBy: actor.label || actor.id,
              note: input.reason,
              now: new Date(),
            },
            session,
          );
          if (!matched) return false;
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'conversion.quarantine_keep',
              entity_type: 'conversion',
              entity_id: conversionId,
              summary: `Kept held conversion ${conversionId} on hold`,
              metadata: {
                idempotency_key: input.idempotency_key,
                reason: input.reason,
                before,
                after,
              },
            },
            session,
          );
          return true;
        });
        if (!kept) {
          return {
            status: 'refused',
            result: { kept: false, reason: 'not_an_open_hold' },
            before,
          };
        }
        return {
          status: 'completed',
          result: { kept: true, conversion_id: conversionId },
          before,
          after,
        };
      },
    );
  }

  // ---------------------------------------------------------------------------
  // MyCashback ownership adjudication
  // ---------------------------------------------------------------------------

  /**
   * Funded MyCashback accounts nobody holds a link to — where the stranded
   * money sits. Discovery only; ownership is decided per account in preview.
   *
   * #4195 BE-29: `q`, trimmed, keeps only the accounts it names exactly
   * (`strandedAccountMatches`), before the 200-row cut, so `total`,
   * `truncated` and `total_thb` count the matches; a blank `q` is no search.
   * The answer echoes the search it applied as `q`, or null. The search stays
   * in this process: Mongo never receives it. The controller logs a search as
   * a personal-data read.
   */
  async listStrandedMyCashbackAccounts(
    access: AdminGeoAccess,
    q?: string,
  ): Promise<AdminV2StrandedAccountsResponse> {
    this.assertHq(access);
    const search = typeof q === 'string' ? q.trim() : '';
    const rows = (await this.myCashbackModel
      .aggregate([
        {
          $lookup: {
            from: this.userModel.collection.collectionName,
            localField: '_id',
            foreignField: 'mycashback_linked_ids',
            pipeline: [{ $project: { _id: 1 } }],
            as: 'owners',
          },
        },
        {
          $match: {
            owners: mongoose.trusted({ $size: 0 }),
            'balance.0': mongoose.trusted({ $exists: true }),
          },
        },
        {
          $project: {
            _id: 1,
            buyerId: 1,
            phoneNumber: 1,
            email: 1,
            balance: 1,
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec()) as Record<string, unknown>[];

    const funded = rows
      .map((row) => ({ row, thb: myCashbackThb(row.balance) }))
      .filter(({ thb }) => !thb.startsWith('-') && thb !== '0');
    const matches = search
      ? funded.filter(({ row }) => strandedAccountMatches(row, search))
      : funded;
    const page = matches.slice(0, STRANDED_LIST_LIMIT);

    return {
      rows: page.map(({ row, thb }) => ({
        account_id: String(row._id),
        buyer_id: (row.buyerId as string | undefined) ?? null,
        phone: maskTail(row.phoneNumber as string | undefined),
        email: maskEmail(row.email),
        balance_thb: thb,
      })),
      total: matches.length,
      truncated: matches.length > STRANDED_LIST_LIMIT,
      total_thb: sumDecimals(matches.map(({ thb }) => thb)),
      q: search || null,
    };
  }

  async previewMyCashbackAdjudication(
    input: { account_id: string; user_id?: string },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    const { observation, subject, claimants } = await this.observeContest(
      input.account_id,
      input.user_id,
    );
    const account = observation.account as Record<string, unknown>;
    const summary: Record<string, unknown> = {
      account: {
        account_id: String(account._id),
        buyer_id: account.buyerId ?? null,
        phone: maskTail(account.phoneNumber as string | undefined),
        email: maskEmail(account.email),
        balance_thb: myCashbackThb(account.balance),
        owner_user_id: observation.ownerUserId,
      },
      claimants,
      apply_enabled: this.adjudicationEnabled(),
    };

    if (!input.user_id) {
      return { summary };
    }
    if (!subject) {
      throw new NotFoundException('That user does not exist.');
    }
    // #4786: no preview to confirm for an erased member, or one who asked for
    // deletion.
    assertMyCashbackLinkSubject(subject);
    const verdict = this.adjudicationVerdict(
      input.user_id,
      subject,
      observation,
    );
    summary.subject_user_id = input.user_id;
    summary.verdict = verdict;
    if ('refusal' in verdict) {
      // A refusal is an answer, not a preview to confirm.
      return { summary };
    }
    return this.savePreview(
      'mycashback.adjudicate',
      actor,
      { account_id: input.account_id, user_id: input.user_id },
      this.contestState(input.user_id, subject, observation),
      summary,
    );
  }

  async adjudicateMyCashback(
    input: ConfirmFields & { account_id: string; user_id: string },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    // Same switch the script's --apply requires. It is NOT the member
    // self-linking switch: recording a verified pre-existing ownership decision
    // is a different act (see scripts/adjudicate-mycashback-link.ts).
    if (!this.adjudicationEnabled()) {
      throw new ForbiddenException(
        'Recording MyCashback ownership decisions is switched off on this server (MYCASHBACK_ADJUDICATION_ENABLED).',
      );
    }
    const params = { account_id: input.account_id, user_id: input.user_id };

    return this.runApply(
      {
        operation: 'mycashback.adjudicate',
        lockKey: `mycashback:${input.account_id}`,
        params,
        actor,
        input,
        requirePreview: () =>
          this.requirePreview(
            'mycashback.adjudicate',
            actor,
            params,
            input.preview_token,
          ),
      },
      async (preview) => {
        const { observation, subject } = await this.observeContest(
          input.account_id,
          input.user_id,
        );
        if (!subject) throw new NotFoundException('That user does not exist.');
        // #4786: before anything is linked; the run is recorded as failed.
        assertMyCashbackLinkSubject(subject);
        this.assertPreviewCurrent(
          preview.state_hash,
          this.contestState(input.user_id, subject, observation),
        );
        const verdict = this.adjudicationVerdict(
          input.user_id,
          subject,
          observation,
        );
        const before = {
          user_mycashback_linked_ids: (
            (subject.mycashback_linked_ids as unknown[]) ?? []
          ).map(String),
          account_owner_user_id: observation.ownerUserId,
        };
        if ('refusal' in verdict) {
          return {
            status: 'refused',
            result: {
              linked: false,
              refusal: verdict.refusal,
              message: verdict.message,
            },
            before,
          };
        }

        const accountOid = new Types.ObjectId(input.account_id);
        const after = {
          user_mycashback_linked_ids: [input.account_id],
          account_owner_user_id: input.user_id,
        };
        const outcome = await this.inTransaction(async (session) => {
          // The script's fence (`writeAdjudicatedLink`, shared with it):
          // only onto an EMPTY link set, and (#4786) never onto a member who
          // was erased or asked for deletion since the read.
          const written = await writeAdjudicatedLink(this.userModel, {
            userId: new Types.ObjectId(input.user_id),
            accountId: accountOid,
            linkedBy: `admin:adjudication:${actor.id}`,
            session,
          });
          if (written !== 'linked') return written;
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'usermycashback.ownership_adjudicated',
              entity_type: 'usermycashback',
              entity_id: input.account_id,
              summary: `Assigned MyCashback account ${input.account_id} to user ${input.user_id}`,
              metadata: {
                idempotency_key: input.idempotency_key,
                reason: input.reason,
                subject_ids: [input.user_id],
                warnings: verdict.warnings,
                before,
                after,
              },
            },
            session,
          );
          return 'linked' as const;
        }).catch((error: unknown) => {
          if (isDuplicateKeyError(error))
            return 'account_already_owned' as const;
          throw error;
        });

        if (outcome !== 'linked') {
          return {
            status: 'refused',
            result: { linked: false, refusal: outcome },
            before,
          };
        }
        return {
          status: 'completed',
          result: {
            linked: true,
            user_id: input.user_id,
            account_id: input.account_id,
            warnings: verdict.warnings,
          },
          before,
          after,
        };
      },
    );
  }

  // ---------------------------------------------------------------------------
  // Claim-attach: a held untagged Involve order and the member's claim (#3103)
  // ---------------------------------------------------------------------------

  /**
   * What attaching this member to this held `unattributed_manual_link`
   * Involve conversion would change, read-only (#3103). Every fence comes
   * from `ConversionIngestService.previewClaimAttach`, which the apply runs
   * again. A refusal is an answer, not a preview to confirm.
   */
  async previewClaimAttach(
    input: { conversion_id: string; user_id: string; order_id: string },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    const params = claimAttachParams(input);
    const preview = await this.conversionIngest.previewClaimAttach(
      params.conversion_id,
      params.user_id,
    );
    if (preview.attachable === false) {
      if (preview.reason === 'not_found') {
        throw new NotFoundException('That conversion does not exist.');
      }
      if (preview.reason === 'user_not_found') {
        throw new NotFoundException('That user does not exist.');
      }
      return {
        summary: {
          ...params,
          attachable: false,
          refusal: preview.reason,
          ...(preview.user_id ? { attached_user_id: preview.user_id } : {}),
          ...(preview.restored_status
            ? { original_status: preview.restored_status }
            : {}),
        },
      };
    }
    const { state_hash: stateHash, ...change } = preview;
    // The claim fence (#3108 slice 3), after every ingest fence above. A
    // refusal is an answer, not a preview to confirm.
    const fence = await this.claimFence(params);
    if (fence.refusal !== null) {
      return {
        summary: {
          ...params,
          attachable: false,
          refusal: fence.refusal,
          order_numbers: fence.orderNumbers,
          claims: fence.match?.claims ?? [],
        },
      };
    }
    assertNoClaimAttachAllowed(fence.match, actor);
    return this.savePreview(
      'conversion.claim_attach',
      actor,
      params,
      claimAttachState(stateHash, fence),
      {
        ...change,
        order_id: params.order_id,
        payout: decimalText(change.evidence.payout),
        sale_amount: safeDecimalText(change.evidence.sale_amount),
        order_numbers: fence.orderNumbers,
        claims: fence.match.claims,
        evidence_kind: evidenceKindOf(fence.match),
      },
    );
  }

  /**
   * Attach the member who filed the missing-order claim (#3103, owner
   * decision 2 Oct 2026). This changes who a partner order is credited to.
   *
   * `approver` + conversion:manage, HQ-only, like the held-conversion
   * release: it moves an existing partner row onto a named member and mints
   * nothing. The write and its fences (already has a member, already paid,
   * network-rejected, FX pending, wrong hold, integrity) live in
   * `ConversionIngestService.attachClaimMemberToUnattributedConversion`; the
   * state it acts on must be the state this admin previewed, and the
   * `conversion.claim_attach` audit row (actor, before, after, reason) is
   * written only after the lifecycle applied the change.
   */
  async claimAttach(
    input: ConfirmFields & {
      conversion_id: string;
      user_id: string;
      order_id: string;
    },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    const params = claimAttachParams(input);

    return this.runApply(
      {
        operation: 'conversion.claim_attach',
        // Per conversion: two admins cannot attach the same row at once, even
        // for different members.
        lockKey: `claim_attach:${params.conversion_id}`,
        params,
        actor,
        input,
        requirePreview: () =>
          this.requirePreview(
            'conversion.claim_attach',
            actor,
            params,
            input.preview_token,
          ),
      },
      async (preview) => {
        const reason = String(input.reason).trim();
        // The claim fence, read again here (#3108 slice 3): a claim filed,
        // withdrawn or moved since the preview is refused before any write.
        const fence = await this.claimFence(params);
        if (fence.refusal !== null) {
          await this.adminActivity.append({
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'conversion.claim_attach_refused',
            entity_type: 'conversion',
            entity_id: params.conversion_id,
            summary: `Claim-attach refused for conversion ${params.conversion_id}: ${fence.refusal}`,
            metadata: {
              idempotency_key: input.idempotency_key,
              reason,
              order_id: params.order_id,
              refusal: fence.refusal,
              subject_ids: [params.user_id],
              claim_ids: (fence.match?.claims ?? []).map((ref) => ref.claim_id),
            },
          });
          return {
            status: 'refused',
            result: { attached: false, reason: fence.refusal },
          };
        }
        assertNoClaimAttachAllowed(fence.match, actor);
        let applied: ClaimAttachChange | undefined;
        const result =
          await this.conversionIngest.attachClaimMemberToUnattributedConversion(
            params.conversion_id,
            {
              userId: params.user_id,
              reviewedBy: actor.label || actor.id,
              reason,
              orderId: params.order_id,
              idempotencyKey: input.idempotency_key,
              verifyStateHash: (stateHash) =>
                hashState(claimAttachState(stateHash, fence)) ===
                preview.state_hash,
              audit: async (change, session) => {
                applied = change;
                await this.adminActivity.appendRequired(
                  {
                    actor_type: 'admin',
                    actor_id: actor.id,
                    actor_label: actor.label,
                    action: 'conversion.claim_attach',
                    entity_type: 'conversion',
                    entity_id: params.conversion_id,
                    summary: `Attached member ${params.user_id} to held conversion ${params.conversion_id} from a missing-order claim`,
                    metadata: {
                      idempotency_key: input.idempotency_key,
                      reason,
                      order_id: params.order_id,
                      subject_ids: [params.user_id],
                      before: change.before,
                      after: change.after,
                      evidence_kind: evidenceKindOf(fence.match),
                      claim_ids: fence.match.claims
                        .filter((ref) => ref.user_id === params.user_id)
                        .map((ref) => ref.claim_id),
                    },
                  },
                  session,
                );
              },
            },
          );

        if (result.attached === true) {
          return {
            status: 'completed',
            result: {
              attached: true,
              conversion_id: result.conversion_id,
              user_id: result.user_id,
              restored_status: result.restored_status,
            },
            ...(applied
              ? { before: applied.before, after: applied.after }
              : {}),
          };
        }
        if (result.reason === 'preview_stale') {
          throw new ConflictException({
            code: 'PREVIEW_STALE',
            message:
              'This record changed after you previewed it. Nothing was written. Preview it again.',
          });
        }
        if (result.reason === 'not_found') {
          throw new NotFoundException('That conversion does not exist.');
        }
        if (result.reason === 'user_not_found') {
          throw new NotFoundException('That user does not exist.');
        }
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'conversion.claim_attach_refused',
          entity_type: 'conversion',
          entity_id: params.conversion_id,
          summary: `Claim-attach refused for conversion ${params.conversion_id}: ${result.reason}`,
          metadata: {
            idempotency_key: input.idempotency_key,
            reason,
            order_id: params.order_id,
            refusal: result.reason,
            subject_ids: [params.user_id],
          },
        });
        return {
          status: 'refused',
          result: {
            attached: false,
            reason: result.reason,
            ...(result.user_id ? { attached_user_id: result.user_id } : {}),
          },
        };
      },
    );
  }

  // ---------------------------------------------------------------------------
  // Unclaimed: held untagged Involve orders no member can see (#3108 slice 3)
  // ---------------------------------------------------------------------------

  /**
   * One page of the held `unattributed_manual_link` Involve orders, each with
   * the missing-order claims that name one of its order numbers. Read only,
   * HQ only. No name, email or phone. The claimant member ids are returned,
   * because Attach member needs them, and viewers already see them on Missing
   * Conversions.
   */
  async listUnclaimedConversions(
    query: { page?: number; limit?: number },
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    const page = query.page ?? 1;
    const limit = query.limit ?? UNCLAIMED_DEFAULT_LIMIT;
    const filter = {
      conversion_status: QUARANTINED,
      flag_reason: UNATTRIBUTED_LINK_REASON,
    };
    const [found, total] = await Promise.all([
      this.conversionModel
        .find(filter as never)
        .select(UNCLAIMED_FIELDS)
        .sort({ createdAt: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.conversionModel.countDocuments(filter as never).exec(),
    ]);
    const rows = found as unknown as Record<string, unknown>[];
    const entries = rows.map((row) => ({
      row,
      numbers: orderNumberKeysOf(row),
    }));
    // One claim read per page, and only when some row names an order number.
    const index = entries.some((entry) => entry.numbers.length > 0)
      ? await this.readClaimIndex()
      : new Map<string, ClaimRef[]>();

    return {
      rows: entries.map(({ row, numbers }) => {
        const match = index ? matchClaims(numbers, index) : null;
        const partnerStatus = rawOf(row).original_conversion_status;
        const awaitingFx = row.ingest_fx_pending === true;
        return {
          conversion_id: String(row.conversion_id ?? ''),
          source: row.source ?? null,
          offer_id: row.offer_id ?? null,
          offer_name: row.offer_name ?? null,
          market: row.market ?? null,
          payout: safeDecimalText(row.payout),
          sale_amount: safeDecimalText(row.sale_amount),
          currency: row.currency ?? null,
          partner_status: partnerStatus ?? null,
          ordered_at: row.datetime_conversion ?? null,
          held_since: row.createdAt ?? null,
          awaiting_fx: awaitingFx,
          order_numbers: numbers,
          claims: match?.claims ?? [],
          claimant_ids: match?.claimant_ids ?? [],
          attach_block: unclaimedAttachBlock({
            source: row.source,
            partnerStatus,
            awaitingFx,
            orderNumbers: numbers,
            match,
          }),
        };
      }),
      page,
      limit,
      total,
      claims_complete: index !== null,
      payout_by_currency: sumDecimalsByCurrency(
        rows
          .filter((row) => safeDecimalText(row.payout) !== null)
          .map((row) => ({ amount: row.payout, currency: row.currency })),
      ),
    };
  }

  /**
   * Every open missing-order claim, indexed by order number, from one bounded
   * read. Null when the read fails or finds more than CLAIM_SCAN_LIMIT claims:
   * the caller then treats the claims as unreadable, never as absent. The logs
   * carry the reason only, never an id.
   */
  private async readClaimIndex(): Promise<Map<string, ClaimRef[]> | null> {
    try {
      const rows = (await this.claimModel
        .find({ status: mongoose.trusted({ $ne: 'rejected' }) } as never)
        .select(CLAIM_FIELDS)
        .limit(CLAIM_SCAN_LIMIT + 1)
        .maxTimeMS(CLAIM_READ_MAX_TIME_MS)
        .lean()
        .exec()) as unknown as Record<string, unknown>[];
      if (rows.length > CLAIM_SCAN_LIMIT) {
        this.logger.warn('unclaimed_claims_scan_capped');
        return null;
      }
      return claimRefsByOrderNumber(rows);
    } catch (error) {
      this.logger.warn(
        `unclaimed_claims_read_failed reason=${error instanceof Error ? error.name : 'unknown'}`,
      );
      return null;
    }
  }

  /**
   * The claim fence for one Involve row and one member (#3108 slice 3). It
   * reads the row's order numbers and the open claims that name them, then
   * names the first fence that holds. An unreadable claim list refuses; it
   * never reads as "no claim".
   */
  private async claimFence(params: {
    conversion_id: string;
    user_id: string;
    order_id: string;
  }): Promise<ClaimFence> {
    const row = (await this.conversionModel
      .findOne({
        conversion_id: params.conversion_id,
        source: mongoose.trusted({ $in: ['involve', null] }),
      } as never)
      .select(ORDER_NUMBER_KEY_FIELDS.join(' '))
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
    if (!row) throw new NotFoundException('That conversion does not exist.');
    const orderNumbers = orderNumberKeysOf(row);
    const index = orderNumbers.length > 0 ? await this.readClaimIndex() : null;
    const match = index ? matchClaims(orderNumbers, index) : null;
    const refusal = claimFenceRefusal({
      orderNumbers,
      orderId: params.order_id,
      userId: params.user_id,
      match,
    });
    if (refusal !== null || match === null) {
      return { refusal: refusal ?? 'claims_unreadable', orderNumbers, match };
    }
    return { refusal: null, orderNumbers, match };
  }

  // ---------------------------------------------------------------------------
  // Involve "Refresh from partner" for one month
  // ---------------------------------------------------------------------------

  /**
   * What applying would do for one month, read-only. The partner rows, the
   * lookback and the per-row forward-only rule come from the re-read itself
   * (`JobService.previewInvolveCohortReRead`), so a row the apply would skip
   * as a backwards move is counted as skipped, not as a change.
   */
  async previewInvolveRefresh(
    input: { cohort: string },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    const range = this.cohortRange(input.cohort);
    const [read, cohortBefore] = await Promise.all([
      this.jobService.previewInvolveCohortReRead(input.cohort, {
        maxPages: REFRESH_PREVIEW_MAX_PAGES,
      }),
      this.cohortStats(input.cohort),
    ]);
    const diff = this.summarizeCohortPreview(read.rows);
    const summary = {
      cohort: input.cohort,
      range,
      cohort_before: cohortBefore,
      ...diff,
      in_lookback: read.cohortInLookback,
      never_stored_floor_cohort: INVOLVE_NEVER_STORED_FLOOR_COHORT,
      pages_read: read.pagesRead,
      truncated: read.truncated === 'page_cap',
      bounds: {
        preview_max_pages: REFRESH_PREVIEW_MAX_PAGES,
        apply_max_pages: INVOLVE_RECONCILIATION_BOUNDS.maxPagesPerCohort,
      },
      enabled: isInvolveReconciliationEnabled(),
      note: [
        'Statuses are what Involve reports now.',
        'Statuses only move forward: a partner row that would move a final row back to open is skipped.',
        `A partner row GoGoCash has never stored is imported only from ${INVOLVE_NEVER_STORED_FLOOR_COHORT} on (#4157).`,
        'Ingest still applies every guard, so a row can stay held, and a row may change again before you apply.',
      ].join(' '),
    };
    return this.savePreview(
      'involve.refresh',
      actor,
      { cohort: input.cohort },
      { cohort: input.cohort, transitions: diff.transitions },
      summary,
    );
  }

  async applyInvolveRefresh(
    input: ConfirmFields & { cohort: string },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    assertInvolveReconciliationEnabled();
    this.cohortRange(input.cohort);
    const params = { cohort: input.cohort };
    // #5211 M1: head office, the switch and the month are checked before
    // runApply, which ends a cut run once its lock's 90 minutes are past.
    const lockKey = partnerRereadLockKey('involve', { cohort: input.cohort });
    // Partner data moves on its own, so the preview is not re-diffed here: it
    // proves the operator saw this month's effect minutes ago, and the re-read
    // re-decides every row against current data anyway.
    return this.runApply(
      {
        operation: 'involve.refresh',
        lockKey,
        params,
        actor,
        input,
        requirePreview: () =>
          this.requirePreview(
            'involve.refresh',
            actor,
            params,
            input.preview_token,
          ),
      },
      async () => {
        const entry = this.partnerRefreshEntry(
          actor,
          { entity_type: 'conversion_cohort', entity_id: input.cohort },
          {
            idempotency_key: input.idempotency_key,
            reason: String(input.reason).trim(),
            cohort: input.cohort,
          },
        );
        // #5211 M1: the start entry is written before Involve is read, so no
        // month is re-read without one. A run cut part-way keeps only this
        // entry; if it cannot be written, nothing is read and the run fails.
        await entry(`Refreshing Involve conversions for ${input.cohort}`);
        const before = { cohort: await this.cohortStats(input.cohort) };
        // The re-read `reconcile-involve-pending-cohorts.ts --from --to` and
        // the nightly cron run (#3098): bounded per run, statuses only move
        // forward, every row through upsertFromAuthoritativePull.
        const run = await this.jobService.reconcileInvolveHistoricalCohorts({
          cohorts: [input.cohort],
          // #3107: an open take-back in a month outside the lookback is still
          // re-read here. The nightly until-paid pass stops at 90 days, and a
          // plain final row in the same month stays outside the lookback.
          reReadOpenTakeBack: true,
        });
        // The re-read checks the switch again. The gate above read the same
        // process variable, so this refusal (start entry only, nothing read)
        // is not expected outside tests.
        if (run.skipped) {
          return {
            status: 'refused',
            result: {
              cohort: input.cohort,
              ingested: 0,
              reason: 'reconciliation_disabled',
            },
            before,
          };
        }
        const month = run.cohorts.find(
          (entry) => entry.cohort === input.cohort,
        );
        const after = { cohort: await this.cohortStats(input.cohort) };
        const result = {
          cohort: input.cohort,
          ingested: month?.ingested ?? 0,
          skipped_final: month?.skippedFinal ?? 0,
          skipped_backwards: month?.skippedBackwards ?? 0,
          skipped_never_stored_before_floor:
            month?.skippedNeverStoredBeforeFloor ?? 0,
          never_stored_floor_cohort: INVOLVE_NEVER_STORED_FLOOR_COHORT,
          failed_rows: month?.failedRows ?? 0,
          truncated: month?.truncated ?? null,
          partner_read_failed: (run.failedCohorts ?? []).includes(input.cohort),
          deferred: (run.deferredCohorts ?? []).includes(input.cohort),
        };
        // The finish entry, written before the run is completed, so a
        // completed run has both entries.
        await entry(
          `Refreshed Involve conversions for ${input.cohort} (${result.ingested} rows pulled)`,
          { before, after, result },
        );
        return { status: 'completed', result, before, after };
      },
    );
  }

  // ---------------------------------------------------------------------------
  // Refresh these conversion IDs: an audited Involve re-read by ID (#5211)
  // ---------------------------------------------------------------------------

  /**
   * #5211: page 22's "Refresh these conversion IDs". Head office only, then
   * the reconciliation switch, then the IDs, in the month Apply's order. It
   * reads nothing from Involve: it saves the preview the apply must name.
   */
  async previewInvolveRereadIds(
    input: { conversion_ids: string[] },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    assertInvolveReconciliationEnabled();
    const ids = involveRereadIds(input.conversion_ids);
    const params = { conversion_ids: ids };
    return this.savePreview('involve.reread_ids', actor, params, params, {
      partner: 'involve' as const,
      conversion_ids: ids,
      count: ids.length,
      note: [
        'Apply asks Involve for each ID again, one at a time, and stores what it reports through the ingest, as the single-ID re-read does: statuses only move forward.',
        'An ID Involve does not hold is reported on its own row.',
      ].join(' '),
    });
  }

  /**
   * #5211: reads each ID again from Involve with the admin's reason and
   * request id, through runApply: the same request id replays the first
   * answer and never reads twice, and the same id for other IDs is refused.
   * Head office, the switch and the IDs are checked before anything is
   * written. Each ID's result is its own row. Two Platform activity entries
   * (founder, 4 Nov 2026): one before the first Involve call names the
   * actor, the reason and every ID; one when the batch finishes records each
   * ID's outcome, our status before and after, like the month Apply's entry.
   * A batch that stops or fails before its finish entry keeps only its start
   * entry, and a replay writes neither.
   */
  async applyInvolveRereadIds(
    input: ConfirmFields & { conversion_ids: string[] },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    assertInvolveReconciliationEnabled();
    const ids = involveRereadIds(input.conversion_ids);
    const params = { conversion_ids: ids };
    // #5211 review M1: a batch whose server stopped part-way keeps its run
    // `running`; runApply ends it once its lock's stale time is past, so the
    // same request id answers "failed earlier" instead of "still running".
    // The same IDs in any order are the same target, and partner refresh's
    // ID batch of the same IDs too (#5862 R-L4).
    const lockKey = partnerRereadLockKey('involve', { conversion_ids: ids });
    return this.runApply(
      {
        operation: 'involve.reread_ids',
        lockKey,
        params,
        actor,
        input,
        requirePreview: () =>
          this.requirePreview(
            'involve.reread_ids',
            actor,
            params,
            input.preview_token,
          ),
      },
      async () => {
        // Both of this batch's Platform activity entries name the actor, the
        // request id, the reason and every ID. Every ID is in subject_ids,
        // so a search by any one of them finds both entries.
        const entry = {
          actor_type: 'admin' as const,
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'conversion.partner_refresh',
          entity_type: 'conversion_ids',
          entity_id: ids[0],
        };
        const trail = {
          idempotency_key: input.idempotency_key,
          reason: String(input.reason).trim(),
          conversion_ids: ids,
          subject_ids: ids,
        };
        const noun = ids.length === 1 ? 'ID' : 'IDs';
        // #5211 review M1: the start entry is written before the first
        // Involve call, so no ID is read without one, and each ID's outcome
        // is recorded on this run as it lands (rereadInvolveIds).
        await this.adminActivity.append({
          ...entry,
          summary: `Reading ${ids.length} Involve conversion ${noun} again`,
          metadata: trail,
        });
        const results = await this.rereadInvolveIds(ids, input.idempotency_key);
        const result = {
          results,
          read: results.filter((row) => row.ok).length,
        };
        const before = Object.fromEntries(
          results.map((row) => [row.conversion_id, row.before]),
        );
        const after = Object.fromEntries(
          results.map((row) => [row.conversion_id, row.after]),
        );
        // #5211 (founder, 4 Nov 2026): the finish entry records each ID's
        // outcome as the month Apply's entry does, with what the run keeps:
        // our status before and after per ID, and the rows and `read`. It is
        // written before the run is completed, so a completed run has both
        // entries. If it cannot be written, the run is failed and the answer
        // is that error, as for the month Apply's entry: every ID was read,
        // its row is on the run, and the page says some may have been read.
        await this.adminActivity.append({
          ...entry,
          summary: `Read ${result.read} of ${ids.length} Involve conversion ${noun} again`,
          metadata: { ...trail, before, after, result },
        });
        return { status: 'completed', result, before, after };
      },
    );
  }

  /**
   * #5211: the one Involve re-read by ID, shared by the IDs box's apply and
   * partner refresh's ID batch. One ID at a time, in order, through the
   * per-ID re-read (`JobService.syncConversionByConversionId`, which stores
   * what Involve reports through the ingest). Each caller checks head office
   * and the reconciliation switch before anything is written. An ID Involve
   * does not hold, an ID no stored row can match (partner refresh takes any
   * text up to 120 characters), or a failure reading Involve or storing its
   * row, is that ID's own row: the other IDs still run, and the batch never
   * answers 500 for one ID.
   *
   * Review L3: each row says what happened, from our stored status read just
   * before and just after the ID. Review M1: each row is pushed onto the run
   * (`progress`) as it lands, so a batch that stops part-way still says how
   * far it got. If our database cannot read a stored status, or cannot record
   * a row on the run, the batch stops there and its run is failed (round 2
   * review Low 1).
   */
  private async rereadInvolveIds(
    ids: readonly string[],
    idempotencyKey: string,
  ): Promise<InvolveIdReread[]> {
    const results: InvolveIdReread[] = [];
    for (const conversionId of ids) {
      const before = await this.involveStatusOf(conversionId);
      let failure: 'not_found' | 'read_failed' | null = null;
      try {
        await this.jobService.syncConversionByConversionId(conversionId);
      } catch (error) {
        failure = involveRereadFailure(error);
        this.logger.warn(
          `involve_id_reread_failed conversion_id=${conversionId} reason=${failure} error=${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`,
        );
      }
      const after = await this.involveStatusOf(conversionId);
      const row = involveRereadRow(conversionId, before, after, failure);
      await this.operationModel
        .updateOne({ idempotency_key: idempotencyKey } as never, {
          $push: { progress: row },
        })
        .exec();
      results.push(row);
    }
    return results;
  }

  /**
   * #5211 review L3: our stored status for one Involve ID, or null when we
   * hold no row. Reads the status only: no member, amount or link data.
   *
   * Round 2 review Low 1: `conversion_id` is a Number, so only an ID of digits
   * that is a safe integer can name a stored row of its own. Any other ID is
   * null without a read: Number() makes text NaN, which Mongoose refuses with
   * a CastError that would stop the batch, or another ID ('1e3' is 1000, and
   * digits past the safe range round). A read that fails still throws.
   */
  private async involveStatusOf(conversionId: string): Promise<string | null> {
    const numericId = Number(conversionId);
    if (!/^\d+$/.test(conversionId) || !Number.isSafeInteger(numericId)) {
      return null;
    }
    const row = (await this.conversionModel
      .findOne(
        {
          conversion_id: numericId,
          // Involve rows only; legacy Involve rows have no `source`.
          source: mongoose.trusted({ $in: ['involve', null] }),
        } as never,
        { conversion_status: 1, _id: 0 },
      )
      .lean()
      .exec()) as { conversion_status?: unknown } | null;
    return row ? String(row.conversion_status ?? '') : null;
  }

  /**
   * #4955 — generalised partner refresh preview. Involve reuses the Involve
   * cohort re-read; other networks get a local cohort plan (apply pulls the
   * month via existing JobService sync helpers). ID-batch is Involve-only
   * until JobService exposes per-id sync for the others (no withdraw edits).
   */
  async previewPartnerRefresh(
    input: {
      partner: PartnerRefreshPartner;
      cohort?: string;
      offer_id?: number;
      conversion_ids?: string[];
    },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    const mode = this.partnerRefreshMode(input);
    if (mode.kind === 'ids') {
      if (input.partner !== 'involve') {
        throw new BadRequestException(
          'Per-conversion-id refresh is Involve-only until other partners gain a single-record sync.',
        );
      }
      const ids = mode.conversion_ids;
      const summary = {
        partner: input.partner,
        mode: 'conversion_ids' as const,
        conversion_ids: ids,
        count: ids.length,
        apply_enabled: isAdminPartnerRefreshApplyEnabled(),
        note: 'Apply will call Involve sync for each id when ADMIN_PARTNER_REFRESH_APPLY_ENABLED=1.',
      };
      return this.savePreview(
        'partner.refresh',
        actor,
        {
          partner: input.partner,
          conversion_ids: ids,
        },
        { partner: input.partner, conversion_ids: ids },
        summary,
      );
    }

    const range = this.cohortRange(mode.cohort);
    if (input.partner === 'involve') {
      const [read, cohortBefore] = await Promise.all([
        this.jobService.previewInvolveCohortReRead(mode.cohort, {
          maxPages: REFRESH_PREVIEW_MAX_PAGES,
        }),
        this.cohortStats(mode.cohort),
      ]);
      const rows =
        mode.offer_id === undefined
          ? read.rows
          : read.rows.filter(
              (entry) => Number(entry.row.offer_id) === mode.offer_id,
            );
      const diff = this.summarizeCohortPreview(rows);
      const summary = {
        partner: 'involve' as const,
        mode: 'cohort' as const,
        cohort: mode.cohort,
        offer_id: mode.offer_id ?? null,
        range,
        cohort_before: cohortBefore,
        ...diff,
        in_lookback: read.cohortInLookback,
        pages_read: read.pagesRead,
        truncated: read.truncated === 'page_cap',
        apply_enabled: isAdminPartnerRefreshApplyEnabled(),
        note: [
          'Statuses only move forward.',
          mode.offer_id !== undefined
            ? `Preview filtered to offer_id=${mode.offer_id}; apply still re-reads the whole Involve month.`
            : 'Apply re-reads the whole Involve month.',
          'Apply requires ADMIN_PARTNER_REFRESH_APPLY_ENABLED=1.',
        ].join(' '),
      };
      return this.savePreview(
        'partner.refresh',
        actor,
        {
          partner: 'involve',
          cohort: mode.cohort,
          offer_id: mode.offer_id ?? null,
        },
        {
          partner: 'involve',
          cohort: mode.cohort,
          offer_id: mode.offer_id ?? null,
          transitions: diff.transitions,
        },
        summary,
      );
    }

    if (input.partner === 'impact') {
      throw new BadRequestException(
        'Impact admin refresh needs a public single-month JobService entry; use the nightly re-read for now.',
      );
    }

    const cohortBefore = await this.cohortStatsForSource(
      mode.cohort,
      input.partner,
      mode.offer_id,
    );
    const summary = {
      partner: input.partner,
      mode: 'cohort' as const,
      cohort: mode.cohort,
      offer_id: mode.offer_id ?? null,
      range,
      cohort_before: cohortBefore,
      apply_enabled: isAdminPartnerRefreshApplyEnabled(),
      note: [
        `Apply will pull ${input.partner} rows for ${mode.cohort} via JobService when ADMIN_PARTNER_REFRESH_APPLY_ENABLED=1.`,
        mode.offer_id !== undefined
          ? `offer_id=${mode.offer_id} is recorded for the operator; the partner pull is still the whole month.`
          : 'Whole-month partner pull.',
      ].join(' '),
    };
    return this.savePreview(
      'partner.refresh',
      actor,
      {
        partner: input.partner,
        cohort: mode.cohort,
        offer_id: mode.offer_id ?? null,
      },
      {
        partner: input.partner,
        cohort: mode.cohort,
        offer_id: mode.offer_id ?? null,
      },
      summary,
    );
  }

  async applyPartnerRefresh(
    input: {
      partner: PartnerRefreshPartner;
      cohort?: string;
      offer_id?: number;
      conversion_ids?: string[];
    } & {
      reason: string;
      confirm: true;
      preview_token: string;
      idempotency_key: string;
    },
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    this.assertHq(access);
    if (!isAdminPartnerRefreshApplyEnabled()) {
      throw new ForbiddenException(
        'Partner refresh apply is switched off (ADMIN_PARTNER_REFRESH_APPLY_ENABLED is not 1).',
      );
    }
    // #5211 (founder, 2 Nov 2026): one switch stops every partner re-read,
    // every mode of this one too, before anything is written.
    assertInvolveReconciliationEnabled();
    const mode = this.partnerRefreshMode(input);
    const params =
      mode.kind === 'ids'
        ? { partner: input.partner, conversion_ids: mode.conversion_ids }
        : {
            partner: input.partner,
            cohort: mode.cohort,
            offer_id: mode.offer_id ?? null,
          };
    // #5211 M1: head office, both switches and the mode are checked before
    // runApply, which ends a cut run once its lock's 90 minutes are past.
    // #5862 R-L4: the month Apply's and the IDs box's lock for the same
    // partner target, so two routes never re-read it at once.
    const lockKey = partnerRereadLockKey(
      input.partner,
      mode.kind === 'ids'
        ? { conversion_ids: mode.conversion_ids }
        : { cohort: mode.cohort },
    );
    // Every entry of one run names the actor, its request id and the trimmed
    // reason the run stores. #5211 M1: in every mode the start entry is
    // written before the partner is read, and the finish entry after.
    const trail = {
      idempotency_key: input.idempotency_key,
      reason: String(input.reason).trim(),
    };

    return this.runApply(
      {
        operation: 'partner.refresh',
        lockKey,
        params,
        actor,
        input,
        requirePreview: () =>
          this.requirePreview(
            'partner.refresh',
            actor,
            params,
            input.preview_token,
          ),
      },
      async () => {
        if (mode.kind === 'ids') {
          if (input.partner !== 'involve') {
            throw new BadRequestException(
              'Per-conversion-id refresh is Involve-only.',
            );
          }
          const ids = mode.conversion_ids;
          // Every ID is in subject_ids, so a search by any one of them finds
          // both entries, as for the IDs box.
          const idsEntry = this.partnerRefreshEntry(
            actor,
            { entity_type: 'conversion_ids', entity_id: ids[0] ?? 'batch' },
            { ...trail, conversion_ids: ids, subject_ids: ids },
          );
          await idsEntry(
            `Partner refresh (Involve ids): started for ${ids.length} ${ids.length === 1 ? 'ID' : 'IDs'}`,
          );
          // #5211: the IDs box's loop, so each ID's result is its own row.
          const results = await this.rereadInvolveIds(
            ids,
            input.idempotency_key,
          );
          const result = {
            partner: 'involve' as const,
            mode: 'conversion_ids' as const,
            results,
            synced: results.filter((r) => r.ok).length,
          };
          await idsEntry(
            `Partner refresh (Involve ids): ${result.synced}/${results.length} synced`,
            { result },
          );
          return { status: 'completed', result, before: {}, after: {} };
        }

        const entry = this.partnerRefreshEntry(
          actor,
          {
            entity_type: 'conversion_cohort',
            entity_id: `${input.partner}:${mode.cohort}`,
          },
          { ...trail, cohort: mode.cohort, offer_id: mode.offer_id ?? null },
        );

        if (input.partner === 'involve') {
          await entry(`Partner refresh (Involve ${mode.cohort}): started`);
          const before = { cohort: await this.cohortStats(mode.cohort) };
          const run = await this.jobService.reconcileInvolveHistoricalCohorts({
            cohorts: [mode.cohort],
            reReadOpenTakeBack: true,
          });
          const month = run.cohorts.find(
            (entry) => entry.cohort === mode.cohort,
          );
          const after = { cohort: await this.cohortStats(mode.cohort) };
          const result = {
            partner: 'involve' as const,
            mode: 'cohort' as const,
            cohort: mode.cohort,
            offer_id: mode.offer_id ?? null,
            ingested: month?.ingested ?? 0,
            skipped_final: month?.skippedFinal ?? 0,
            skipped_backwards: month?.skippedBackwards ?? 0,
          };
          await entry(
            `Partner refresh (Involve ${mode.cohort}): ${result.ingested} rows pulled`,
            { before, after, result },
          );
          return { status: 'completed', result, before, after };
        }

        if (input.partner === 'impact') {
          throw new BadRequestException(
            'Impact admin refresh apply is not available yet.',
          );
        }

        const range = this.cohortRange(mode.cohort);
        await entry(
          `Partner refresh (${input.partner} ${mode.cohort}): started`,
        );
        const before = {
          cohort: await this.cohortStatsForSource(
            mode.cohort,
            input.partner,
            mode.offer_id,
          ),
        };
        if (input.partner === 'optimise') {
          await this.jobService.syncOptimiseConversions(
            range.start_date,
            range.end_date,
          );
        } else {
          await this.jobService.syncAccesstradeConversions(
            range.start_date,
            range.end_date,
          );
        }
        const after = {
          cohort: await this.cohortStatsForSource(
            mode.cohort,
            input.partner,
            mode.offer_id,
          ),
        };
        const result = {
          partner: input.partner,
          mode: 'cohort' as const,
          cohort: mode.cohort,
          offer_id: mode.offer_id ?? null,
          range,
        };
        await entry(`Partner refresh (${input.partner} ${mode.cohort})`, {
          before,
          after,
          result,
        });
        return { status: 'completed', result, before, after };
      },
    );
  }

  /**
   * #5211 M1: writes one Platform activity entry of a month Apply or partner
   * refresh run, a start entry or its finish entry. Both entries of a run
   * share the action, the entity and `trail` (the request id, the trimmed
   * reason and what the run reads); the finish entry adds its outcome.
   */
  private partnerRefreshEntry(
    actor: AdminActor,
    entity: { entity_type: string; entity_id: string },
    trail: Record<string, unknown>,
  ) {
    return (summary: string, outcome: Record<string, unknown> = {}) =>
      this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'conversion.partner_refresh',
        ...entity,
        summary,
        metadata: { ...trail, ...outcome },
      });
  }

  private partnerRefreshMode(input: {
    cohort?: string;
    offer_id?: number;
    conversion_ids?: string[];
  }):
    | { kind: 'cohort'; cohort: string; offer_id?: number }
    | { kind: 'ids'; conversion_ids: string[] } {
    const ids = (input.conversion_ids ?? [])
      .map((id) => id.trim())
      .filter(Boolean);
    const hasIds = ids.length > 0;
    const hasCohort =
      typeof input.cohort === 'string' && input.cohort.length > 0;
    if (hasIds === hasCohort) {
      throw new BadRequestException(
        'Send either cohort (month mode) or conversion_ids (ID batch), not both or neither.',
      );
    }
    if (hasIds) {
      if (ids.length > 50) {
        throw new BadRequestException('conversion_ids is capped at 50.');
      }
      return { kind: 'ids', conversion_ids: [...new Set(ids)] };
    }
    return {
      kind: 'cohort',
      cohort: input.cohort as string,
      offer_id: input.offer_id,
    };
  }

  private async cohortStatsForSource(
    cohort: string,
    source: string,
    offerId?: number,
  ): Promise<{ count: number }> {
    const range = this.cohortRange(cohort);
    const match: Record<string, unknown> = {
      source,
      datetime_conversion: mongoose.trusted({
        $gte: new Date(`${range.start_date}T00:00:00.000Z`),
        $lte: new Date(`${range.end_date}T23:59:59.999Z`),
      }),
    };
    if (offerId !== undefined) match.offer_id = offerId;
    const count = await this.conversionModel.countDocuments(match).exec();
    return { count };
  }

  // ---------------------------------------------------------------------------
  // Shared machinery
  // ---------------------------------------------------------------------------

  private assertHq(access: AdminGeoAccess) {
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY);
    }
  }

  /**
   * Both collections set `autoIndex: false` (an API deploy never builds
   * indexes). The first preview or apply creates the schema's indexes: the
   * unique idempotency key, the unique running lock and the preview TTL. Until
   * that has succeeded nothing is written, so no apply can run unfenced. The
   * same ready-fence as the tracking-liveness runs and quest media commands.
   */
  private async ensureIndexReady(): Promise<void> {
    if (!this.indexSetup) {
      this.indexSetupError = undefined;
      this.indexSetup = Promise.all([
        this.operationModel.createIndexes(),
        this.previewModel.createIndexes(),
      ]).then(
        () => undefined,
        (error: unknown) => {
          this.indexSetupError = error;
          this.logger.error(
            `admin_money_operations_index_setup_failed reason=${error instanceof Error ? error.message : String(error)}`,
          );
        },
      );
    }
    const attempt = this.indexSetup;
    await attempt;
    if (this.indexSetupError) {
      if (this.indexSetup === attempt) this.indexSetup = undefined;
      throw new ServiceUnavailableException(
        'Money operations are temporarily unavailable. Nothing was written.',
      );
    }
  }

  private adjudicationEnabled(): boolean {
    return isMyCashbackAdjudicationEnabled();
  }

  private cohortRange(cohort: string) {
    let range: { start_date: string; end_date: string };
    try {
      range = involveCohortRange(cohort);
    } catch {
      throw new BadRequestException('cohort must be a month, YYYY-MM.');
    }
    const now = new Date();
    const current = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    if (cohort > current) {
      throw new BadRequestException('cohort cannot be a future month.');
    }
    return range;
  }

  /** #5185: `clicks` also reads when each link was clicked (include_review). */
  private evidenceLookups(clicks: boolean) {
    return collectionQuarantineEvidenceLookups(
      {
        deeplinks: this.deeplinkModel
          .collection as unknown as QuarantineEvidenceCollection,
        offers: this.offerModel
          .collection as unknown as QuarantineEvidenceCollection,
      },
      { clicks },
    );
  }

  private async loadConversion(conversionId: string) {
    if (!conversionId) {
      throw new BadRequestException('conversion_id is required.');
    }
    const row = (await this.conversionModel
      .findOne({ conversion_id: conversionId } as never)
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
    if (!row) throw new NotFoundException('That conversion does not exist.');
    return row;
  }

  /** Everything a release or a keep depends on; re-checked on apply. */
  private heldState(row: Record<string, unknown>) {
    const raw = rawOf(row);
    return {
      conversion_status: row.conversion_status ?? null,
      flag_reason: row.flag_reason ?? null,
      ingest_fx_pending: row.ingest_fx_pending === true,
      hold_released_at: holdReleaseOf(row)?.at.toISOString() ?? null,
      release_refused_reason: raw.release_refused_reason ?? null,
      original_conversion_status: raw.original_conversion_status ?? null,
      payout: decimalText(row.payout),
      currency: row.currency ?? null,
    };
  }

  /**
   * Null when the reviewed-release path would act on this row; otherwise the
   * refusal it would give, checked in its own order. `fx_pending` (#3097) is a
   * held row stored without a USD rate: its amounts are not ledger money yet.
   */
  private heldReleaseRefusal(
    row: Record<string, unknown>,
  ): HeldReleaseRefusal | null {
    const raw = rawOf(row);
    const original = raw.original_conversion_status;
    // The release receipt, not `raw.released_at`: a postback can write `raw`.
    // #5185 review round 1 (L2): any `hold_release`, readable or not, as the
    // release path refuses it and its write's guard reads it, so the screen
    // never offers a Release that answers already_released on every press.
    if (hasHoldReleaseField(row)) return 'already_released';
    if (row.conversion_status !== QUARANTINED) return 'not_quarantined';
    if (row.ingest_fx_pending === true) return 'fx_pending';
    if (!isReleasableQuarantineReason(row.flag_reason)) {
      return 'wrong_flag_reason';
    }
    if (typeof original !== 'string' || original.trim() === '') {
      return 'original_status_missing';
    }
    if (!isReleasableOriginalConversionStatus(original)) {
      return 'original_status_not_releasable';
    }
    // The release's own integrity guard, in its order (#3484 S1 review L6). A
    // forged referral-bonus or quest name is refused whatever the reason.
    const restored = applyPostbackIntegrityQuarantine({
      ...row,
      conversion_status: original,
      flag_reason: undefined,
    });
    if (restored.conversion_status === QUARANTINED) return 'integrity_hold';
    // A reviewed release was refused before (#1874 leftover 10). The
    // conversion table offers no second try; neither does this screen.
    if (raw.release_refused_reason !== undefined) return 'refused_earlier';
    return null;
  }

  /**
   * Null when Keep would act on this row; otherwise why not (#5218): a hold
   * that is no longer open, even when it was kept. On a kept open hold a Keep
   * changes only the note (`changeKeepNote`, founder option B). Kept is
   * `isHoldKept` (hold-keep-record.ts): the Keep record, which no partner
   * write touches, or the stamp a Keep left in `raw` before #5218, of any
   * value. The first Keep's own write (`NOT_KEPT_FILTER`) and the list's
   * `kept` (`holdKeepOf`) read the same test.
   */
  private heldKeepRefusal(
    row: Record<string, unknown>,
  ): HeldKeepRefusal | null {
    if (!isOpenHeldRow(row)) return 'not_an_open_hold';
    return null;
  }

  /**
   * A Keep on a row already kept (#5218 round 3, founder option B, 6 Nov
   * 2026): it changes only the note. In order: the same note as the current
   * one, after trimming, is refused as `already_kept` and writes nothing; a
   * row kept since a preview that showed it unkept is `kept_since_preview`,
   * and a note that changed since the admin's preview is `note_changed`, so
   * no change lands on a note the admin did not see; otherwise
   * `recordQuarantineKeepNote` sets the change on the version it read, with
   * its own audit entry in the same transaction. A miss there is
   * `not_an_open_hold` when the hold closed meanwhile, else `note_changed`.
   * A `hold_keep` that is not an object (a manual database edit) always
   * misses, so it answers `note_changed` every time.
   * Nothing else moves: the first Keep, the status, the money and `raw`.
   */
  private async changeKeepNote(
    row: Record<string, unknown>,
    conversionId: string,
    input: ConfirmFields,
    actor: AdminActor,
    preview: { summary?: unknown },
    before: Record<string, unknown>,
  ): Promise<ApplyOutcome> {
    const current = currentKeepNote(row) ?? '';
    const note = String(input.reason ?? '').trim();
    if (note === current.trim()) {
      return {
        status: 'refused',
        result: { kept: false, reason: 'already_kept' },
        before,
      };
    }
    const seen = previewedKeepOf(preview);
    // #5218 round 3 delta (L2): the preview showed the row not kept, so the
    // admin typed a reason for a first Keep; someone kept it since.
    if (!seen.noteOnly) {
      return {
        status: 'refused',
        result: { kept: false, reason: 'kept_since_preview' },
        before,
      };
    }
    if ((seen.note ?? '').trim() !== current.trim()) {
      return {
        status: 'refused',
        result: { kept: false, reason: 'note_changed' },
        before,
      };
    }
    const by = actor.label || actor.id;
    const version = keepNoteVersion(row);
    const legacy = legacyHoldKeepOf(row);
    const noteBefore = { ...before, keep_note: current };
    const noteAfter = { ...before, keep_note: note, keep_note_by: by };
    const changed = await this.inTransaction(async (session) => {
      const matched = await this.conversionIngest.recordQuarantineKeepNote(
        conversionId,
        { by, note, now: new Date(), version, legacy },
        session,
      );
      if (!matched) return false;
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'conversion.quarantine_keep_note',
          entity_type: 'conversion',
          entity_id: conversionId,
          summary: `Changed the note on held conversion ${conversionId}; it stays on hold`,
          metadata: {
            idempotency_key: input.idempotency_key,
            reason: note,
            before_note: current,
            after_note: note,
            version: version + 1,
            before: noteBefore,
            after: noteAfter,
          },
        },
        session,
      );
      return true;
    });
    if (!changed) {
      // The write matched nothing: the hold closed meanwhile (a release from
      // the conversion table takes no held lock), or another note change
      // moved the version. Read the row again to say which (#5218 round 3
      // delta, L2).
      const fresh = await this.loadConversion(conversionId);
      return {
        status: 'refused',
        result: {
          kept: false,
          reason: isOpenHeldRow(fresh) ? 'note_changed' : 'not_an_open_hold',
        },
        before,
      };
    }
    return {
      status: 'completed',
      result: { kept: true, note_updated: true, conversion_id: conversionId },
      before: noteBefore,
      after: noteAfter,
    };
  }

  /** #5185: a call's Review facts start from its one username read. */
  private async heldReviewLoad(
    rows: Record<string, unknown>[],
  ): Promise<HeldReviewLoad> {
    return {
      usernames: await this.heldUsernames(rows),
      shops: new Map(),
      shopFailure: null,
    };
  }

  /**
   * #5185: the usernames of the members `rows` name, keyed by member id, from
   * ONE read that asks for the username only (D3, #4348): never an email or
   * a phone. A failed read (#5696 review L1) gives no usernames, so every
   * row's name is null and keeps its user ID (D3's ID-alone fallback); one
   * line is logged with the number of members and no member, and the list or
   * preview still answers.
   */
  private async heldUsernames(
    rows: Record<string, unknown>[],
  ): Promise<Map<string, unknown>> {
    const ids = [
      ...new Set(
        rows
          .map((row) => heldMemberId(row))
          .filter((id): id is string => id !== null),
      ),
    ];
    const usernames = new Map<string, unknown>();
    if (ids.length === 0) return usernames;
    let users: Array<{ _id: unknown; username?: unknown }>;
    try {
      users = (await this.userModel
        .find({ _id: mongoose.trusted({ $in: ids }) } as never)
        .select('username')
        .lean()
        .exec()) as unknown as Array<{ _id: unknown; username?: unknown }>;
    } catch (error) {
      this.logger.warn(
        `held_member_name_read_failed members=${ids.length} error=${logErrorText(error)}`,
      );
      return usernames;
    }
    for (const user of users) {
      usernames.set(String(user._id).toLowerCase(), user.username);
    }
    return usernames;
  }

  /**
   * #5185: the Review panel's facts for a held row (include_review). The
   * member is the one the click proof reads; the name is D3's. The click
   * proof counts the clicks in the 30 days up to the order (board 1B) on the
   * member's links, split by the hold's own shop rule (heldShop), never by
   * the bucket's offer-id test. The window ends at the earlier of the order
   * time and the row's first ingest (`clickWindowEndOf`). A shop that could
   * not be read empties this row's click proof (null), so one row cannot
   * fail page 17's list or the preview Release and Keep need (#5370 review);
   * the call logs it once (`logHeldShopFailure`). None of it is in
   * `heldState`, so Keep acts on the same state as before; a preview whose
   * proof was emptied this way refuses Release (`isClickProofUnread`,
   * founder decision 7 Nov 2026). A preview without include_review runs this
   * too, on links read without click times: only that refusal is used.
   */
  private async heldReview(
    row: Record<string, unknown>,
    read: QuarantineEvidence,
    load: HeldReviewLoad,
  ): Promise<HeldReview> {
    const memberId = heldMemberId(row);
    const memberName = adminV2MemberName(
      memberId === null ? undefined : load.usernames.get(memberId),
    );
    if (read.links === null) return { memberId, memberName, clickProof: null };
    const shop =
      memberId === null ? NO_SHOP : await this.heldShop(row, memberId, load);
    if (shop === null) return { memberId, memberName, clickProof: null };
    const windowEnd = clickWindowEndOf(row);
    const counts =
      windowEnd === null
        ? null
        : countQuarantineClicks(
            read.links,
            (link) => shop.linkIds.has(link.id),
            new Date(windowEnd.getTime() - CLICK_PROOF_WINDOW_MS),
            windowEnd,
          );
    return {
      memberId,
      memberName,
      clickProof: {
        window_days: CLICK_PROOF_WINDOW_DAYS,
        this_shop_clicks: counts === null ? null : counts.this_shop_clicks,
        other_clicks: counts === null ? null : counts.other_clicks,
        first_link_at: shop.firstLinkAt,
      },
    };
  }

  /**
   * #5185: the member's links the hold accepts for this order's shop, and the
   * hold's first link, from the ingest's own rule (`issuedMintIds`,
   * `earliestIssuedMintAt`: the network's link sources, the order's offer and
   * merchant, and an Involve card's relinked identity) for the order's
   * network (none reads as Involve, the schema's default). Read once per
   * member and shop within one call. Null when the shop was not read: its
   * read failed, or an earlier shop read in this call did, so no new shop is
   * read after one failure (#5696 review L4); a shop read before it still
   * answers. Each such row is counted on `load.shopFailure`.
   */
  private async heldShop(
    row: Record<string, unknown>,
    memberId: string,
    load: HeldReviewLoad,
  ): Promise<HeldShop | null> {
    const target = heldShopTarget(row, memberId);
    if (target === null) return NO_SHOP;
    let read = load.shops.get(target.key);
    if (!read && load.shopFailure !== null) {
      load.shopFailure.rows += 1;
      return null;
    }
    try {
      if (!read) {
        read = readHeldShop(this.conversionIngest, target);
        load.shops.set(target.key, read);
      }
      return await read;
    } catch (error) {
      load.shopFailure ??= {
        conversionId: String(row.conversion_id ?? ''),
        error,
        rows: 0,
      };
      load.shopFailure.rows += 1;
      return null;
    }
  }

  /**
   * #5185: one line per call for its failed shop read (#5696 review L4): the
   * first row it emptied, by conversion id only (the member stays out of the
   * log), how many rows it emptied in all, and the error.
   */
  private logHeldShopFailure(load: HeldReviewLoad): void {
    const failure = load.shopFailure;
    if (failure === null) return;
    this.logger.warn(
      `held_click_proof_read_failed conversion_id=${failure.conversionId} rows=${failure.rows} error=${logErrorText(failure.error)}`,
    );
  }

  /**
   * `clickProofUnread` (the preview only, #5185 founder decision): its read
   * of the row's click proof failed, so Release is off as
   * `click_proof_unread` unless the row's own refusal comes first.
   */
  private heldRowView(
    row: Record<string, unknown>,
    evidence: QuarantineEvidenceBucket,
    review: HeldReview | null,
    clickProofUnread = false,
  ) {
    const raw = rawOf(row);
    const original = raw.original_conversion_status;
    const openHold = isOpenHeldRow(row);
    const refusal: HeldReleaseRefusal | typeof CLICK_PROOF_UNREAD | null =
      this.heldReleaseRefusal(row) ??
      (clickProofUnread ? CLICK_PROOF_UNREAD : null);
    const releasable = refusal === null;
    return {
      conversion_id: row.conversion_id ?? null,
      offer_id: row.offer_id ?? null,
      offer_name: row.offer_name ?? null,
      member_ref: maskQuarantineRef(row.user_id ?? row._id),
      // #5185, D3 (#4348), only on request (include_review): the member in
      // full for the redesign's member cell (the conversion lists show the
      // same ID to the same admins), and their username, trimmed, or null.
      // `member_ref` stays masked for the classic panel.
      ...(review
        ? { user_id: review.memberId, memberName: review.memberName }
        : {}),
      market: row.market ?? null,
      payout: decimalText(row.payout),
      currency: row.currency ?? null,
      conversion_status: row.conversion_status ?? null,
      flag_reason: row.flag_reason ?? null,
      awaiting_fx: row.ingest_fx_pending === true,
      held_since: row.createdAt ?? null,
      // #5185: the order date the partner sent. An Involve postback's time has
      // no zone; ingest read it in the API server's zone.
      ordered_at: row.datetime_conversion ?? null,
      // #5185: the order's network (null means Involve, the schema's default).
      source: row.source ?? null,
      evidence,
      // #5185: board 1B's click proof (include_review); null when the row
      // names no member, or when a read of its shop failed (user_id set).
      ...(review ? { click_proof: review.clickProof } : {}),
      open_hold: openHold,
      original_conversion_status: original ?? null,
      release: {
        possible: releasable,
        restores_to: releasable ? original : null,
        // Why not, when not: named so the operator is not left guessing.
        refusal,
      },
      release_refused_reason: raw.release_refused_reason ?? null,
      // #5218: the Keep record, or the stamp a Keep left in `raw` before it.
      kept: holdKeepOf(row),
      // #4955 — rule metadata for SEC-9 reasons; null for other holds.
      rule: heldConversionRuleFor(row.flag_reason),
    };
  }

  private async observeContest(accountId: string, userId?: string) {
    const observation = await observeMyCashbackAccount(
      {
        users: this.userModel,
        accounts: this.myCashbackModel,
        withdraws: this.withdrawModel,
      } as unknown as MyCashbackObservationModels,
      accountId,
    );
    if (!observation.account) {
      throw new NotFoundException('That MyCashback account does not exist.');
    }
    const ids = [
      ...new Set(
        [
          ...observation.contactClaimantUserIds,
          ...observation.settledOwnerUserIds,
          observation.ownerUserId,
          userId,
        ].filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ].sort();
    const users = (await this.userModel
      .find({
        _id: mongoose.trusted({ $in: ids.map((id) => new Types.ObjectId(id)) }),
      })
      .select({
        _id: 1,
        mobile: 1,
        email: 1,
        verified_phone_e164: 1,
        createdAt: 1,
        disabled: 1,
        mycashback_linked_ids: 1,
        // #4786: the preview and Link refuse an erased member, and one who
        // asked for deletion (MYCASHBACK_LINK_SUBJECT_PROJECTION).
        anonymized_at: 1,
        deletion_requested_at: 1,
      })
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
    const byId = new Map(users.map((user) => [String(user._id), user]));
    const accountKey = String(observation.account._id);

    const claimants = ids.map((id) => {
      const user = byId.get(id);
      const links = ((user?.mycashback_linked_ids as unknown[]) ?? []).map(
        String,
      );
      const settled = observation.settledGroups.filter(
        (group) => group.userId === id,
      );
      return {
        user_id: id,
        exists: Boolean(user),
        mobile: maskTail(
          (user?.mobile ?? user?.verified_phone_e164) as string | undefined,
        ),
        email: maskEmail(user?.email),
        joined_at: user?.createdAt ?? null,
        disabled: user?.disabled === true,
        matches_account_contact:
          observation.contactClaimantUserIds.includes(id),
        holds_this_account: links.includes(accountKey),
        holds_other_links: links.some((link) => link !== accountKey),
        settled_withdrawals: settled.reduce(
          (acc, group) => acc + group.withdrawCount,
          0,
        ),
        settled_amount_by_currency: sumDecimalsByCurrency(
          settled.map((group) => ({
            amount: group.amountNet,
            currency: group.currency,
          })),
        ),
      };
    });

    return {
      observation,
      subject: userId ? (byId.get(userId) ?? null) : null,
      claimants,
    };
  }

  private adjudicationVerdict(
    userId: string,
    subject: Record<string, unknown>,
    observation: Awaited<ReturnType<typeof observeMyCashbackAccount>>,
  ) {
    return adjudicateMyCashbackLink({
      userId,
      accountId: String(observation.account?._id),
      userHasExistingLinks:
        ((subject.mycashback_linked_ids as unknown[]) ?? []).length > 0,
      accountOwnerUserId: observation.ownerUserId,
      settledOwnerUserIds: observation.settledOwnerUserIds,
      otherClaimantUserIds: observation.contactClaimantUserIds.filter(
        (id) => id !== userId,
      ),
      erasedUserIds: observation.erasedUserIds,
    });
  }

  private contestState(
    userId: string,
    subject: Record<string, unknown>,
    observation: Awaited<ReturnType<typeof observeMyCashbackAccount>>,
  ) {
    return {
      user_id: userId,
      user_links: ((subject.mycashback_linked_ids as unknown[]) ?? [])
        .map(String)
        .sort(),
      owner: observation.ownerUserId,
      settled: observation.settledOwnerUserIds,
      claimants: observation.contactClaimantUserIds,
      balance_thb: myCashbackThb(observation.account?.balance),
    };
  }

  private async cohortStats(cohort: string) {
    const raw = (await this.conversionModel
      .aggregate(
        buildCohortAggregationPipeline({ source: 'involve', cohort }) as never,
      )
      .exec()) as Record<string, unknown>[];
    const stats: CohortAuditStats[] = raw.map((doc) => ({
      cohort: String(doc._id),
      totalCount: Number(doc.totalCount ?? 0),
      pendingCount: Number(doc.pendingCount ?? 0),
      approvedCount: Number(doc.approvedCount ?? 0),
      paidCount: Number(doc.paidCount ?? 0),
      rejectedCount: Number(doc.rejectedCount ?? 0),
      quarantinedCount: Number(doc.quarantinedCount ?? 0),
      pendingPayoutThb: Number(doc.pendingPayoutThb ?? 0),
      newestUpdatedAt: doc.newestUpdatedAt
        ? new Date(doc.newestUpdatedAt as string)
        : null,
    }));
    const row = compileAuditSummary(stats).rows[0];
    if (!row) {
      return {
        total: 0,
        pending: 0,
        approved: 0,
        rejected: 0,
        held: 0,
        verdict: null,
      };
    }
    return {
      total: row.totalCount,
      pending: row.pendingCount,
      approved: row.approvedCount + row.paidCount,
      rejected: row.rejectedCount,
      held: row.quarantinedCount,
      verdict: row.verdict,
    };
  }

  /**
   * What the partner reports vs what we store, per conversion, for the rows
   * the re-read would pass on. Read-only. Partner spelling goes through the
   * postback normalizer and stored spelling through the read canonicaliser
   * (both fold paid to approved).
   *
   * #5211: a row we have never stored is counted in `new_rows`, and in
   * `new_rows_by_status` under the status Involve gives it, before our checks
   * (the ingest may still hold it), with its commission: the shape of
   * `transitions`, built by the same `countsWithPayout`. A row before the
   * floor month is skipped, never new.
   *
   * Round 2: its payout is read as the ingest reads it (`newRowMoney`, review
   * M1), and a never-stored ID read more than once is one row (review L1).
   * Stored rows keep their raw payouts, as before.
   */
  private summarizeCohortPreview(rows: readonly InvolveCohortPreviewRow[]) {
    const transitions = new Map<string, PreviewMoney[]>();
    const newByStatus = new Map<string, PreviewMoney[]>();
    // Review L1: one entry per never-stored ID. The later read replaces the
    // earlier one, unless it would move a final status back to an open one,
    // which the ingest refuses: then the earlier read stays. A row with no
    // usable ID is counted on its own.
    const newById = new Map<string, NewPreviewRow>();
    const newWithoutId: NewPreviewRow[] = [];
    let unchanged = 0;
    let heldRows = 0;
    let skippedBackwards = 0;
    let skippedFinal = 0;
    let skippedNeverStoredBeforeFloor = 0;
    const newlyApproved: PreviewMoney[] = [];
    const samples: Array<Record<string, unknown>> = [];

    for (const { row, storedStatus, decision } of rows) {
      if (decision === 'skip_never_stored_before_floor') {
        skippedNeverStoredBeforeFloor += 1;
        continue;
      }
      if (decision === 'skip_backwards') {
        skippedBackwards += 1;
        continue;
      }
      if (decision === 'skip_final_outside_lookback') {
        skippedFinal += 1;
        continue;
      }
      const id = String(row.conversion_id ?? '');
      const next = normalizeConversionStatus(
        typeof row.conversion_status === 'string'
          ? row.conversion_status
          : undefined,
      );
      if (storedStatus === undefined) {
        const read = { next, money: newRowMoney(row) };
        const key = conversionIdKey(row.conversion_id);
        const earlier = key === null ? undefined : newById.get(key);
        if (key === null) {
          newWithoutId.push(read);
        } else if (
          !earlier ||
          !movesFinalConversionStatusBackwards(earlier.next, next)
        ) {
          newById.set(key, read);
        }
        continue;
      }
      const money = { amount: row.payout, currency: row.currency };
      const current = canonicalConversionStatus(storedStatus);
      if (current === QUARANTINED) {
        heldRows += 1;
        continue;
      }
      if (current === next) {
        unchanged += 1;
        continue;
      }
      const key = `${current}→${next}`;
      groupMoney(transitions, key, money);
      if (next === 'approved') newlyApproved.push(money);
      if (samples.length < 50) {
        samples.push({
          conversion_id: id,
          from: current,
          to: next,
          payout: decimalText(row.payout),
          currency: row.currency ?? null,
        });
      }
    }
    const newRows = [...newById.values(), ...newWithoutId];
    for (const { next, money } of newRows) {
      groupMoney(newByStatus, next, money);
      if (next === 'approved') newlyApproved.push(money);
    }

    return {
      partner_rows: rows.length,
      unchanged,
      new_rows: newRows.length,
      new_rows_by_status: countsWithPayout(newByStatus),
      held_rows: heldRows,
      skipped_backwards: skippedBackwards,
      skipped_final: skippedFinal,
      skipped_never_stored_before_floor: skippedNeverStoredBeforeFloor,
      transitions: countsWithPayout(transitions),
      newly_approved: countAndPayout(newlyApproved),
      samples,
    };
  }

  private async savePreview(
    kind: AdminMoneyPreviewKind,
    actor: AdminActor,
    params: Record<string, unknown>,
    state: unknown,
    summary: Record<string, unknown>,
  ) {
    await this.ensureIndexReady();
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS);
    await this.previewModel.create({
      token,
      kind,
      actor_id: actor.id,
      params_key: canonical(params),
      state_hash: hashState(state),
      summary,
      expires_at: expiresAt,
    });
    return {
      preview_token: token,
      expires_at: expiresAt.toISOString(),
      summary,
    };
  }

  private async requirePreview(
    kind: AdminMoneyPreviewKind,
    actor: AdminActor,
    params: Record<string, unknown>,
    token: string,
  ) {
    const preview = (await this.previewModel
      .findOne({ token } as never)
      .lean()
      .exec()) as unknown as AdminMoneyOperationPreview | null;
    if (
      !preview ||
      preview.kind !== kind ||
      preview.actor_id !== actor.id ||
      preview.params_key !== canonical(params) ||
      new Date(preview.expires_at).getTime() <= Date.now()
    ) {
      throw new ConflictException({
        code: 'PREVIEW_REQUIRED',
        message:
          'Preview this change again before confirming it. Previews last 15 minutes and belong to the admin who made them.',
      });
    }
    return preview;
  }

  private assertPreviewCurrent(previewHash: string, state: unknown) {
    if (hashState(state) !== previewHash) {
      throw new ConflictException({
        code: 'PREVIEW_STALE',
        message:
          'This record changed after you previewed it. Nothing was written. Preview it again.',
      });
    }
  }

  private async inTransaction<T>(
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Idempotent, exclusive execution of one confirmed operation.
   *
   * - Same `idempotency_key` again → the stored answer, never a second run.
   *   Reusing a key for a different operation/target/admin is refused.
   * - Same target while a run is in flight → 409 (unique `lock_key` while
   *   `running`). A run that crashed frees its lock after its operation's
   *   stale time (`lockStaleMsOf`), and its own request id then answers
   *   "failed earlier".
   * - A run that finishes after it was ended as stale stays `abandoned`
   *   (#5211 review L2, `finishRun`), and its request id answers that late
   *   outcome (#5211 follow-up L1, `replay`).
   * - Every refusal comes before a stale run is ended (#5211 follow-up L2).
   */
  private async runApply(
    spec: {
      operation: AdminMoneyOperationKind;
      lockKey: string;
      params: Record<string, unknown>;
      actor: AdminActor;
      input: ConfirmFields;
      /**
       * The preview this apply acts on. Checked AFTER the replay lookup, so a
       * retry of a finished operation replays even once its preview expired.
       */
      requirePreview: () => Promise<AdminMoneyOperationPreview>;
    },
    work: (preview: AdminMoneyOperationPreview) => Promise<ApplyOutcome>,
  ): Promise<Record<string, unknown>> {
    if (spec.input.confirm !== true) {
      throw new BadRequestException('confirm must be true.');
    }
    const reason = String(spec.input.reason ?? '').trim();
    if (reason.length < 10) {
      throw new BadRequestException(
        'reason must say what verified this (at least 10 characters).',
      );
    }
    const paramsKey = canonical(spec.params);
    const staleMs = lockStaleMsOf(spec.operation);
    // The idempotency and one-run-per-target fences are unique indexes.
    // Nothing runs until they exist.
    await this.ensureIndexReady();

    // A used request id: `replay` refuses it for another operation, target
    // or admin before it ends anything, and then ends only its own stale run.
    const existing = await this.operationModel
      .findOne({ idempotency_key: spec.input.idempotency_key } as never)
      .lean()
      .exec();
    if (existing) {
      return this.replay(
        existing as unknown as AdminMoneyOperation,
        spec,
        paramsKey,
        staleMs,
      );
    }

    const preview = await spec.requirePreview();

    // #5211 review L4: a run whose server stopped part-way (a deploy or a
    // restart past the drain) stays `running`. Once it is older than its
    // lock's stale time, a new request id ends it here and may run.
    // #5211 follow-up L2: only after every refusal. Each caller checks head
    // office and its switches, confirm and the reason are checked above, and
    // this admin's own preview of this target just now, so a refused request
    // ends nothing, its own run or another admin's.
    await this.abandonStaleLock(spec.lockKey);

    const now = new Date();
    try {
      await this.operationModel.create({
        idempotency_key: spec.input.idempotency_key,
        operation: spec.operation,
        lock_key: spec.lockKey,
        status: 'running',
        actor_id: spec.actor.id,
        actor_label: spec.actor.label,
        reason,
        params_key: paramsKey,
        preview_token: spec.input.preview_token,
        started_at: now,
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const raced = await this.operationModel
        .findOne({ idempotency_key: spec.input.idempotency_key } as never)
        .lean()
        .exec();
      if (raced) {
        return this.replay(
          raced as unknown as AdminMoneyOperation,
          spec,
          paramsKey,
          staleMs,
        );
      }
      throw new ConflictException({
        code: 'OPERATION_IN_PROGRESS',
        message:
          'Another admin is already running this on the same record. Nothing was written. Refresh and check the result.',
      });
    }

    try {
      const outcome = await work(preview);
      await this.finishRun(spec, {
        status: outcome.status,
        result: outcome.result,
        before: outcome.before,
        after: outcome.after,
        finished_at: new Date(),
      });
      return {
        ...outcome.result,
        operation_status: outcome.status,
        idempotency_key: spec.input.idempotency_key,
        replayed: false,
      };
    } catch (error) {
      await this.finishRun(spec, {
        status: 'failed',
        error:
          error instanceof Error ? error.message.slice(0, 500) : String(error),
        finished_at: new Date(),
      });
      throw error;
    }
  }

  /**
   * Stores how a run ended, only while it is still `running`.
   *
   * #5211 review L2: a live but slow run can be ended as stale (its own
   * request id, or a new one, past its lock's stale time). When the run
   * finishes after that, its record stays `abandoned`, so the lock and the
   * record still say it was ended. What the run did is kept beside it in
   * `late_outcome`, and logged; its request id answers that outcome from
   * then on (#5211 follow-up L1, `replay`).
   */
  private async finishRun(
    spec: { operation: AdminMoneyOperationKind; input: ConfirmFields },
    outcome: { status: AdminMoneyOperationStatus } & Record<string, unknown>,
  ) {
    const key = spec.input.idempotency_key;
    const finished = await this.operationModel
      .updateOne({ idempotency_key: key, status: 'running' } as never, {
        $set: outcome,
      })
      .exec();
    if (finished.matchedCount !== 0) return;
    await this.operationModel
      .updateOne({ idempotency_key: key, status: 'abandoned' } as never, {
        $set: { late_outcome: outcome },
      })
      .exec();
    this.logger.warn(
      `admin_money_operation_late_finish operation=${spec.operation} idempotency_key=${key} late_status=${outcome.status}`,
    );
  }

  /**
   * #5862 R-L4: ends the run holding `lockKey` once it is older than its own
   * operation's stale time, so a route with a shorter one (the IDs box) never
   * takes over a partner refresh still inside its 90 minutes.
   */
  private async abandonStaleLock(lockKey: string, now: Date = new Date()) {
    const holder = (await this.operationModel
      .findOne({ lock_key: lockKey, status: 'running' } as never)
      .lean()
      .exec()) as unknown as AdminMoneyOperation | null;
    if (!holder) return;
    await this.abandonStaleRuns(
      { idempotency_key: holder.idempotency_key },
      lockStaleMsOf(holder.operation),
      now,
    );
  }

  /**
   * A `running` run older than `staleMs` is a crashed run: it becomes
   * `abandoned`, which frees its lock. `target` is one request id: the run
   * holding a lock a new request id takes over (`abandonStaleLock`), or the
   * id's own run (`replay`). Only a run still `running` is ended, so one
   * that finished meanwhile keeps its outcome.
   */
  private async abandonStaleRuns(
    target: { idempotency_key: string },
    staleMs: number,
    now: Date = new Date(),
  ) {
    await this.operationModel
      .updateMany(
        {
          ...target,
          status: 'running',
          started_at: mongoose.trusted({
            $lt: new Date(now.getTime() - staleMs),
          }),
        } as never,
        {
          $set: {
            status: 'abandoned',
            finished_at: now,
            error: 'lock expired',
          },
        },
      )
      .exec();
  }

  /**
   * The answer to a request id already used.
   *
   * #5211 follow-up L2: refuse first, then end. A request id reused for
   * another operation, target or admin is refused and ends nothing. Then,
   * #5211 review L4: this id's own run, still `running` past its stale time
   * (its server stopped part-way), is ended and read again, so the id stops
   * saying "still running" for ever, and a run that finished in between
   * answers its finish.
   */
  private async replay(
    existing: AdminMoneyOperation,
    spec: { operation: AdminMoneyOperationKind; actor: AdminActor },
    paramsKey: string,
    staleMs: number,
  ): Promise<Record<string, unknown>> {
    if (
      existing.operation !== spec.operation ||
      existing.params_key !== paramsKey ||
      existing.actor_id !== spec.actor.id
    ) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'This request id was already used for a different change. Nothing was written.',
      });
    }
    let run = existing;
    if (run.status === 'running') {
      await this.abandonStaleRuns(
        { idempotency_key: run.idempotency_key },
        staleMs,
      );
      run =
        ((await this.operationModel
          .findOne({ idempotency_key: run.idempotency_key } as never)
          .lean()
          .exec()) as unknown as AdminMoneyOperation | null) ?? run;
    }
    if (run.status === 'running') {
      throw new ConflictException({
        code: 'OPERATION_IN_PROGRESS',
        message:
          'This change is still running. Refresh in a moment to see the result.',
      });
    }
    const outcome = storedOutcome(run);
    if (outcome === null) {
      // The admin matches "failed earlier" (refreshModel.ts), so the words
      // keep it beside what is true: nobody knows which happened.
      throw new ConflictException({
        code: 'OPERATION_FAILED_EARLIER',
        message:
          'This attempt stopped before it finished, so it may have failed earlier or may already have been applied. Check the record, then preview it again.',
      });
    }
    if (outcome.status === 'failed') {
      throw new ConflictException({
        code: 'OPERATION_FAILED_EARLIER',
        message:
          'This attempt failed earlier. Check the record, then preview it again.',
      });
    }
    return {
      ...(outcome.result ?? {}),
      operation_status: outcome.status,
      idempotency_key: run.idempotency_key,
      replayed: true,
    };
  }
}

/**
 * #5211 follow-up L1: the outcome a finished run stored. A run ended as stale
 * (`abandoned`) has none of its own: it answers the one its late finish kept
 * in `late_outcome` (`finishRun`), or null when it never finished, since its
 * server may have stopped before or after its write committed.
 */
function storedOutcome(run: AdminMoneyOperation): {
  status: 'completed' | 'refused' | 'failed';
  result?: Record<string, unknown>;
} | null {
  const stored: Record<string, unknown> | undefined =
    run.status === 'abandoned'
      ? run.late_outcome
      : { status: run.status, result: run.result };
  const status = stored?.status;
  if (status !== 'completed' && status !== 'refused' && status !== 'failed') {
    return null;
  }
  const result = stored?.result;
  return {
    status,
    result:
      result !== null && typeof result === 'object'
        ? (result as Record<string, unknown>)
        : undefined,
  };
}
