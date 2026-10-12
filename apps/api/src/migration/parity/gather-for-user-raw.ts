import mongoose, { Types } from 'mongoose';

import { MANUAL_OFFER_ACTIVATION_SOURCE } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { resolveLinkedMyCashbackIds } from 'src/user/mycashback-link';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';

import { type HmacIdInput, type HmacKey, hmacId } from '../hmac-id';
import type {
  ReadOnlyCollection,
  ReadOnlyFilter,
  ReadOnlySource,
} from '../read-only-source';

/**
 * Per-user parity oracle, Mongo side (#3011, plan §9.5).
 *
 * `gatherForUserRaw` reads everything the platform holds about one member as
 * raw BSON, so the same member gathered from each store can be compared byte
 * for byte with `equivalentV1` (packages/data-model). Raw bytes matter: the
 * PDPA gather reads through `.lean()`, which folds an Int32 into a Double and
 * would hide exactly the type drift a migration can introduce.
 *
 * It has no side effects. It reads through the `ReadOnlySource` facade only
 * (`find` with `raw: true`, sorted by `_id`), never calls the Nest PDPA
 * services, and never goes near `requestDataExport`, which adds a rate limit,
 * an email and an R2 upload around the gather.
 *
 * The section filters mirror `PdpaGatherService.gatherForUser`
 * (pdpa-gather.service.ts) and its delegated member-data services exactly,
 * including which fields are queried by ObjectId and which by the string id;
 * `gather-for-user-raw.spec.ts` parses those sources and fails on drift. Three
 * deliberate differences, all in the direction of seeing more:
 * - whole documents, not the PDPA export allowlists;
 * - every match where the PDPA gather uses `findOne`, so a duplicate row is
 *   visible to the comparison;
 * - the shared `notification_campaigns` catalog the inbox export reads for
 *   titles is left out, because it is not member data.
 *
 * Beyond the PDPA set it reads the money group: conversions (by `user_id` or
 * legacy `aff_sub1`, every status), quest progress as beneficiary or referee,
 * wallet adjustments, the GoGoPass billing ledger and referral payouts as
 * referrer or referee. The users document, points and withdrawals (pending
 * included) are already whole PDPA sections.
 *
 * A member missing from the store is a parity finding, not an error: the
 * result says `user_present: false` with every section empty.
 */

/** Literal copy of DAILY_CHECKIN_COUPON_SOURCE, pinned by the spec. */
const DAILY_CHECKIN_COUPON_SOURCE = 'daily_checkin';

export type SectionContext = {
  /** Canonical lowercase 24-hex member id, for string-typed fields. */
  readonly hex: string;
  /** The same id as an ObjectId, for ObjectId-typed fields. */
  readonly oid: Types.ObjectId;
  /** From the member's `mycashback_linked_ids` (#810). */
  readonly linkedMyCashbackIds: readonly Types.ObjectId[];
  /** `_id`s of the member's support threads. */
  readonly supportThreadIds: readonly unknown[];
};

const byUserOid = ({ oid }: SectionContext) => ({ user_id: oid });
const byUserHex = ({ hex }: SectionContext) => ({ user_id: hex });

/**
 * Every section, in result order. A name is the collection, or
 * `collection:subset` when the PDPA gather reads only part of a member's rows.
 */
