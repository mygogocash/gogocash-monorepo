import { type HmacIdInput, type HmacKey, hmacId } from '../hmac-id';
import type {
  ReadOnlyCollection,
  ReadOnlyFilter,
  ReadOnlySource,
} from '../read-only-source';

/**
 * Post-flip invariant monitors (#3011, plan §12).
 *
 * After a wave flips, these checks watch for the failure modes a migration
 * can introduce without any request failing: a balance gone negative, two
 * active withdrawals on one member lock, a chain record stuck in `broadcast`,
 * postbacks that arrived but never became conversions, and rows that lost
 * their member. Money checks run every 15 minutes, the rest hourly.
 *
 * Everything here is read-only. The readers take the `ReadOnlySource` facade,
 * which has no write method. `evaluatePostFlipInvariants` is pure. Findings
 * carry check names, counts, keyed HMAC ids (see `hmac-id.ts`) and, for a
 * check that could not be read, a fixed error code, and nothing else: no raw
 * id, no email, no amount. Alert routing is deliberately not
 * here; findings never go through `opsalertdeliveries`.
 */

export type PostFlipCadence = '15m' | '1h';

/**
 * The predicates of the per-member active-withdrawal locks, mirroring the
 * unique partial indexes in `withdraw.schema.ts`:
 * - `uniq_active_withdraw_authorization_per_user`: `{ user_id }` where
 *   `authorization_slot_active: true`;
 * - `uniq_withdraw_solana_active_slot_per_user`: `{ user_id, solana_slot_active }`
 *   where `solana_slot_active: true`;
 * - the unnamed `{ user_id, withdraw_mode, status }` index where
 *   `withdraw_mode: 'manual'` and `status: 'pending'`.
 * After a flip the target store may not enforce these yet, so more than one
 * matching row per member is a violation.
 */
export const ACTIVE_WITHDRAW_SLOTS = {
  authorization: { authorization_slot_active: true },
  solana: { solana_slot_active: true },
  manual_pending: { withdraw_mode: 'manual', status: 'pending' },
} as const;

export type ActiveWithdrawSlot = keyof typeof ACTIVE_WITHDRAW_SLOTS;

const ACTIVE_WITHDRAW_SLOT_NAMES = Object.keys(
  ACTIVE_WITHDRAW_SLOTS,
) as ActiveWithdrawSlot[];

/** Member-owned collections whose `user_id` must resolve to a `users` row. */
export const ORPHAN_COLLECTIONS = [
  'conversions',
  'withdraws',
  'points',
  'withdrawmethods',
] as const;

export type OrphanCollection = (typeof ORPHAN_COLLECTIONS)[number];

/**
 * One literal `.collection()` call per collection, so the #3044 raw-site
 * scanner records each read in that collection's code contract.
 */
const ORPHAN_SOURCES: Readonly<
  Record<OrphanCollection, (source: ReadOnlySource) => ReadOnlyCollection>
> = {
  conversions: (source) => source.collection('conversions'),
  withdraws: (source) => source.collection('withdraws'),
  points: (source) => source.collection('points'),
  withdrawmethods: (source) => source.collection('withdrawmethods'),
};

export type PostFlipCheck =
  | 'negative_balance'
  | `withdraw_active_slot:${ActiveWithdrawSlot}`
  | 'stale_broadcast'
  | 'postback_upsert_gap'
  | `orphans:${OrphanCollection}`;

/**
 * Money checks run every 15 minutes: balances, withdrawal locks, chain
 * records, and conversions (a lost postback is cashback a member is owed).
 * Referential checks run hourly.
 */
export const POST_FLIP_CHECK_CADENCE = {
  negative_balance: '15m',
  withdraw_active_slot: '15m',
  stale_broadcast: '15m',
  postback_upsert_gap: '15m',
  orphans: '1h',
} as const satisfies Record<string, PostFlipCadence>;

