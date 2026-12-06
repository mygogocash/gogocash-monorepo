import { readFileSync } from 'node:fs';

import { Logger } from '@nestjs/common';
import mongoose from 'mongoose';

import {
  runWithWriteFence,
  type WriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { MongoQuestReconciliationAdapter } from 'src/quest-task-engine/quest-reconciliation.mongo.adapter';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { lockConfirmedCashback } from 'src/withdraw/cashback-lock';
import { MongoConversionTermsStoreAdapter } from 'src/withdraw/conversion-terms-store.mongo.adapter';
import { stampPurchaseTermsSnapshot } from 'src/withdraw/purchase-terms-snapshot';
import { stampUpsizeMaxCapSnapshot } from 'src/withdraw/upsize-max-cap-snapshot';

import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import {
  p,
  useAdminRig,
  wireRow,
  type AdminOptions,
} from './testing/conversion-ingest-admin';
import {
  HISTORY_FROM,
  LOCK,
  PURCHASE,
  USER,
  oid,
  plus,
  tag,
  type Env,
  type Fail,
  type Row,
  type ServiceKind,
  type World,
} from './testing/conversion-ingest-recording';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website). It is replaced by a stand-in whose calls are
// recorded; everything else in `utils/helper` is the real module.
const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

/**
 * #6405 Part 34a, PR A: the gaps the #6466 recordings leave in the purchase
 * terms stamp, the upsize Max cap stamp and the cashback lock
 * (`withdraw/purchase-terms-snapshot.ts`, `withdraw/upsize-max-cap-snapshot.ts`,
 * `withdraw/cashback-lock.ts`), recorded on main before PR B and PR C move
 * their ten model calls behind `ConversionTermsStorePort`. Tests only: no
 * production file changes, and the recordings and harnesses already on main
 * are not edited.
 *
 * The steps run through the paths that call the helpers on main:
 * - the real `ConversionIngestService` (the partner pull), with and without the
 *   scheduler write fence, for the lock's Fee Structure read;
 * - the real `MongoConversionIngestAdapter` (`ConversionIngestPort`) for the
 *   two stamps' outcomes, which the service does not answer;
 * - the real `MongoQuestReconciliationAdapter` (`QuestReconciliationPort`) for
 *   the reconciliation lock with the switch on;
 * - the helpers themselves where no caller reaches a case: the upsize stamp
 *   with the switch off (the service checks the switch before it asks the
 *   port), the terms stamp built with no FeeRate model, and the two locks at
 *   once, whose outcomes only the helper answers.
 *
 * Numbers: 01 to 09 the lock's Fee Structure read (unfenced, then under the
 * fence); 10 to 19 the reconciliation lock with the switch on; 20 to 29 the
 * upsize stamp; 30 to 39 the terms stamp; 40 to 49 two locks at once; 50 to 59
 * the two fenced lock transactions rolled back after the lock write.
 *
 * Each step runs on a real MongoDB replica set (`npm run test:mongo`; skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI) and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-terms/`. The kit records every
 * driver command on the step's database (`conversions`, `feerates`, `offers`,
 * `brand_terms_versions` among them) with its filter, projection, update and
 * whether it ran in a transaction, the stored rows of `conversions`, every log
 * line and every stand-in call. A step's clock is 05:00 UTC on 17 Nov 2026 plus
 * its own number in minutes. Every id is synthetic, and the clock and the
 * environment variables are set per step and restored after it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** When the stored rows of the stamp steps were first stored. */
const STORED_AT = new Date('2026-11-17T04:30:00.000Z');
/** The ingest that stores a row at STORED_AT started here: the row is new. */
const INGEST_STARTED = new Date('2026-11-17T04:00:00.000Z');
/** UPSIZE_MAX_CAP_ENFORCE_FROM of the upsize steps: 1 Nov 2026 in Bangkok. */
const ENFORCE_FROM = new Date('2026-11-01T00:00:00.000+07:00');

/** A stored Involve row, written straight to the collection by `seed`. */
const stored = (over: Row = {}): Row => ({
  _id: oid('f1', 1),
  conversion_id: 7001,
  source: 'involve',
  offer_id: 10,
  merchant_id: 77,
  offer_name: 'Synthetic Shop',
  user_id: USER,
  aff_sub1: tag(USER),
  conversion_status: 'pending',
  currency: 'THB',
  sale_amount: 1250.5,
  payout: 37.55,
  datetime_conversion: PURCHASE,
  createdAt: STORED_AT,
  updatedAt: STORED_AT,
  ...over,
});

/** A provider row has no legacy `conversion_id` (an undefined one is stored as null). */
const withoutConversionId = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => key !== 'conversion_id'),
  );

/**
 * Decoys every stamp step stores before its own row, so a read or a write that
 * loses a clause of its address lands on one of them and the recording shows
 * it: a row of the same offer id under another source, addressed by its
 * provider tuple, and an Involve row of another conversion id that already
 * carries both decisions and a lock.
 */
const DECOY_ROWS: Row[] = [
  stored({
    _id: oid('f1', 90),
    conversion_id: 6990,
    source: 'accesstrade',
    provider_account: 'default',
    provider_conversion_id: 'AT-6990',
    offer_id: 10,
  }),
  stored({
    _id: oid('f1', 91),
    conversion_id: 6991,
    conversion_status: 'approved',
    upsize_window_matched: false,
    upsize_snapshot_at: STORED_AT,
    terms_fee_percent: 30,
    terms_max_cap: 500,
    terms_snapshot_at: STORED_AT,
    locked_cashback: 26.28,
    locked_payout: 37.55,
    locked_at: STORED_AT,
  }),
];