export const RAW_GATHER_SECTIONS = [
  // PdpaGatherService.gatherForUser, model by model.
  {
    name: 'users',
    open: (source: ReadOnlySource) => source.collection('users'),
    filter: ({ oid }: SectionContext) => ({ _id: oid }),
  },
  {
    name: 'usermycashbacks',
    open: (source: ReadOnlySource) => source.collection('usermycashbacks'),
    filter: ({ linkedMyCashbackIds }: SectionContext) =>
      linkedMyCashbackIds.length
        ? { _id: { $in: [...linkedMyCashbackIds] } }
        : null,
  },
  {
    name: 'withdrawmethods',
    open: (source: ReadOnlySource) => source.collection('withdrawmethods'),
    filter: byUserOid,
  },
  {
    name: 'withdraws',
    open: (source: ReadOnlySource) => source.collection('withdraws'),
    filter: byUserOid,
  },
  {
    name: 'favoriteoffers',
    open: (source: ReadOnlySource) => source.collection('favoriteoffers'),
    filter: byUserOid,
  },
  {
    name: 'missionorders',
    open: (source: ReadOnlySource) => source.collection('missionorders'),
    filter: byUserOid,
  },
  {
    name: 'points',
    open: (source: ReadOnlySource) => source.collection('points'),
    filter: byUserOid,
  },
  {
    name: 'socialrewards',
    open: (source: ReadOnlySource) => source.collection('socialrewards'),
    filter: byUserOid,
  },
  {
    name: 'deeplinks',
    open: (source: ReadOnlySource) => source.collection('deeplinks'),
    filter: byUserOid,
  },
  {
    name: 'affiliate_mint_reservations',
    open: (source: ReadOnlySource) =>
      source.collection('affiliate_mint_reservations'),
    filter: byUserOid,
  },
  {
    name: 'gogosense_activation_events:manual',
    open: (source: ReadOnlySource) =>
      source.collection('gogosense_activation_events'),
    filter: ({ hex }: SectionContext) => ({
      user_id: hex,
      source: MANUAL_OFFER_ACTIVATION_SOURCE,
    }),
  },
  {
    name: 'gogosense_user_settings',
    open: (source: ReadOnlySource) =>
      source.collection('gogosense_user_settings'),
    filter: byUserHex,
  },
  {
    name: 'terms_acceptances',
    open: (source: ReadOnlySource) => source.collection('terms_acceptances'),
    filter: byUserOid,
  },
  {
    name: 'terms_decisions',
    open: (source: ReadOnlySource) => source.collection('terms_decisions'),
    filter: byUserOid,
  },
  {
    name: 'memberships',
    open: (source: ReadOnlySource) => source.collection('memberships'),
    filter: byUserOid,
  },
  {
    name: 'gogopass_enrollment_permits',
    open: (source: ReadOnlySource) =>
      source.collection('gogopass_enrollment_permits'),
    filter: byUserOid,
  },
  {
    name: 'spend_wallets',
    open: (source: ReadOnlySource) => source.collection('spend_wallets'),
    filter: byUserOid,
  },
  {
    name: 'spend_categories',
    open: (source: ReadOnlySource) => source.collection('spend_categories'),
    filter: byUserOid,
  },
  {
    name: 'spend_txs',
    open: (source: ReadOnlySource) => source.collection('spend_txs'),
    filter: byUserOid,
  },
  // `CommerceOrder.user_id` is a string, as in the PDPA gather.
  {
    name: 'commerce_orders',
    open: (source: ReadOnlySource) => source.collection('commerce_orders'),
    filter: byUserHex,
  },
  // SupportInboxService.gatherForUser (memberThreadFilter, then messages).
  {
    name: 'support_threads',
    open: (source: ReadOnlySource) => source.collection('support_threads'),
    filter: ({ oid, hex }: SectionContext) => ({
      $or: [
        { gogocash_user_id: oid },
        { channel: 'in_app', channel_user_id: hex },
      ],
    }),
  },
  {
    name: 'support_messages',
    open: (source: ReadOnlySource) => source.collection('support_messages'),
    filter: ({ supportThreadIds }: SectionContext) =>
      supportThreadIds.length
        ? { thread_id: { $in: [...supportThreadIds] } }
        : null,
  },
  // PlayIntegrityMemberDataService.gatherForUser.
  {
    name: 'play_integrity_challenges',
    open: (source: ReadOnlySource) =>
      source.collection('play_integrity_challenges'),
    filter: byUserOid,
  },
  {
    name: 'play_integrity_verdicts',
    open: (source: ReadOnlySource) =>
      source.collection('play_integrity_verdicts'),
    filter: byUserOid,
  },
  // DailyCheckinMemberDataService.gatherForUser.
  {
    name: 'daily_checkins',
    open: (source: ReadOnlySource) => source.collection('daily_checkins'),
    filter: byUserOid,
  },
  {
    name: 'withdraw_fee_coupons:daily_checkin',
    open: (source: ReadOnlySource) => source.collection('withdraw_fee_coupons'),
    filter: ({ oid }: SectionContext) => ({
      assigned_user_id: oid,
      source: DAILY_CHECKIN_COUPON_SOURCE,
    }),
  },
  // CampaignInboxMemberDataService.gatherForUser.
  {
    name: 'campaign_inbox_items',
    open: (source: ReadOnlySource) => source.collection('campaign_inbox_items'),
    filter: byUserOid,
  },
  {
    name: 'campaign_inbox_cursors',
    open: (source: ReadOnlySource) =>
      source.collection('campaign_inbox_cursors'),
    filter: byUserOid,
  },
  // SavedItemsMemberDataService.gatherForUser.
  {
    name: 'saved_items',
    open: (source: ReadOnlySource) => source.collection('saved_items'),
    filter: byUserOid,
  },
  // The money group beyond the PDPA set.
  {
    name: 'conversions',
    open: (source: ReadOnlySource) => source.collection('conversions'),
    filter: ({ oid }: SectionContext) => buildUserConversionScopeFilter(oid),
  },
  {
    name: 'quest_task_progress',
    open: (source: ReadOnlySource) => source.collection('quest_task_progress'),
    filter: ({ oid }: SectionContext) => ({
      $or: [{ beneficiary_user_id: oid }, { referee_user_id: oid }],
    }),
  },
  {
    name: 'walletadjustments',
    open: (source: ReadOnlySource) => source.collection('walletadjustments'),
    filter: byUserOid,
  },
  {
    name: 'gogopass_billing_events',
    open: (source: ReadOnlySource) =>
      source.collection('gogopass_billing_events'),
    filter: byUserOid,
  },
  {
    name: 'referralpayouts',
    open: (source: ReadOnlySource) => source.collection('referralpayouts'),
    filter: ({ oid }: SectionContext) => ({
      $or: [{ referrer_id: oid }, { referee_id: oid }],
    }),
  },
] as const satisfies readonly {
  name: string;
  /**
   * The section's collection, as one literal `.collection()` call, so the
   * #3044 raw-site scanner records the read in that collection's contract.
   */
  open: (source: ReadOnlySource) => ReadOnlyCollection;
  /** The read's filter, or null when nothing can match and no read is sent. */
  filter: (context: SectionContext) => ReadOnlyFilter | null;
}[];