export type PostFlipFinding = {
  readonly check: PostFlipCheck;
  readonly cadence: PostFlipCadence;
  /** `error`: the check could not be read; `error` says why. */
  readonly status: 'ok' | 'violation' | 'error';
  readonly count: number;
  /** Keyed HMAC ids of affected members or rows, at most the cap. */
  readonly ids: readonly string[];
  /** Present only with status `error`: a fixed code, never a message. */
  readonly error?: PostFlipReadErrorCode;
};

/**
 * Why a check could not be read. A closed vocabulary: an adapter's own error
 * message can carry an id or an amount, so it never reaches a finding.
 */
export type PostFlipReadErrorCode =
  'BALANCE_SOURCE_NOT_IMPLEMENTED' | 'BALANCE_SOURCE_FAILED';

const READ_ERROR_CODES: ReadonlySet<string> = new Set<PostFlipReadErrorCode>([
  'BALANCE_SOURCE_NOT_IMPLEMENTED',
  'BALANCE_SOURCE_FAILED',
]);

/** A check whose read failed while the others still report. */
export type PostFlipReadError = { readonly error: PostFlipReadErrorCode };

export const POST_FLIP_FINDING_ID_CAP = 20;

/** A count and up to the cap of HMAC ids. */
export type HashedSample = {
  readonly count: number;
  readonly ids: readonly string[];
};

/** What the readers saw. A check that is absent produces no finding. */
export type PostFlipObservation = {
  /** An error when the balance port failed; the other checks still report. */
  readonly negativeBalances?: HashedSample | PostFlipReadError;
  readonly activeWithdrawSlots?: Readonly<
    Record<ActiveWithdrawSlot, HashedSample>
  >;
  readonly staleBroadcasts?: HashedSample;
  /**
   * `received` comes from outside the database: no collection records
   * received postbacks (`involve.controller.ts` hands them straight to the
   * ingest service), so the hold or the edge logs supply it. `upserted` is
   * every conversion written in the window, by any writer (see
   * `readConversionsUpserted`), so it is an upper bound on postback upserts.
   */
  readonly postbacks?: { readonly received: number; readonly upserted: number };
  readonly orphans?: Readonly<Record<OrphanCollection, HashedSample>>;
};

/**
 * Orphan counts at the T0 snapshot. The D0 census that produces them is not
 * in the repository, so the caller supplies them.
 */
export type PostFlipBaseline = {
  readonly orphans: Readonly<Record<OrphanCollection, number>>;
};

export type PostFlipMonitorErrorCode =
  | 'INVALID_OBSERVATION'
  | 'INVALID_BASELINE'
  | 'INVALID_MONITOR_INPUT'
  | 'BALANCE_SOURCE_NOT_IMPLEMENTED';

export class PostFlipMonitorError extends Error {
  override name = 'PostFlipMonitorError';