/** Offers the stamp steps add to the base world. */
const UPSIZE_OFFER: Row = {
  source: 'involve',
  offer_id: 12,
  merchant_id: 79,
  offer_name: 'Synthetic Upsize Shop',
  commission_store: 3,
  max_cap: 400,
  currency: 'THB',
  upsize_max_cap: 900,
  upsize_start_date: '2026-11-10',
  upsize_end_date: '2026-11-20',
};
/** The same offer id under another source: a join that drops the source reads it. */
const UPSIZE_DECOY_OFFER: Row = {
  source: 'accesstrade',
  offer_id: 12,
  merchant_id: 12,
  offer_name: 'Synthetic AccessTrade Upsize Decoy',
  commission_store: 9,
  max_cap: 50,
  currency: 'THB',
  upsize_max_cap: 5000,
  upsize_start_date: '2026-01-01',
  upsize_end_date: '2026-12-31',
};
/** Offer 10 under another source, with a member rate and cap of its own. */
const TERMS_DECOY_OFFER: Row = {
  source: 'optimise',
  offer_id: 10,
  merchant_id: 5210,
  offer_name: 'Synthetic Optimise Decoy',
  commission_store: 7,
  max_cap: 50,
  currency: 'THB',
};

const stampWorld = (rows: Row[], extra: World = {}): World =>
  plus({
    ...extra,
    offers: [UPSIZE_OFFER, UPSIZE_DECOY_OFFER, TERMS_DECOY_OFFER],
    conversions: [...DECOY_ROWS, ...rows],
  });

/** Brand terms history rows (the `before` is what a later save replaced). */
const AFTER_PURCHASE = new Date('2026-11-16T05:00:00.000Z');
const feeVersion = (effective: Date, before: Row): Row => ({
  scope: 'fee_structure',
  effective_from: effective,
  before,
  after: { fee_percent: 30, global_max_cap: 100000 },
  actor_id: null,
  actor_label: null,
});
const offerVersion = (
  source: string,
  offerId: number,
  effective: Date,
  before: Row,
): Row => ({
  scope: 'offer',
  offer_source: source,
  offer_id: offerId,
  effective_from: effective,
  before,
  after: { max_cap: 500, member_rate: 2.5 },
  actor_id: null,
  actor_label: null,
});
const HISTORY: Env = { BRAND_TERMS_HISTORY_FROM: HISTORY_FROM };

/** The lock write: an update that sets `locked_cashback`. */
const isLockWrite = (query: {
  op: string;
  model: { collection: { collectionName: string } };
  getUpdate(): unknown;
}) =>
  query.op === 'updateOne' &&
  query.model.collection.collectionName === 'conversions' &&
  JSON.stringify(query.getUpdate()).includes('locked_cashback');

type QueryLike = {
  op: string;
  model: { collection: { collectionName: string } };
  getFilter(): Row;
  getUpdate(): unknown;
};

/**
 * The `exec` in place now, read before a wrapper replaces it (the same rule as
 * the kit's own wrappers), so a wrapper chains to it and never to itself.
 */
const execInPlace = (): ((...args: unknown[]) => unknown) => {
  const now = mongoose.Query.prototype.exec as unknown as jest.Mock;
  const chained = jest.isMockFunction(now)
    ? now.getMockImplementation()
    : undefined;
  return (chained ?? now) as never;
};

/**
 * The lock write reaches MongoDB and is answered, then the call fails: the
 * failure comes after the write, inside whatever transaction carried it, so
 * the abort is what takes the write back. Restored in `finally`.
 */
async function failsAfterTheLockWrite<T>(run: () => Promise<T>): Promise<T> {
  const original = execInPlace();
  const spy = jest
    .spyOn(mongoose.Query.prototype, 'exec')
    .mockImplementation(async function (this: QueryLike, ...args: unknown[]) {
      const answer = await (original as (...a: unknown[]) => unknown).apply(
        this,
        args,
      );
      if (isLockWrite(this)) {
        throw new Error('lock written, then the caller failed (injected)');
      }
      return answer;
    } as never);
  try {
    return await run();
  } finally {
    spy.mockRestore();
  }
}

/** A two-party gate: it opens when the second party arrives. */
function twoPartyGate() {
  let arrived = 0;
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  // Opens on its own after 10 seconds, so a step that never brings both
  // parties here fails on its recording instead of hanging.
  const timer = setTimeout(() => open(), 10_000);
  return {
    arrive: async () => {
      arrived += 1;
      if (arrived === 2) open();
      await opened;
    },
    bothArrived: () => arrived === 2,
    close: () => clearTimeout(timer),
  };
}

/**
 * Two lock attempts held at the lock write until both have read the order and
 * reached it, then released together (a two-party barrier). An order whose
 * saved Max cap is Off makes each attempt read the Fee Structure first, so they
 * are held there too, until both have read the order: the commands then come
 * in the same order on every run (both order reads, both Fee Structure reads,
 * both lock writes). Restored in `finally`.
 */