export type SectionName = (typeof RAW_GATHER_SECTIONS)[number]['name'];

/** Each `@InjectModel` of PdpaGatherService and the section that covers it. */
export const PDPA_MODEL_SECTIONS: Readonly<
  Record<string, readonly SectionName[]>
> = {
  User: ['users'],
  UserMyCashback: ['usermycashbacks'],
  WithdrawMethod: ['withdrawmethods'],
  Withdraw: ['withdraws'],
  FavoriteOffer: ['favoriteoffers'],
  MissionOrder: ['missionorders'],
  Point: ['points'],
  SocialReward: ['socialrewards'],
  Deeplink: ['deeplinks'],
  AffiliateMintReservation: ['affiliate_mint_reservations'],
  GototrackActivationEvent: ['gogosense_activation_events:manual'],
  GototrackUserSettings: ['gogosense_user_settings'],
  TermsAcceptance: ['terms_acceptances'],
  TermsDecision: ['terms_decisions'],
  Membership: ['memberships'],
  GoGoPassEnrollmentPermit: ['gogopass_enrollment_permits'],
  SpendWallet: ['spend_wallets'],
  SpendCategory: ['spend_categories'],
  SpendTx: ['spend_txs'],
  CommerceOrder: ['commerce_orders'],
};

/** Each delegated `?.gatherForUser(` service and the sections that cover it. */
export const PDPA_DELEGATE_SECTIONS: Readonly<
  Record<string, readonly SectionName[]>
> = {
  supportInbox: ['support_threads', 'support_messages'],
  playIntegrityData: ['play_integrity_challenges', 'play_integrity_verdicts'],
  dailyCheckinData: ['daily_checkins', 'withdraw_fee_coupons:daily_checkin'],
  campaignInboxData: ['campaign_inbox_items', 'campaign_inbox_cursors'],
  savedItemsData: ['saved_items'],
};

/** The money group the parity comparison must always see. */
export const REQUIRED_EXTRA_SECTIONS: readonly SectionName[] = [
  'users',
  'conversions',
  'points',
  'withdraws',
  'quest_task_progress',
  'walletadjustments',
  'gogopass_billing_events',
  'referralpayouts',
];

/**
 * Route-neutral backend switch. Decision 8 framing (Route A default; B′ at
 * the D3 exit) unblocks the Postgres gatherer in `@gogocash/migration-compare`
 * (decision 17 keeps `pg` out of apps/api).
 */
export type ParityBackend = 'mongo' | 'postgres';

export type RawGatherResult = {
  readonly backend: ParityBackend;
  /**
   * The canonical member id, for `describeRawGather`. Non-enumerable, so
   * `JSON.stringify`, a logger or a spread of the result never carries it;
   * serialize a result through `describeRawGather`, never directly.
   */
  readonly user_id: string;
  readonly user_present: boolean;
  /** Every section, in RAW_GATHER_SECTIONS order, rows sorted by `_id`. */
  readonly sections: ReadonlyMap<SectionName, Uint8Array[]>;
};

export type RawGatherDescription = {
  readonly user: string;
  readonly backend: ParityBackend;
  readonly sections: readonly { name: SectionName; count: number }[];
};

export type RawGatherErrorCode =
  | 'INVALID_USER_ID'
  | 'PARITY_BACKEND_NOT_IMPLEMENTED'
  | 'PARITY_BACKEND_UNKNOWN'
  | 'PARITY_SOURCE_MISSING';

export class RawGatherError extends Error {
  override name = 'RawGatherError';