  constructor(
    readonly code: PostFlipMonitorErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

/**
 * Port for the negative-balance check. Balance math is deliberately not
 * re-derived here: the canonical withdrawable balance is
 * `WithdrawService.checkWithdraw` (approved conversions, the offer `max_cap`
 * lookup, `FeeRate`, withdrawals and wallet adjustments) plus
 * `WithdrawService.checkWithdrawMyCashback` for linked MyCashback accounts. An
 * adapter must call that computation and return member ids only, never an
 * amount.
 */
export interface BalanceSource {
  findNegativeBalances(options: {
    limit: number;
  }): Promise<{ count: number; userIds: readonly HmacIdInput[] }>;
}

/**
 * Default production port when no adapter is injected. `checkWithdraw`
 * converts every non-THB currency through `fetchRate`, an external FX call,
 * so running it for every member every 15 minutes needs a cost decision.
 * Until `withdrawBalanceSource` (or another adapter) is passed to the
 * monitor runner, this stub fails loudly: `negative_balance` reports
 * status `error`, never `ok`.
 */
export const productionBalanceSource: BalanceSource = Object.freeze({
  findNegativeBalances: async () => {
    throw new PostFlipMonitorError(
      'BALANCE_SOURCE_NOT_IMPLEMENTED',
      'the canonical balance adapter (WithdrawService.checkWithdraw) is not wired.',
    );
  },
});

/**
 * BalanceSource over the canonical withdrawable-balance functions (#3011
 * MON2). Callers supply `listUserIds` (read-only) and the two check helpers;
 * amounts never leave this adapter — only member ids with a negative total.
 */
export function withdrawBalanceSource(options: {
  readonly listUserIds: (limit: number) => Promise<readonly HmacIdInput[]>;
  readonly checkWithdraw: (userId: string) => Promise<{ balance: number }>;
  readonly checkWithdrawMyCashback?: (
    userId: string,
  ) => Promise<{ cashback: number }>;
}): BalanceSource {
  return {
    async findNegativeBalances({ limit }) {
      if (!Number.isSafeInteger(limit) || limit <= 0) {
        throw new PostFlipMonitorError(
          'INVALID_MONITOR_INPUT',
          'limit must be a positive integer.',
        );
      }
      const ids = await options.listUserIds(limit);
      const negative: HmacIdInput[] = [];
      for (const id of ids) {
        const hex =
          typeof id === 'string'
            ? id
            : ((id as { toHexString?: () => string }).toHexString?.() ??
              String(id));
        const ggc = await options.checkWithdraw(hex);
        const mcb = options.checkWithdrawMyCashback
          ? await options.checkWithdrawMyCashback(hex)
          : { cashback: 0 };
        if (ggc.balance < 0 || mcb.cashback < 0) negative.push(hex);
        if (negative.length >= limit) break;
      }
      return { count: negative.length, userIds: negative };
    },
  };
}

// ---------------------------------------------------------------------------
// Evaluation (pure)
// ---------------------------------------------------------------------------

const HMAC_HEX = /^[0-9a-f]{64}$/;

export function evaluatePostFlipInvariants(
  observation: PostFlipObservation,
  baseline: PostFlipBaseline,
): PostFlipFinding[] {
  const findings: PostFlipFinding[] = [];
  const cadence = POST_FLIP_CHECK_CADENCE;

  if (observation.negativeBalances) {
    const balances = observation.negativeBalances;
    findings.push(
      'error' in balances
        ? readError('negative_balance', cadence.negative_balance, balances)
        : exceeds('negative_balance', cadence.negative_balance, balances, 0),
    );
  }
  if (observation.activeWithdrawSlots) {
    for (const slot of ACTIVE_WITHDRAW_SLOT_NAMES) {
      findings.push(
        exceeds(
          `withdraw_active_slot:${slot}`,
          cadence.withdraw_active_slot,
          observation.activeWithdrawSlots[slot],
          0,
        ),
      );
    }
  }
  if (observation.staleBroadcasts) {
    findings.push(
      exceeds(
        'stale_broadcast',
        cadence.stale_broadcast,
        observation.staleBroadcasts,
        0,
      ),
    );
  }
  if (observation.postbacks) {
    const { received, upserted } = observation.postbacks;
    checkCount(received, 'postbacks.received');
    checkCount(upserted, 'postbacks.upserted');
    // One-sided. After the flip the other conversion writers (withdrawals,
    // quest and referral hooks, the legacy crons) also bump `updatedAt`, so
    // more rows written than postbacks received is normal and can only hide a
    // loss, never invent one. Fewer rows written than postbacks received means
    // at least that many postbacks wrote nothing: lost, or a duplicate or stale
    // retry that left its row unchanged, for an operator to explain.
    const gap = Math.max(0, received - upserted);
    findings.push({
      check: 'postback_upsert_gap',
      cadence: cadence.postback_upsert_gap,
      status: gap === 0 ? 'ok' : 'violation',
      count: gap,
      ids: [],
    });
  }
  if (observation.orphans) {
    for (const collection of ORPHAN_COLLECTIONS) {
      const allowed = baseline?.orphans?.[collection];
      if (!Number.isSafeInteger(allowed) || allowed < 0) {
        throw new PostFlipMonitorError(
          'INVALID_BASELINE',
          `orphans.${collection} needs a non-negative integer baseline.`,
        );
      }
      findings.push(
        exceeds(
          `orphans:${collection}`,
          cadence.orphans,
          observation.orphans[collection],
          allowed,
        ),
      );
    }
  }
  return findings;
}

/** The finding for a check whose read failed. */
function readError(
  check: PostFlipCheck,
  cadence: PostFlipCadence,
  failure: PostFlipReadError,
): PostFlipFinding {
  if (!READ_ERROR_CODES.has(failure.error)) {
    throw new PostFlipMonitorError(
      'INVALID_OBSERVATION',
      `${check} carries an unknown read error.`,
    );
  }
  return {
    check,
    cadence,
    status: 'error',
    count: 0,
    ids: [],
    error: failure.error,
  };
}

/** A finding that is a violation when the count exceeds what is allowed. */
function exceeds(
  check: PostFlipCheck,
  cadence: PostFlipCadence,
  sample: HashedSample | undefined,
  allowed: number,
): PostFlipFinding {
  const { count, ids } = checkSample(sample, check);
  return {
    check,
    cadence,
    status: count > allowed ? 'violation' : 'ok',
    count,
    ids: ids.slice(0, POST_FLIP_FINDING_ID_CAP),
  };
}

function checkSample(
  sample: HashedSample | undefined,
  check: string,
): HashedSample {
  if (!sample || !Array.isArray(sample.ids)) {
    throw new PostFlipMonitorError(
      'INVALID_OBSERVATION',
      `${check} has no sample.`,
    );
  }
  checkCount(sample.count, check);
  if (sample.ids.length > sample.count) {
    throw new PostFlipMonitorError(
      'INVALID_OBSERVATION',
      `${check} lists more ids than its count.`,
    );
  }
  // Guards the output contract: an id that is not an HMAC never leaves.
  if (!sample.ids.every((id) => typeof id === 'string' && HMAC_HEX.test(id))) {
    throw new PostFlipMonitorError(
      'INVALID_OBSERVATION',
      `${check} carries an id that is not an HMAC.`,
    );
  }
  return sample;
}

function checkCount(count: number, label: string): void {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new PostFlipMonitorError(
      'INVALID_OBSERVATION',
      `${label} must be a non-negative integer.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Readers (read-only, through the facade)
// ---------------------------------------------------------------------------

type ReaderBase = {
  readonly source: ReadOnlySource;
  readonly hmacKey: HmacKey;
  /** Ids kept per check; defaults to POST_FLIP_FINDING_ID_CAP. */
  readonly idCap?: number;
};

export type MoneyInvariantsInput = ReaderBase & {
  readonly balances: BalanceSource;
  readonly now: Date;
  /** A `broadcast` chain record older than this is stale. */
  readonly broadcastStaleAfterMs: number;
  /** Postbacks received in [since, until), counted outside the database. */
  readonly postbacks: {
    readonly received: number;
    readonly since: Date;
    readonly until: Date;
  };
};

export type HourlyInvariantsInput = ReaderBase;

/**
 * The 15-minute money checks. A failing balance port is reported as an error
 * on `negative_balance` alone, so the withdrawal-lock, broadcast and postback
 * checks still report; a failing Mongo read still rejects the whole call.
 */
export async function readMoneyInvariants(
  input: MoneyInvariantsInput,
): Promise<PostFlipObservation> {
  const idCap = checkIdCap(input.idCap);
  const { now, broadcastStaleAfterMs, postbacks } = input;
  if (!isDate(now)) {
    throw new PostFlipMonitorError('INVALID_MONITOR_INPUT', 'now is required.');
  }
  if (
    !Number.isSafeInteger(broadcastStaleAfterMs) ||
    broadcastStaleAfterMs <= 0
  ) {
    throw new PostFlipMonitorError(
      'INVALID_MONITOR_INPUT',
      'broadcastStaleAfterMs must be a positive integer.',
    );
  }
  if (
    !postbacks ||
    !Number.isSafeInteger(postbacks.received) ||
    postbacks.received < 0 ||
    !isDate(postbacks.since) ||
    !isDate(postbacks.until) ||
    postbacks.since.getTime() >= postbacks.until.getTime()
  ) {
    throw new PostFlipMonitorError(
      'INVALID_MONITOR_INPUT',
      'postbacks needs a non-negative received count and a window with since before until.',
    );
  }

  const [negativeBalances, activeWithdrawSlots, staleBroadcasts, upserted] =
    await Promise.all([
      readNegativeBalances(input.balances, input.hmacKey, idCap),
      readActiveWithdrawSlots(input.source, input.hmacKey, idCap),
      readStaleBroadcasts(
        input.source,
        input.hmacKey,
        idCap,
        new Date(now.getTime() - broadcastStaleAfterMs),
      ),
      readConversionsUpserted(input.source, postbacks.since, postbacks.until),
    ]);
  return {
    negativeBalances,
    activeWithdrawSlots,
    staleBroadcasts,
    postbacks: { received: postbacks.received, upserted },
  };
}

/** The hourly referential checks. */
export async function readHourlyInvariants(
  input: HourlyInvariantsInput,
): Promise<PostFlipObservation> {
  const idCap = checkIdCap(input.idCap);
  const entries = await Promise.all(
    ORPHAN_COLLECTIONS.map(
      async (collection) =>
        [
          collection,
          await readOrphans(input.source, input.hmacKey, idCap, collection),
        ] as const,
    ),
  );
  return {
    orphans: Object.fromEntries(entries) as Record<
      OrphanCollection,
      HashedSample
    >,
  };
}

async function readNegativeBalances(
  balances: BalanceSource,
  hmacKey: HmacKey,
  idCap: number,
): Promise<HashedSample | PostFlipReadError> {
  let found: Awaited<ReturnType<BalanceSource['findNegativeBalances']>>;
  try {
    found = await balances.findNegativeBalances({ limit: idCap });
  } catch (error) {
    // Only a fixed code leaves: the adapter's message may name a member.
    return {
      error:
        error instanceof PostFlipMonitorError &&
        error.code === 'BALANCE_SOURCE_NOT_IMPLEMENTED'
          ? 'BALANCE_SOURCE_NOT_IMPLEMENTED'
          : 'BALANCE_SOURCE_FAILED',
    };
  }
  return { count: found.count, ids: hashIds(hmacKey, found.userIds, idCap) };
}

async function readActiveWithdrawSlots(
  source: ReadOnlySource,
  hmacKey: HmacKey,
  idCap: number,
): Promise<Record<ActiveWithdrawSlot, HashedSample>> {
  const withdraws = source.collection('withdraws');
  const entries = await Promise.all(
    ACTIVE_WITHDRAW_SLOT_NAMES.map(async (slot) => {
      // Missing user_id values group together as null, as the unique index
      // would index them.
      const [result] = await withdraws.aggregate([
        { $match: ACTIVE_WITHDRAW_SLOTS[slot] },
        { $group: { _id: '$user_id', rows: { $sum: 1 } } },
        { $match: { rows: { $gt: 1 } } },
        facetCountAndSample(idCap),
      ]);
      return [slot, facetSample(result, hmacKey, idCap)] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<
    ActiveWithdrawSlot,
    HashedSample
  >;
}

async function readStaleBroadcasts(
  source: ReadOnlySource,
  hmacKey: HmacKey,
  idCap: number,
  cutoff: Date,
): Promise<HashedSample> {
  // A broadcast row without a broadcast time cannot be shown fresh, so it
  // counts as stale.
  const filter: ReadOnlyFilter = {
    chain_record_state: 'broadcast',
    $or: [
      { chain_record_broadcast_at: { $lt: cutoff } },
      { chain_record_broadcast_at: null },
    ],
  };
  const withdraws = source.collection('withdraws');
  const [count, rows] = await Promise.all([
    withdraws.countDocuments(filter),
    withdraws.find(filter, {
      projection: { _id: 1 },
      sort: { _id: 1 },
      limit: idCap,
    }),
  ]);
  return {
    count,
    ids: hashIds(
      hmacKey,
      rows.map((row) => row._id as HmacIdInput),
      idCap,
    ),
  };
}

/**
 * Conversions inserted or updated in [since, until), by any writer: no field
 * records which writer touched a row, so this is an upper bound on the rows
 * postbacks upserted (the gap check is one-sided for that reason). It is
 * exact only while the other conversion writers are stopped. `conversions`
 * has no `updatedAt` index, so on a large collection this is a scan; it runs
 * on a secondary under `maxTimeMS`.
 */
async function readConversionsUpserted(
  source: ReadOnlySource,
  since: Date,
  until: Date,
): Promise<number> {
  return source
    .collection('conversions')
    .countDocuments({ updatedAt: { $gte: since, $lt: until } });
}

/**
 * Rows whose `user_id` is set but resolves to no `users` row. A 24-hex string
 * id is compared as the ObjectId it spells; anything that cannot convert is an
 * orphan. Rows with no `user_id` at all are not counted (an unattributed
 * conversion has no member to lose).
 */
async function readOrphans(
  source: ReadOnlySource,
  hmacKey: HmacKey,
  idCap: number,
  collection: OrphanCollection,
): Promise<HashedSample> {
  const [result] = await ORPHAN_SOURCES[collection](source).aggregate([
    { $match: { user_id: { $ne: null } } },
    { $project: { _id: 1, user_id: 1 } },
    {
      $addFields: {
        owner_id: {
          $convert: {
            input: '$user_id',
            to: 'objectId',
            onError: null,
            onNull: null,
          },
        },
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: 'owner_id',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 1 } }],
        as: 'owner',
      },
    },
    { $match: { owner: { $size: 0 } } },
    facetCountAndSample(idCap),
  ]);
  return facetSample(result, hmacKey, idCap);
}

function facetCountAndSample(idCap: number): Record<string, unknown> {
  return {
    $facet: {
      total: [{ $count: 'n' }],
      sample: [{ $sort: { _id: 1 } }, { $limit: idCap }],
    },
  };
}

function facetSample(
  result: Record<string, unknown> | undefined,
  hmacKey: HmacKey,
  idCap: number,
): HashedSample {
  const total = (result?.total as { n?: unknown }[] | undefined)?.[0]?.n;
  const sample = (result?.sample as { _id?: unknown }[] | undefined) ?? [];
  return {
    // $count emits nothing when no document reached it.
    count: typeof total === 'number' ? total : 0,
    ids: hashIds(
      hmacKey,
      sample.map((row) => row._id as HmacIdInput),
      idCap,
    ),
  };
}

/**
 * HMAC each id. A missing id is counted but cannot be named; an id of an
 * unexpected type is hashed through its string form rather than aborting the
 * check.
 */
function hashIds(
  hmacKey: HmacKey,
  ids: readonly (HmacIdInput | null | undefined)[],
  idCap: number,
): string[] {
  return ids
    .filter((id) => id !== null && id !== undefined && id !== '')
    .slice(0, idCap)
    .map((id) => hmacId(hmacKey, hashableId(id)));
}

function hashableId(id: unknown): HmacIdInput {
  if (typeof id === 'string') return id;
  if (
    typeof id === 'object' &&
    typeof (id as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return id as HmacIdInput;
  }
  return String(id);
}

function checkIdCap(idCap: number | undefined): number {
  const cap = idCap ?? POST_FLIP_FINDING_ID_CAP;
  if (!Number.isSafeInteger(cap) || cap <= 0) {
    throw new PostFlipMonitorError(
      'INVALID_MONITOR_INPUT',
      'idCap must be a positive integer.',
    );
  }
  return cap;
}

function isDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}