async function withBarrierAtTheLockWrite<T>(
  run: () => Promise<T>,
): Promise<{ value: T; bothReachedTheWrite: boolean }> {
  const feeRead = twoPartyGate();
  const lockWrite = twoPartyGate();
  const original = execInPlace();
  const spy = jest
    .spyOn(mongoose.Query.prototype, 'exec')
    .mockImplementation(async function (this: QueryLike, ...args: unknown[]) {
      if (isLockWrite(this)) await lockWrite.arrive();
      else if (
        this.op === 'findOne' &&
        this.model.collection.collectionName === 'feerates'
      ) {
        await feeRead.arrive();
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as never);
  try {
    const value = await run();
    return { value, bothReachedTheWrite: lockWrite.bothArrived() };
  } finally {
    feeRead.close();
    lockWrite.close();
    spy.mockRestore();
  }
}

describeLocalMongo(
  'conversion ingest terms stamp, upsize stamp and cashback lock gaps, recorded before the move (#6405 Part 34a, PR A)',
  () => {
    jest.setTimeout(240_000);

    const { rig, run, stagePull, withNeighbour } = useAdminRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-terms`,
      databasePrefix: 'recorded_ingest_terms',
      baseMongoUri: baseMongoUri!,
      fxToUsd: mockFxToUsd,
      callKeys: ['writeFence'],
    });
    const { models, calls, stages, setRow, pick } = rig;

    /** The real ingest port, built from the rig's models as the service's is. */
    const ingestStore = () =>
      new MongoConversionIngestAdapter(
        models.offers as never,
        models.deeplinks as never,
        models.conversions as never,
        models.activations as never,
        models.walletadjustments as never,
        models.users as never,
        models.feerates as never,
        models.brandtermsversions as never,
      );

    /**
     * The real reconciliation port. Its lock reads and writes only the order
     * and the Fee Structure; the account transition model is never reached, so
     * it is an empty object and a call to it would fail the step loudly.
     */
    const reconciliationStore = () =>
      new MongoQuestReconciliationAdapter(
        rig.connection(),
        {} as never,
        models.transitions as never,
        models.quarantines as never,
        models.conversions as never,
        models.feerates as never,
      );

    /**
     * Runs `work` as a scheduler job's run does: inside a write fence. The
     * fence is a stand-in (the lock service is another module) whose every
     * call is recorded with a boolean for the session (the pull suite's rule).
     */
    const fenced = <T>(work: () => Promise<T>): Promise<T> => {
      const stub: WriteFence = {
        assertInSession: async (session) => {
          calls.writeFence.push({
            call: 'assertInSession',
            session: session !== undefined && session !== null,
          });
        },
        assertHeld: async () => {
          calls.writeFence.push({ call: 'assertHeld' });
        },
      };
      return runWithWriteFence(stub, work);
    };

    /** One partner pull through the real service, fenced or not. */
    const pulled = (
      name: string,
      note: string,
      row: Row,
      step: AdminOptions & { fence?: boolean; afterTheLockWrite?: boolean },
    ) =>
      run(
        name,
        {
          method: 'upsertFromAuthoritativePull',
          note,
          source: 'involve',
          ...(step.fence ? { fence: true } : {}),
          row,
        },
        () => {
          const pull = () =>
            pick(step.kind ?? 'legacy').upsertFromAuthoritativePull(
              wireRow(row),
              'involve',
            );
          const inFence = step.fence ? () => fenced(pull) : pull;
          return step.afterTheLockWrite
            ? failsAfterTheLockWrite(inFence)
            : inFence();
        },
        step,
      );

    // ----------------------------------------------------------- staging

    /** A stored approved order with saved terms whose Max cap is Off (0). */
    const capOff = setRow(
      { conversion_id: 7001 },
      { terms_fee_percent: 30, terms_max_cap: 0 },
    );
    const feeRow = (set: Row | null) => async () => {
      if (set === null) await models.feerates.collection.deleteMany({});
      else await models.feerates.collection.updateOne({}, { $set: set });
    };
    const pending = (kind: ServiceKind = 'legacy') => stagePull(p(), {}, kind);
    const approved = (kind: ServiceKind = 'legacy', env: Env = {}) =>
      stagePull(p({ conversion_status: 'approved' }), env, kind);

    // ------------------------------------- 01 to 09: the lock's fee read

    it('records the lock reading the Fee Structure for an order whose saved Max cap is Off', async () => {
      await pulled(
        '01-unfenced-approval-of-a-cap-off-order-reads-the-fee-structure-then-locks',
        'lock on, no fence: the before_write lock reads the pending order (not confirmed); the after_write lock reads it approved, reads the Fee Structure with no filter and no session (its max_cap 100000 is the live limit) and locks 37.55 x 0.70 = 26.285, cut to 26.28',
        p({ conversion_status: 'approved' }),
        { env: LOCK, stage: stages(pending(), capOff) },
      );
      await pulled(
        '02-unfenced-cap-off-order-with-no-fee-structure-is-not-locked',
        'lock on, no fence, the Fee Structure row deleted after the order was stored: the read answers null, fee_limit_unreadable is warned and no lock write follows',
        p({ conversion_status: 'approved' }),
        { env: LOCK, stage: stages(pending(), capOff, feeRow(null)) },
      );
      await pulled(
        '02a-unfenced-cap-off-order-with-a-fee-limit-of-zero-is-not-locked',
        'lock on, no fence, the Fee Structure max_cap set to 0 (not a readable limit): fee_limit_unreadable is warned and no lock write follows',
        p({ conversion_status: 'approved' }),
        { env: LOCK, stage: stages(pending(), capOff, feeRow({ max_cap: 0 })) },
      );
      await pulled(
        '02b-unfenced-cap-off-order-with-a-fee-limit-that-is-text-is-not-locked',
        'lock on, no fence, the Fee Structure max_cap stored as text: fee_limit_unreadable is warned and no lock write follows',
        p({ conversion_status: 'approved' }),
        {
          env: LOCK,
          stage: stages(pending(), capOff, feeRow({ max_cap: 'unlimited' })),
        },
      );
      await pulled(
        '03-fenced-approval-of-a-cap-off-order-reads-the-fee-structure-in-the-short-transaction',
        'lock on, legacy writer under the fence: the before_write lock runs with no session (not confirmed); the after_write lock runs in its own transaction, so its order read, its Fee Structure read (findOne({}, null, { session })) and its lock write carry the transaction',
        p({ conversion_status: 'approved' }),
        { env: LOCK, fence: true, stage: stages(pending(), capOff) },
      );
      await pulled(
        '03a-fenced-v2-approval-of-a-cap-off-order-reads-the-fee-structure-in-the-short-transaction',
        'lock on, task-v2 writer under the fence: the before_write lock reads in the lifecycle transaction (not confirmed); the after_write lock reads the Fee Structure in its own transaction and locks',
        p({ conversion_status: 'approved' }),
        {
          kind: 'v2',
          env: LOCK,
          fence: true,
          stage: stages(pending('v2'), capOff),
        },
      );
      await pulled(
        '04-fenced-cap-off-order-with-no-fee-structure-is-not-locked',
        'lock on, legacy writer under the fence, no Fee Structure row: the read in the short transaction answers null, fee_limit_unreadable is warned after the commit and no lock write follows',
        p({ conversion_status: 'approved' }),
        {
          env: LOCK,
          fence: true,
          stage: stages(pending(), capOff, feeRow(null)),
        },
      );
      await pulled(
        '04a-fenced-cap-off-order-with-a-fee-limit-of-zero-is-not-locked',
        'lock on, legacy writer under the fence, the Fee Structure max_cap 0: fee_limit_unreadable, no lock write',
        p({ conversion_status: 'approved' }),
        {
          env: LOCK,
          fence: true,
          stage: stages(pending(), capOff, feeRow({ max_cap: 0 })),
        },
      );
      await pulled(
        '05-fenced-v2-rejection-of-a-confirmed-cap-off-order-locks-in-the-lifecycle-transaction',
        'lock on, task-v2 writer under the fence, the order stored approved (lock off then): the before_write lock reads the order and the Fee Structure inside the lifecycle transaction and locks it there, before the rejection notice',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          env: LOCK,
          fence: true,
          stage: stages(approved('v2'), capOff),
        },
      );
      await pulled(
        '05a-fenced-legacy-rejection-of-a-confirmed-cap-off-order-locks-with-no-session',
        'lock on, legacy writer under the fence, the order stored approved: the before_write lock runs fail-closed with no session, so its Fee Structure read is findOne() with no arguments',
        p({ conversion_status: 'rejected' }),
        { env: LOCK, fence: true, stage: stages(approved(), capOff) },
      );
      await pulled(
        '05b-fenced-v2-rejection-of-a-confirmed-cap-off-order-with-no-fee-structure',
        'lock on, task-v2 writer under the fence, no Fee Structure row: the before_write lock reads it in the lifecycle transaction, warns fee_limit_unreadable (logged after the commit) and writes no lock',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          env: LOCK,
          fence: true,
          stage: stages(approved('v2'), capOff, feeRow(null)),
        },
      );
    });

    // --------------------------- 10 to 19: the reconciliation lock, switch on

    const reconciled = (
      name: string,
      note: string,
      payload: Row,
      step: AdminOptions,
    ) =>
      run(
        name,
        {
          method: 'QuestReconciliationPort.lockConfirmedCashback',
          note,
          stage: 'after_reconciliation',
          payload,
        },
        () =>
          reconciliationStore().lockConfirmedCashback(
            payload,
            'after_reconciliation',
            new Logger('QuestReconciliationService'),
          ),
        step,
      );
    const verified = p({ conversion_status: 'approved', source: 'involve' });

    it('records the reconciliation lock with the switch on', async () => {
      await reconciled(
        '10-reconciliation-lock-on-locks-a-confirmed-order',
        'CASHBACK_LOCK_ENABLED=1, the order stored approved with the lock off: one order read, the lock write, cashback_locked stage=after_reconciliation; a neighbour order is stored first',
        verified,
        {
          env: LOCK,
          stage: withNeighbour(p({ conversion_status: 'approved' })),
        },
      );
      await reconciled(
        '10a-reconciliation-lock-on-a-cap-off-order-reads-the-fee-structure-then-locks',
        'the saved Max cap is Off: the Fee Structure is read with no filter and no session, then the order is locked at 26.28',
        verified,
        { env: LOCK, stage: stages(approved(), capOff) },
      );
      await reconciled(
        '10b-reconciliation-lock-on-a-cap-off-order-with-no-fee-structure-is-not-locked',
        'no Fee Structure row: fee_limit_unreadable is warned, no lock write',
        verified,
        { env: LOCK, stage: stages(approved(), capOff, feeRow(null)) },
      );
      await reconciled(
        '10c-reconciliation-lock-write-fails-and-is-warned-and-swallowed',
        'the lock write rejects: cashback_lock_failed reason=Error is warned and the port answers nothing (fail-open, no session)',
        verified,
        {
          env: LOCK,
          stage: approved(),
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) =>
              JSON.stringify(query.getUpdate()).includes('locked_cashback'),
          },
          injected: 'the lock write (conversions updateOne) rejects',
        },
      );
      await reconciled(
        '10d-reconciliation-lock-of-an-order-already-locked-writes-nothing',
        'the order was locked by its approval pull: already_locked, one read, no write, no log',
        verified,
        { env: LOCK, stage: approved('legacy', LOCK) },
      );
      await reconciled(
        '10e-reconciliation-lock-of-a-pending-order-is-not-confirmed',
        'the stored order is pending: not_confirmed, one read, no write, no log',
        verified,
        { env: LOCK, stage: pending() },
      );
      await reconciled(
        '10f-reconciliation-lock-of-an-order-not-stored-is-missing',
        'no stored order: missing, one read, no write, no log',
        p({ conversion_id: 7999, conversion_status: 'approved' }),
        { env: LOCK, stage: approved() },
      );
    });

    // --------------------------------------- 20 to 29: the upsize stamp

    const upsized = (
      name: string,
      note: string,
      payload: Row,
      step: AdminOptions,
    ) =>
      run(
        name,
        {
          method: 'ConversionIngestPort.stampUpsizeSnapshot',
          note,
          enforceFrom: ENFORCE_FROM,
          payload,
        },
        () => ingestStore().stampUpsizeSnapshot(payload, ENFORCE_FROM),
        step,
      );
    const upsizeTarget = (over: Row = {}) =>
      stored({ offer_id: 12, merchant_id: 79, ...over });
    const upsizePayload = p({ offer_id: 12, merchant_id: 79 });

    it('records the upsize stamp outcomes', async () => {
      await run(
        '20-upsize-stamp-with-the-switch-off-reads-nothing',
        {
          method: 'stampUpsizeMaxCapSnapshot',
          note: 'called directly with enforceFrom null (the service reads UPSIZE_MAX_CAP_ENFORCE_FROM and does not ask the port when it is unset): disabled, no command',
          enforceFrom: null,
          payload: upsizePayload,
        },
        () =>
          stampUpsizeMaxCapSnapshot(
            {
              store: new MongoConversionTermsStoreAdapter(
                models.conversions as never,
                models.offers as never,
              ),
              offerModel: models.offers as never,
              enforceFrom: null,
            },
            upsizePayload,
          ),
        { world: stampWorld([upsizeTarget()]) },
      );
      await upsized(
        '21-upsize-stamp-of-an-order-not-stored-is-missing',
        'no row has conversion id 7001: missing, one read, no write',
        upsizePayload,
        { world: stampWorld([]) },
      );
      await upsized(
        '22-upsize-stamp-of-a-manual-link-order-is-manual',
        'the stored row came from a manual link (catalog_offer_source manual): manual, one read, no offer read, no write',
        upsizePayload,
        {
          world: stampWorld([upsizeTarget({ catalog_offer_source: 'manual' })]),
        },
      );
      await upsized(
        '23-upsize-stamp-with-the-offer-gone-writes-nothing',
        'offer 13 is not stored: offer_missing, the order read and the offer read, no write (no decision is saved, so the next ingest tries again)',
        p({ offer_id: 13, merchant_id: 80 }),
        {
          world: stampWorld([upsizeTarget({ offer_id: 13, merchant_id: 80 })]),
        },
      );
      await upsized(
        '23a-upsize-stamp-retried-after-the-offer-is-back-is-stamped',
        'the same order, its offer stored again after the first try answered offer_missing: stamped',
        p({ offer_id: 13, merchant_id: 80 }),
        {
          world: stampWorld([upsizeTarget({ offer_id: 13, merchant_id: 80 })]),
          stage: async () => {
            await ingestStore().stampUpsizeSnapshot(
              p({ offer_id: 13, merchant_id: 80 }),
              ENFORCE_FROM,
            );
            // A fresh object: the seeded offers carry the `_id` the driver
            // gave them, which a copy would insert a second time.
            await models.offers.collection.insertOne({
              source: 'involve',
              offer_id: 13,
              merchant_id: 80,
              offer_name: 'Synthetic Restored Shop',
              commission_store: 3,
              max_cap: 400,
              currency: 'THB',
              upsize_max_cap: 900,
              upsize_start_date: '2026-11-10',
              upsize_end_date: '2026-11-20',
            } as never);
          },
        },
      );
      await upsized(
        '24-upsize-stamp-of-an-order-already-decided-writes-nothing',
        'the stored row carries upsize_window_matched false: already_decided, one read, no offer read, no write',
        upsizePayload,
        {
          world: stampWorld([
            upsizeTarget({
              upsize_window_matched: false,
              upsize_snapshot_at: STORED_AT,
            }),
          ]),
        },
      );
      await upsized(
        '25-upsize-stamp-of-a-purchase-outside-the-window-saves-not-matched',
        'purchased 5 Nov 2026, after the enforcement start and before the window opens on 10 Nov: the decision upsize_window_matched false is written once',
        upsizePayload,
        {
          world: stampWorld([
            upsizeTarget({
              datetime_conversion: new Date('2026-11-05T05:00:00.000Z'),
            }),
          ]),
        },
      );
      await upsized(
        '26-upsize-stamp-of-a-purchase-in-the-window-saves-the-cap',
        'purchased 15 Nov 2026, inside the 10 to 20 Nov window of the Involve offer 12 (not the AccessTrade decoy under the same id): upsize_window_matched true with the 900 cap',
        upsizePayload,
        { world: stampWorld([upsizeTarget()]) },
      );
      await upsized(
        '27-upsize-stamp-that-loses-the-race-is-already-decided',
        'a rival saves a decision between the stamp read and its write: the guarded write matches nothing (modifiedCount 0), already_decided, the rival decision stays',
        upsizePayload,
        {
          world: stampWorld([upsizeTarget()]),
          rival: {
            collection: 'conversions',
            op: 'updateOne',
            act: async (side) => {
              await side.collection('conversions').updateOne(
                { conversion_id: 7001 },
                {
                  $set: {
                    upsize_window_matched: false,
                    upsize_snapshot_at: new Date('2026-11-17T07:30:00.000Z'),
                  },
                },
              );
            },
          },
          injected:
            'a rival writes upsize_window_matched false on order 7001 just before the stamp write',
        },
      );
      await upsized(
        '28-upsize-stamp-of-an-order-addressed-by-its-provider-tuple',
        'an AccessTrade order (source, account, provider id) of offer 12: the read uses the tuple, the AccessTrade offer 12 is joined and its window (2026) matches, so the 5000 cap is saved',
        {
          source: 'accesstrade',
          provider_account: 'default',
          provider_conversion_id: 'AT-7002',
          offer_id: 12,
        },
        {
          world: stampWorld([
            withoutConversionId(
              upsizeTarget({
                _id: oid('f1', 2),
                source: 'accesstrade',
                provider_account: 'default',
                provider_conversion_id: 'AT-7002',
                merchant_id: 12,
              }),
            ),
          ]),
        },
      );
      await upsized(
        '29-upsize-stamp-read-fails-and-the-error-reaches-the-caller',
        'the order read rejects: the port lets the error through (the service warns upsize_snapshot_failed and goes on)',
        upsizePayload,
        {
          world: stampWorld([upsizeTarget()]),
          fail: { collection: 'conversions', op: 'findOne' },
          injected: 'the order read (conversions findOne) rejects',
        },
      );
    });

    // ----------------------------------------- 30 to 39: the terms stamp

    const termsLogger = new Logger('ConversionIngestService');
    const warn = (message: string) => termsLogger.warn(message);
    const termed = (
      name: string,
      note: string,
      step: AdminOptions & { firstStoredFrom?: Date; payload?: Row },
    ) => {
      const payload = step.payload ?? p();
      const firstStoredFrom = step.firstStoredFrom ?? INGEST_STARTED;
      return run(
        name,
        {
          method: 'ConversionIngestPort.stampPurchaseTerms',
          note,
          firstStoredFrom,
          payload,
        },
        () => ingestStore().stampPurchaseTerms(payload, firstStoredFrom, warn),
        step,
      );
    };

    it('records the terms stamp edges', async () => {
      await termed(
        '30-terms-stamp-of-a-new-order-saves-the-terms',
        'history off: the order read, the Fee Structure read (findOne() with no arguments), the offer cap read, the member rate read and the guarded write, in that order; the Involve offer 10 is used, not the Optimise decoy under the same id',
        { world: stampWorld([stored()]) },
      );
      await run(
        '31-terms-stamp-built-with-no-fee-rate-model-reads-no-fee',
        {
          method: 'stampPurchaseTermsSnapshot',
          note: 'called directly with no FeeRate model: no Fee Structure command is sent, the fee is unknown, fee_missing, no write',
          firstStoredFrom: INGEST_STARTED,
          payload: p(),
        },
        () =>
          stampPurchaseTermsSnapshot(
            {
              store: new MongoConversionTermsStoreAdapter(
                models.conversions as never,
                models.offers as never,
              ),
              offerModel: models.offers as never,
              termsVersionModel: models.brandtermsversions as never,
              warn,
            },
            p(),
            { firstStoredFrom: INGEST_STARTED },
          ),
        { world: stampWorld([stored()]) },
      );
      await termed(
        '32-terms-stamp-that-loses-the-race-is-already-decided',
        'a rival saves terms between the stamp read and its write: the guarded write matches nothing (modifiedCount 0), already_decided, the rival terms stay',
        {
          world: stampWorld([stored()]),
          rival: {
            collection: 'conversions',
            op: 'updateOne',
            act: async (side) => {
              await side.collection('conversions').updateOne(
                { conversion_id: 7001 },
                {
                  $set: {
                    terms_fee_percent: 20,
                    terms_snapshot_at: new Date('2026-11-17T07:30:00.000Z'),
                  },
                },
              );
            },
          },
          injected:
            'a rival writes terms_fee_percent 20 on order 7001 just before the stamp write',
        },
      );
      await termed(
        '33-terms-stamp-with-history-reads-the-fee-version-between-the-offer-cap-and-the-member-rate',
        'BRAND_TERMS_HISTORY_FROM on, a Fee Structure save after the purchase (and one before it, which is not the answer): the order read, the Fee Structure read, the offer cap read, the two history reads (no offer version, so the member rate is read live), the member rate read, the write with the replaced fee 25%',
        {
          env: HISTORY,
          world: stampWorld([stored()], {
            versions: [
              feeVersion(new Date('2026-11-10T05:00:00.000Z'), {
                fee_percent: 10,
                global_max_cap: 1,
              }),
              feeVersion(AFTER_PURCHASE, {
                fee_percent: 25,
                global_max_cap: 90000,
              }),
              offerVersion('optimise', 10, AFTER_PURCHASE, {
                max_cap: 1,
                member_rate: 99,
              }),
            ],
          }),
        },
      );
      await termed(
        '33a-terms-stamp-with-an-offer-version-takes-the-member-rate-from-the-history',
        'history on, the Involve offer 10 saved after the purchase: the offer history read answers, so no member rate read is sent; the replaced cap 300 and member rate 2 are written',
        {
          env: HISTORY,
          world: stampWorld([stored()], {
            versions: [
              feeVersion(AFTER_PURCHASE, {
                fee_percent: 25,
                global_max_cap: 90000,
              }),
              offerVersion('involve', 10, AFTER_PURCHASE, {
                max_cap: 300,
                member_rate: 2,
              }),
            ],
          }),
        },
      );
      await termed(
        '34-terms-stamp-whose-history-read-fails-saves-the-live-terms-and-warns',
        'history on, the first history read rejects: purchase_terms_history_read_failed is warned with the row id and the live terms are written',
        {
          env: HISTORY,
          world: stampWorld([stored()], {
            versions: [
              feeVersion(AFTER_PURCHASE, {
                fee_percent: 25,
                global_max_cap: 90000,
              }),
            ],
          }),
          fail: { collection: 'brandtermsversions', op: 'findOne' },
          injected:
            'the first history read (brand_terms_versions findOne) rejects',
        },
      );
      await termed(
        '35-terms-stamp-of-an-order-stored-before-this-ingest-is-not-new',
        'the row was first stored before the calling ingest started: not_new, one read, no write',
        {
          world: stampWorld([stored()]),
          firstStoredFrom: new Date('2026-11-17T04:45:00.000Z'),
        },
      );
      await termed(
        '36-terms-stamp-of-an-order-already-stamped-writes-nothing',
        'the row carries terms_fee_percent: already_decided, one read, no write',
        {
          world: stampWorld([
            stored({
              terms_fee_percent: 30,
              terms_max_cap: 500,
              terms_snapshot_at: STORED_AT,
            }),
          ]),
        },
      );
      await termed(
        '37-terms-stamp-of-an-order-not-stored-is-missing',
        'no row has conversion id 7001: missing, one read, no write',
        { world: stampWorld([]) },
      );
      await termed(
        '38-terms-stamp-write-fails-and-the-error-reaches-the-caller',
        'the guarded write rejects: the port lets the error through (the service warns purchase_terms_snapshot_failed and goes on)',
        {
          world: stampWorld([stored()]),
          fail: { collection: 'conversions', op: 'updateOne' },
          injected: 'the terms write (conversions updateOne) rejects',
        },
      );
    });

    // ---------------------------------------- 40 to 49: two locks at once

    const lockOutcome = (payload: Row) =>
      lockConfirmedCashback(
        {
          conversionModel: models.conversions as never,
          feeRateModel: models.feerates as never,
        },
        payload,
      );
    /** A locked neighbour stored first: a lock that loses its address lands on it. */
    const withLockedNeighbour = (row: Row) =>
      stages(
        withNeighbour(row),
        setRow(
          { conversion_id: 6999 },
          {
            locked_cashback: 26.28,
            locked_payout: 37.55,
            locked_at: new Date('2026-11-16T05:00:00.000Z'),
          },
        ),
      );
    const lockFails: Fail = {
      collection: 'conversions',
      op: 'updateOne',
      when: (query) =>
        JSON.stringify(query.getUpdate()).includes('locked_cashback'),
    };

    it('records two locks of one order at once, and the replay after', async () => {
      await run(
        '40-two-locks-at-once-lock-the-order-once',
        {
          method: 'lockConfirmedCashback x2',
          note: 'lock on, the order stored approved (lock off then): two lock attempts read it, both are held at the lock write until both arrive, then released together; one answers locked and one raced (sorted here, the winner varies), and only one lock is stored',
          payload: p({ conversion_status: 'approved' }),
        },
        async () => {
          const { value, bothReachedTheWrite } =
            await withBarrierAtTheLockWrite(() =>
              Promise.all([
                lockOutcome(p({ conversion_status: 'approved' })),
                lockOutcome(p({ conversion_status: 'approved' })),
              ]),
            );
          return { outcomes: [...value].sort(), bothReachedTheWrite };
        },
        {
          env: LOCK,
          stage: withLockedNeighbour(p({ conversion_status: 'approved' })),
        },
      );
      await run(
        '40a-two-locks-at-once-of-a-cap-off-order-lock-it-once',
        {
          method: 'lockConfirmedCashback x2',
          note: 'the same race on an order whose saved Max cap is Off: each attempt reads the Fee Structure with no session before the write; one locked, one raced',
          payload: p({ conversion_status: 'approved' }),
        },
        async () => {
          const { value, bothReachedTheWrite } =
            await withBarrierAtTheLockWrite(() =>
              Promise.all([
                lockOutcome(p({ conversion_status: 'approved' })),
                lockOutcome(p({ conversion_status: 'approved' })),
              ]),
            );
          return { outcomes: [...value].sort(), bothReachedTheWrite };
        },
        { env: LOCK, stage: stages(approved(), capOff) },
      );
      await run(
        '41-a-later-lock-of-the-locked-order-is-already-locked',
        {
          method: 'lockConfirmedCashback',
          note: 'the order was locked by its approval pull: the replay answers already_locked after one read and writes nothing',
          payload: p({ conversion_status: 'approved' }),
        },
        () => lockOutcome(p({ conversion_status: 'approved' })),
        {
          env: LOCK,
          stage: stages(
            withLockedNeighbour(p({ conversion_status: 'approved' })),
            approved('legacy', LOCK),
          ),
        },
      );
      await run(
        '42-a-lock-whose-write-rejects-lets-the-error-through',
        {
          method: 'lockConfirmedCashback',
          note: 'the helper with no session: a rejected lock write reaches its caller (lockConfirmedCashbackAndLog then warns or, with a session or fail-closed, rethrows)',
          payload: p({ conversion_status: 'approved' }),
        },
        () => lockOutcome(p({ conversion_status: 'approved' })),
        {
          env: LOCK,
          stage: approved(),
          fail: lockFails,
          injected: 'the lock write (conversions updateOne) rejects',
        },
      );
    });

    // ------------- the key order a recording keeps but does not compare

    /**
     * A recording keeps each filter and projection in the order it was sent,
     * but the replay compares with `toStrictEqual`, which ignores key order.
     * So the order of the stamps' and the lock's reads and guarded writes is
     * compared here, at the command boundary: the keys of each command as the
     * driver sends it against the keys of the same command in its committed
     * recording.
     */
    const recordedCommands = (step: string): Row[] =>
      (
        JSON.parse(
          readFileSync(
            `${__dirname}/../test-support/recorded/conversion-ingest-terms/${step}.json`,
            'utf8',
          ),
        ) as { effects: { commands: Row[] } }
      ).effects.commands;
    const keysOf = (value: unknown) => Object.keys(value as Row);

    /** The `find` and `update` commands sent on `conversions` while `work` runs. */
    async function sentOnConversions(work: () => Promise<unknown>) {
      const sent: Array<{ op: string; keys: string[] }> = [];
      const client = rig.connection().getClient();
      const listener = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        const command = event.command;
        if (event.commandName === 'find' && command.find === 'conversions') {
          sent.push({ op: 'find', keys: keysOf(command.projection) });
        }
        if (
          event.commandName === 'update' &&
          command.update === 'conversions'
        ) {
          const [first] = command.updates as Array<{ q: Row }>;
          sent.push({ op: 'update', keys: keysOf(first.q) });
        }
      };
      client.on('commandStarted', listener);
      try {
        await work();
      } finally {
        client.off('commandStarted', listener);
      }
      return sent;
    }
    /** The same commands of a committed recording, keys in recorded order. */
    const recordedOnConversions = (step: string) =>
      recordedCommands(step)
        .filter(
          (command) =>
            command.collection === 'conversions' &&
            (command.op === 'find' || command.op === 'update'),
        )
        .map((command) => ({
          op: String(command.op),
          keys: keysOf(
            command.op === 'find' ? command.projection : command.filter,
          ),
        }));

    it('pins the key order of the stamp and lock commands, which a replay does not compare', async () => {
      await rig.seed(stampWorld([upsizeTarget()]));
      expect(
        await sentOnConversions(() =>
          ingestStore().stampUpsizeSnapshot(upsizePayload, ENFORCE_FROM),
        ),
      ).toEqual(
        recordedOnConversions(
          '26-upsize-stamp-of-a-purchase-in-the-window-saves-the-cap',
        ),
      );

      await rig.seed(stampWorld([stored()]));
      expect(
        await sentOnConversions(() =>
          ingestStore().stampPurchaseTerms(p(), INGEST_STARTED, warn),
        ),
      ).toEqual(
        recordedOnConversions('30-terms-stamp-of-a-new-order-saves-the-terms'),
      );

      await rig.seed({});
      await approved()();
      expect(
        await sentOnConversions(() =>
          rig.withEnv(LOCK, () => lockOutcome(verified)),
        ),
      ).toEqual(
        recordedOnConversions(
          '10-reconciliation-lock-on-locks-a-confirmed-order',
        ),
      );
    });

    // ------------------- 50 to 59: the fenced lock transactions rolled back

    it('records the two fenced lock transactions rolled back after the lock write', async () => {
      await pulled(
        '50-fenced-v2-lock-written-then-failed-rolls-back-the-lifecycle-transaction',
        'lock on, task-v2 writer under the fence, the order stored approved: the before_write lock write reaches MongoDB in the lifecycle transaction, then the call fails; the error escapes the hook, cashback_lock_failed notice=delayed is warned, the transaction aborts and neither the lock nor the notice is stored',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          env: LOCK,
          fence: true,
          stage: approved('v2'),
          afterTheLockWrite: true,
          injected:
            'the lock write is sent and answered, then the call fails (in the transaction)',
        },
      );
      await pulled(
        '51-fenced-last-lock-written-then-failed-rolls-back-and-the-notice-stands',
        'lock on, legacy writer under the fence, the order stored pending: the approval is written; the after_write lock write reaches MongoDB in its own short transaction, then the call fails; that transaction aborts, so the lock is not stored, cashback_lock_failed stage=after_write is warned and the approved notice stands',
        p({ conversion_status: 'approved' }),
        {
          env: LOCK,
          fence: true,
          stage: pending(),
          afterTheLockWrite: true,
          injected:
            'the lock write is sent and answered, then the call fails (in the short transaction)',
        },
      );
      await pulled(
        '51a-fenced-v2-last-lock-written-then-failed-rolls-back-and-the-notice-stands',
        'the same on the task-v2 writer: the lifecycle transaction commits the approval; the last lock short transaction aborts after its lock write, no lock is stored',
        p({ conversion_status: 'approved' }),
        {
          kind: 'v2',
          env: LOCK,
          fence: true,
          stage: pending('v2'),
          afterTheLockWrite: true,
          injected:
            'the lock write is sent and answered, then the call fails (in the short transaction)',
        },
      );
    });
  },
);