  constructor(
    readonly code: RawGatherErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const RAW_READ = { raw: true, sort: { _id: 1 } } as const;

export async function gatherForUserRaw(
  source: ReadOnlySource,
  userId: HmacIdInput,
): Promise<RawGatherResult> {
  const hex = canonicalUserHex(userId);
  const oid = new Types.ObjectId(hex);
  const sections = new Map<SectionName, Uint8Array[]>(
    RAW_GATHER_SECTIONS.map((section) => [section.name, []]),
  );
  const result = (user_present: boolean): RawGatherResult => {
    const gathered: Omit<RawGatherResult, 'user_id'> = {
      backend: 'mongo',
      user_present,
      sections,
    };
    // Non-enumerable, so serializing or logging the result cannot emit it.
    return Object.defineProperty(gathered, 'user_id', {
      value: hex,
      enumerable: false,
    }) as RawGatherResult;
  };
  const context: {
    -readonly [K in keyof SectionContext]: SectionContext[K];
  } = { hex, oid, linkedMyCashbackIds: [], supportThreadIds: [] };

  const users = await read(source, 'users', context);
  if (users.length === 0) return result(false);
  sections.set('users', users);
  // Read the whole document, as the PDPA gather does: an omitted
  // `mycashback_linked_ids` would silently drop the member's MyCashback rows.
  context.linkedMyCashbackIds = resolveLinkedMyCashbackIds(
    decode(users[0]) as Parameters<typeof resolveLinkedMyCashbackIds>[0],
  );

  const independent = RAW_GATHER_SECTIONS.filter(
    (section) =>
      section.name !== 'users' && section.name !== 'support_messages',
  );
  const rows = await Promise.all(
    independent.map((section) => read(source, section.name, context)),
  );
  independent.forEach((section, index) =>
    sections.set(section.name, rows[index]),
  );

  context.supportThreadIds = sections
    .get('support_threads')
    .map((thread) => decode(thread)._id);
  sections.set(
    'support_messages',
    await read(source, 'support_messages', context),
  );
  return result(true);
}

/** The value-free summary: an HMAC member id, the backend and row counts. */
export function describeRawGather(
  result: RawGatherResult,
  hmacKey: HmacKey,
): RawGatherDescription {
  return {
    user: hmacId(hmacKey, result.user_id),
    backend: result.backend,
    sections: [...result.sections].map(([name, rows]) => ({
      name,
      count: rows.length,
    })),
  };
}

export type RawGatherer = (userId: HmacIdInput) => Promise<RawGatherResult>;

/**
 * The gatherer for one side of the comparison. Mongo stays in apps/api.
 * Postgres lives in `@gogocash/migration-compare` (decision 17: no `pg` in
 * product workspaces); pass `sources.postgres` when a compare-side adapter
 * injects one, otherwise the selector points operators at that CLI.
 */
export function selectRawGatherer(
  backend: ParityBackend,
  sources: {
    readonly mongo?: ReadOnlySource;
    readonly postgres?: RawGatherer;
  },
): RawGatherer {
  switch (backend) {
    case 'mongo': {
      const mongo = sources?.mongo;
      if (!mongo) {
        throw new RawGatherError(
          'PARITY_SOURCE_MISSING',
          'the mongo backend needs a read-only Mongo source.',
        );
      }
      return (userId) => gatherForUserRaw(mongo, userId);
    }
    case 'postgres': {
      const postgres = sources?.postgres;
      if (postgres) return postgres;
      throw new RawGatherError(
        'PARITY_BACKEND_NOT_IMPLEMENTED',
        'the Postgres gather runs in @gogocash/migration-compare (npm run parity:all-users -w @gogocash/migration-compare); apps/api cannot load pg (decision 17).',
      );
    }
    default:
      throw new RawGatherError(
        'PARITY_BACKEND_UNKNOWN',
        'the backend must be mongo or postgres.',
      );
  }
}

async function read(
  source: ReadOnlySource,
  name: SectionName,
  context: SectionContext,
): Promise<Uint8Array[]> {
  const section = RAW_GATHER_SECTIONS.find((entry) => entry.name === name);
  const filter = section.filter(context);
  if (filter === null) return [];
  return section.open(source).find(filter, RAW_READ);
}

function decode(bytes: Uint8Array): Record<string, unknown> {
  return mongoose.mongo.BSON.deserialize(bytes);
}

/**
 * A member id as canonical lowercase hex. Only a 24-hex string or an ObjectId
 * is accepted: the PDPA gather would throw on anything else, and an operator
 * object must never reach a filter.
 */
function canonicalUserHex(userId: HmacIdInput): string {
  if (typeof userId === 'string' && OBJECT_ID_HEX.test(userId)) {
    return userId.toLowerCase();
  }
  if (
    userId !== null &&
    typeof userId === 'object' &&
    typeof (userId as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const hex = userId.toHexString();
    if (typeof hex === 'string' && OBJECT_ID_HEX.test(hex)) {
      return hex.toLowerCase();
    }
  }
  throw new RawGatherError(
    'INVALID_USER_ID',
    'the user id must be a 24-hex string or an ObjectId.',
  );
}
