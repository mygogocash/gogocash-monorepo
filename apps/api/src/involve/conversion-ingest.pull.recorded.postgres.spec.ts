import { createHash } from 'node:crypto';

import { Types } from 'mongoose';

import { mapAccesstradeConversionToConversionPayload } from 'src/accesstrade/accesstrade.mappers';
import {
  legacyNetworkConversionId,
  networkConversionId,
} from 'src/affiliate/network-conversion-id';
import {
  WriteFenceLostError,
  runWithWriteFence,
  type WriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { mapImpactActionToConversionPayload } from 'src/impact/impact.mappers';
import { mapOptimiseConversionToConversionPayload } from 'src/optimise/optimise.mappers';
import type { ConversionLifecycleOptions } from 'src/quest-task-engine/conversion-lifecycle.service';
import { canonicalConversionIdentity } from 'src/quest-task-engine/conversion-provider-identity';
import { toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
} from 'src/test-support/local-postgres';
import { affSub1ForUserId } from 'src/withdraw/conversion-user-id.util';
import { lineEffectHash } from 'src/withdraw/partner-reversal-line';

import {
  ACTIVATION,
  CHAIN,
  DISABLED,
  ERASED,
  ENV_KEYS,
  GUARD,
  HISTORY_FROM,
  LOCK,
  LOOP_A,
  MANUAL_ACTIVATION,
  MERGED,
  MINT_AT,
  MISSING_ACTIVATION,
  NO_ACCOUNT,
  OTHER,
  PURCHASE,
  REVERSAL,
  SG,
  TAP,
  USER,
  USER2,
  caught,
  mint,
  oid,
  plus,
  stamp,
  tag,
  type Env,
  type Fail,
  type Row,
  type ServiceKind,
  type World,
} from './testing/conversion-ingest-recording';
import {
  storePgFeeStructureRows,
  storePgLinkRows,
} from './conversion-ingest.postgres.adapter';
import {
  type PgRival as Rival,
  type PgSide,
  usePgIngestRig as useIngestRig,
} from './testing/conversion-ingest-recording.postgres';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website). It is replaced by a stand-in whose calls are
// recorded; everything else in `utils/helper` is the real module.
const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

/**
 * #6466 Part 2. The commands the conversion ingest service sends from the
 * partner pull, `upsertFromAuthoritativePull`, and from `upsertConversion`,
 * recorded on the code before its database calls move behind the data-access
 * layer. Part 1 (`conversion-ingest.recorded.mongo.spec.ts`) records the
 * postback entry points; the harness is shared (`./testing/`). Each step runs
 * on a real MongoDB replica set (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI) and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-pull/`.
 *
 * ENTRY POINTS, as the callers use them. The pull: an Involve order as
 * `InvolveService.getConversionAll` returns it, passed by the pull job, the
 * re-read and the admin refresh; an AccessTrade, Optimise or Impact order as
 * each pull adapter's own mapper leaves it (the Impact pull maps an APPROVED
 * action to approved, a notice would store it as pending). `upsertConversion`:
 * the add-conversion route's payload (a negative id from the order digest, the
 * provider identity under its own namespace, always pending, with the route's
 * audit hook as `afterApplyInTransaction`), and the tasks sweep's replay of a
 * stored row as approved (`changeConversionPaid`). The service is also built
 * with no lifecycle service, which sends the whole-row upsert.
 *
 * KEPT, per step: the call; what it answered or threw; the Nest log lines;
 * the calls the stand-ins received, with their arguments; the driver commands
 * on every collection of the step's database (none is left out); and the rows
 * left behind (conversions, ledger lines, transitions, quarantines, outbox).
 * The harness keeps a sort as ordered `[key, direction]` pairs, `inTransaction`
 * and the commit and abort rows, and numbers generated ids by first appearance
 * in the step (see `./testing/conversion-ingest-recording.ts`). The stored rows
 * are recorded with their keys sorted: MongoDB writes the fields of an upserted
 * document in an order that changes from one server run to the next.
 *
 * REAL: the service, the conversion lifecycle (its legacy writer, the one
 * production runs today, and, for the `v2` steps, its task-v2 writer, which
 * opens a MongoDB transaction), the helpers under `withdraw/` (cashback lock,
 * partner reversal line, purchase terms and upsize snapshots), the Shopee shop
 * stamp, the flagged programme hold service, and the pull adapters' mappers.
 * STUBBED, with every call recorded: analytics, notifications, the provisional
 * score, sponsor attribution, tracking taps, the partner order notice log (the
 * pull never calls it, so its list is empty in every step), the rejection
 * reason queue, the task-v2 transaction gate, the revision fence, the exchange
 * rate lookup, the scheduler write fence and the add-conversion route's audit
 * hook (`AdminActivityService.appendRequired`).
 *
 * Guard configuration: CONVERSION_UPDATE_GUARD_ENABLED is recorded both ways.
 * Off (unset), the legacy writer cannot first-save a provider-identity order
 * (AccessTrade, Optimise, Impact fail with code 54, #6501: 100a, 115a, 121a);
 * Involve's first save works (01) and its repeat and approval too (02, 03). On,
 * every network step runs (the default of `pullNetwork`) and so do 01a, 02a and
 * 03a. A write made under the scheduler write fence has the guard on whatever
 * the switch says (169).
 *
 * The write fence is a stand-in (the lock service is another module). It is
 * run through `runWithWriteFence`, so `currentWriteFence()` answers it as it
 * does in a pull job's run, and records each call it gets (`assertHeld`, or
 * `assertInSession` with a boolean for the session). `lostAt` makes one call
 * refuse as a fence whose lock changed hands does. A legacy run calls it 3
 * times and a 4th for the last lock's short transaction; a task-v2 run calls
 * it once in the lifecycle's transaction, and again for the last lock's.
 *
 * Rivals (240 to 246c): a second connection that does not monitor commands
 * writes a row, or a take-back line, just before the store call the step names,
 * so a duplicate key and a lost race are reached on purpose and the rival's
 * write is no command of the step. MongoDB gives a duplicate key only where the
 * key was visible to nobody: a key written after a transaction's snapshot is a
 * write conflict, which the driver retries itself, and the insert-only first
 * write of the guarded legacy path matches the rival's row instead of failing.
 * The branches that read the winner back (`lose`) and the lifecycle's retry of
 * a duplicate key from the take-back hook (`code: 11000`) are therefore reached
 * with the engine's own error code injected (243b, 243c, 245, 245a). So is the
 * duplicate key of the task-v2 transaction's own conversion write (246 to 246c):
 * the lifecycle reads the merchant order's claim, runs the transaction again
 * once when the claim is this order's own, parks the order when another order
 * holds it (246a, 246b), and lets an unrelated duplicate reach the caller (246c).
 *
 * Numbers: 01 to 24 statuses, lock, take-back and restore; 30 to 49 attribution,
 * holds and the no-click rule; 50 to 56 activations; 57 a changed identity; 58
 * to 64 members; 65 to 69 prices; 70 to 80 stamps and holds; 86 to 87 the
 * merchant order claim; 100 to 124 AccessTrade, Optimise and Impact; 130 to
 * 137 store failures; 140 to 151 task-v2; 160 to 181 the write fence; 200 to
 * 217 `upsertConversion`; 220 to 225 the whole-row upsert; 240 to 246c rivals.
 * A step's clock is 12:00 on 17 Nov 2026 in Bangkok plus its own number in
 * minutes (a letter suffix shares its number's clock). Every id is synthetic,
 * hosts end in `example.test`, Involve's zone-less stamps are built from an
 * instant (so no recording depends on the time zone), and the clock and the
 * environment variables are set per step and restored in `finally`. A failed
 * step does not stop the later steps of its test: every failure is listed when
 * the test ends.
 *
 * Not recorded here: the postback entry points (Part 1), and the admin paths
 * release, keep, keep-note and claim attach (Part 3). The merchant-order claim
 * of a network order cannot be reached by a pull either: the AccessTrade,
 * Optimise and Impact mappers carry no `adv_sub*` field.
 */
externalPostgresConfigured();
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

/** What a step may set; see `pull` and `upsert`. */
type Options = {
  kind?: ServiceKind;
  env?: Env;
  /** Stored state made through the service before the step, no env. */
  stage?: () => Promise<void>;
  /** The world the step starts from. */
  world?: World;
  fx?: number | null;
  /** One store call that fails, as a one-shot rejection before the driver. */
  fail?: Fail;
  /** A rival writer that acts just before one store call. */
  rival?: Rival;
  /** Run inside a scheduler write fence; `lostAt` is the fence call that refuses. */
  fence?: { lostAt?: number };
};

describePostgres(
  'conversion ingest partner pull and upsertConversion, recorded on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(240_000);
    let fxRate: number | null = 0.74;
    let tapSnapshot: Row | undefined;

    const rig = useIngestRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-pull`,
      schemaPrefix: 'recorded_ingest_pull',
      fxToUsd: mockFxToUsd,
      fxRate: () => fxRate,
      tapSnapshot: () => tapSnapshot,
      callKeys: [
        'analytics',
        'notifications',
        'provisionalScore',
        'sponsorAttribution',
        'trackingTaps',
        'partnerNotices',
        'rejectionReasons',
        'revisionFence',
        'durableJournalRequired',
        'assertReady',
        'enabledForIngestion',
        'fx',
        'writeFence',
        'adminActivity',
      ],
      sortCopiedRowKeys: true,
    });
    const {
      pool,
      schema,
      readConversions,
      calls,
      replay,
      withEnv,
      withFailure,
      withRival,
      seed,
      pick,
      stages,
      setRow,
    } = rig;

    /** Reset and seed the world, then run the stage that stores earlier state. */
    async function start(options: Options) {
      await seed(options.world ?? {});
      fxRate = 0.74;
      await options.stage?.();
    }

    /**
     * Runs `run` as a scheduler job's run does: inside a write fence. The fence
     * is a stand-in (the lock service is another module) whose every call is
     * recorded, with a boolean for the session; `lostAt` makes that call, and
     * only that call, refuse as a fence whose lock changed hands does.
     */
    const fenced = (
      fence: Options['fence'],
      run: () => Promise<unknown>,
    ): Promise<unknown> => {
      if (!fence) return run();
      let seen = 0;
      const check = () => {
        seen += 1;
        if (fence.lostAt === seen) throw new WriteFenceLostError();
      };
      const stub: WriteFence = {
        assertInSession: async (session) => {
          calls.writeFence.push({
            call: 'assertInSession',
            session: session !== undefined && session !== null,
          });
          check();
        },
        assertHeld: async () => {
          calls.writeFence.push({ call: 'assertHeld' });
          check();
        },
      };
      return runWithWriteFence(stub, run);
    };

    // ------------------------------------------------------- Involve rows

    /**
     * Involve sends zone-less local stamps; the row names the instant and the
     * call sends the stamp built from it, so a recording does not depend on the
     * time zone of the run (the same rule as the postback suite's `wire`).
     */
    const wireRow = (row: Row): Row => ({
      ...row,
      ...(row.datetime_conversion instanceof Date
        ? { datetime_conversion: stamp(row.datetime_conversion) }
        : {}),
    });

    /** An Involve order as the pull reads it: the member tagged, the offer minted. */
    const p = (over: Row = {}): Row => ({
      conversion_id: 7001,
      offer_id: 10,
      merchant_id: 77,
      offer_name: 'Synthetic Shop',
      datetime_conversion: PURCHASE,
      conversion_status: 'pending',
      currency: 'THB',
      sale_amount: 1250.5,
      payout: 37.55,
      aff_sub1: tag(USER),
      ...over,
    });

    /** Involve: one `upsertFromAuthoritativePull` step. */
    const pull = (
      name: string,
      note: string,
      row: Row,
      options: Options = {},
    ) =>
      replay(
        name,
        {
          method: 'upsertFromAuthoritativePull',
          note,
          source: 'involve',
          kind: options.kind ?? 'legacy',
          env: options.env ?? {},
          ...(options.fence ? { fence: options.fence } : {}),
          row,
        },
        () => {
          fxRate = options.fx === undefined ? 0.74 : options.fx;
          return caught(() =>
            withEnv(options.env ?? {}, () =>
              withRival(options.rival, () =>
                withFailure(options.fail, () =>
                  fenced(options.fence, () =>
                    pick(options.kind ?? 'legacy').upsertFromAuthoritativePull(
                      wireRow(row),
                      'involve',
                    ),
                  ),
                ),
              ),
            ),
          );
        },
        () => start(options),
      );

    /** Store a row the way production does: through the pull. */
    const stagePull =
      (row: Row, env: Env = {}, kind: ServiceKind = 'legacy') =>
      async () => {
        await withEnv(env, () =>
          pick(kind).upsertFromAuthoritativePull(wireRow(row), 'involve'),
        );
      };

    beforeEach(() => {
      fxRate = 0.74;
      tapSnapshot = undefined;
      for (const key of ENV_KEYS) delete process.env[key];
    });

    // ------------------------------------------------- Involve: statuses

    it('records Involve first, repeated and changed statuses', async () => {
      await pull(
        '01-first-pending-order-of-a-member-with-a-link',
        'matched mint, THB, legacy writer, guard unset',
        p(),
      );
      await pull(
        '01a-update-guard-on-first-save-of-a-pending-order',
        'guard on, nothing stored yet',
        p(),
        { env: GUARD },
      );
      await pull(
        '02-the-same-pending-order-again-is-one-effect',
        'duplicate outcome',
        p(),
        { stage: stagePull(p()) },
      );
      await pull(
        '02a-update-guard-on-repeat-of-a-pending-order',
        'guard on, duplicate outcome',
        p(),
        { stage: stagePull(p(), GUARD), env: GUARD },
      );
      await pull(
        '03-stored-pending-order-then-approved',
        'approval stamps the approval time and the partner word',
        p({ conversion_status: 'approved' }),
        { stage: stagePull(p()) },
      );
      await pull(
        '03a-update-guard-on-approval-of-a-stored-pending-order',
        'guard on',
        p({ conversion_status: 'approved' }),
        { stage: stagePull(p(), GUARD), env: GUARD },
      );
      await pull(
        '04-first-seen-approval-is-stored-approved',
        'the pull is authoritative: no hold for the first approval, the time is stamped for a row this pull first stored',
        p({ conversion_id: 7002, conversion_status: 'approved' }),
      );
      await pull(
        '05-first-seen-paid-word-is-stored-approved-with-the-paid-time',
        'status Paid: folded to approved, the word and the paid time kept',
        p({ conversion_id: 7003, conversion_status: 'Paid' }),
      );
      await pull(
        '06-stored-approved-order-then-paid',
        'the paid word stamps the paid time',
        p({ conversion_status: 'paid' }),
        { stage: stagePull(p({ conversion_status: 'approved' })) },
      );
      await pull(
        '07-approval-of-a-stored-approved-order-writes-nothing-new',
        'duplicate outcome, the word is already approved',
        p({ conversion_status: 'approved' }),
        { stage: stagePull(p({ conversion_status: 'approved' })) },
      );
      await pull(
        '08-stored-pending-order-then-rejected',
        'the partner note goes to the rejection reason queue',
        p({
          conversion_status: 'rejected',
          affiliate_remarks: 'Order cancelled by the store',
        }),
        { stage: stagePull(p()) },
      );
      await pull(
        '08a-first-seen-rejection-is-stored',
        'a rejected order the pull sees first: stored rejected, the note goes to the reason queue',
        p({
          conversion_status: 'rejected',
          affiliate_remarks: 'Order cancelled by the store',
        }),
      );
      await pull(
        '09-rejection-of-a-stored-approved-order-lands-with-the-line-off',
        'reversal switch off',
        p({ conversion_status: 'rejected' }),
        { stage: stagePull(p({ conversion_status: 'approved' })) },
      );
      await pull(
        '09c-row-with-no-conversion-id-is-not-stored',
        'the pull reads its way to the write and the write answers null',
        p({ conversion_id: undefined }),
      );
      await pull(
        '10-approval-of-a-stored-rejected-order-lands',
        'the pull is authoritative: a rejected order may be approved again',
        p({ conversion_status: 'approved' }),
        {
          stage: stages(
            stagePull(p()),
            stagePull(p({ conversion_status: 'rejected' })),
          ),
        },
      );
      await pull(
        '11-pending-after-approved-is-refused',
        'a backwards move is ignored and recorded as a dismissed quarantine',
        p(),
        { stage: stagePull(p({ conversion_status: 'approved' })) },
      );
      await pull(
        '12-pending-after-rejected-is-refused',
        'a backwards move is ignored',
        p(),
        { stage: stagePull(p({ conversion_status: 'rejected' })) },
      );
      await pull(
        '13-approved-word-after-paid-moves-the-word-back',
        'partner_status is the last word, the paid time stays',
        p({ conversion_status: 'approved' }),
        { stage: stagePull(p({ conversion_status: 'paid' })) },
      );
      await pull(
        '13a-word-is-trimmed-and-lower-cased',
        'Approved with padding',
        p({ conversion_status: ' Approved ' }),
        { stage: stagePull(p()) },
      );
      await pull(
        '13b-pulled-row-with-internal-fields-has-them-stripped',
        'a feed cannot set the owner, the receipt, the word, the lock, the hold records, the take-back marker or the source: every internal field is dropped before any check',
        p({
          conversion_status: 'approved',
          source: 'optimise',
          user_id: USER2,
          attribution_source: 'gototrack',
          activation_event_id: ACTIVATION,
          partner_status: 'paid',
          partner_paid_at: new Date('2026-11-16T06:00:00.000Z'),
          partner_approved_at: new Date('2026-11-16T05:00:00.000Z'),
          locked_cashback: 999,
          locked_payout: 999,
          locked_at: new Date('2026-11-16T05:00:00.000Z'),
          hold_release: {
            at: new Date('2026-11-16T05:00:00.000Z'),
            by: 'forger',
            reason: 'unmatched_attribution',
          },
          hold_keep: {
            at: new Date('2026-11-16T05:00:00.000Z'),
            by: 'forger',
            note: 'forged',
          },
          programme_cashback_held_at: new Date('2026-11-16T05:00:00.000Z'),
          partner_reversal_open_at: new Date('2026-11-16T05:00:00.000Z'),
          partner_reversal_count: 1,
          order_number_keys: ['forged'],
          referral_bonus_payout_key: 'forged',
          flag_source: 'admin',
        }),
      );
      await pull(
        '13c-a-keep-stamp-in-the-pulled-raw-is-dropped',
        'a partner payload never carries the Keep stamp: raw.hold_kept_* is dropped',
        p({
          raw: {
            conversion_id: 7001,
            hold_kept_at: '2026-11-16T05:00:00.000Z',
            hold_kept_by: 'forger',
            hold_kept_note: 'forged',
          },
        }),
      );
      await pull(
        '13d-a-forged-manual-offer-source-in-the-feed-row-is-no-receipt',
        'attribution_source shop_detail_manual on an order of a member with no link: it is stripped before the checks, so the order is held',
        p({
          aff_sub1: tag(USER2),
          conversion_status: 'approved',
          attribution_source: 'shop_detail_manual',
        }),
      );
    });

    // ------------------------------------------------- Involve: lock and line

    it('records the cashback lock and the partner reversal on Involve pulls', async () => {
      await pull(
        '14-lock-after-the-write-that-confirms-an-order',
        'lock on; payout 37.58, fee 30%: 26.306 is cut to 26.30, not rounded to 26.31',
        p({ conversion_status: 'approved', payout: 37.58 }),
        { stage: stagePull(p({ payout: 37.58 })), env: LOCK },
      );
      await pull(
        '14a-lock-on-a-first-seen-approval',
        'lock on, nothing stored before the write',
        p({ conversion_id: 7002, conversion_status: 'approved' }),
        { env: LOCK },
      );
      await pull(
        '15-lock-before-the-write-on-a-confirmed-order',
        'lock on, the order is rejected after it was confirmed',
        p({ conversion_status: 'rejected' }),
        { stage: stagePull(p({ conversion_status: 'approved' })), env: LOCK },
      );
      await pull(
        '16-lock-skips-an-order-with-a-stored-payout-of-zero',
        'payout 0',
        p({ conversion_status: 'approved', payout: 0 }),
        { stage: stagePull(p({ payout: 0 })), env: LOCK },
      );
      await pull(
        '17-lock-write-fails-and-is-swallowed',
        'the lock write rejects, the order is still written',
        p({ conversion_status: 'approved' }),
        {
          stage: stagePull(p()),
          env: LOCK,
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) => {
              const { sql } = query.getUpdate() as { sql: string };
              return /\blocked_cashback\s*=\s*\$/i.test(sql);
            },
          },
        },
      );
      const approved = stagePull(p({ conversion_status: 'approved' }));
      await pull(
        '18-rejection-of-a-confirmed-order-writes-a-take-back-line',
        'line on',
        p({ conversion_status: 'rejected' }),
        { stage: approved, env: REVERSAL },
      );
      await pull(
        '18a-take-back-cuts-the-amount-to-two-decimals',
        'payout 37.58, fee 30%: 26.306 is cut to 26.30, not rounded to 26.31',
        p({ conversion_status: 'rejected', payout: 37.58 }),
        {
          stage: stagePull(p({ conversion_status: 'approved', payout: 37.58 })),
          env: REVERSAL,
        },
      );
      // No saved terms (the order was first stored before any fee existed), so
      // the take-back prices the order from the fee read now, and its own cut
      // is the one that applies.
      await pull(
        '18b-take-back-of-an-order-saved-without-terms-cuts-the-amount-to-two-decimals',
        'payout 37.58, fee 30% read at the notice: 26.306 is cut to 26.30, not rounded to 26.31',
        p({ conversion_status: 'rejected', payout: 37.58 }),
        {
          world: { ...plus({}), fee: null },
          stage: stages(
            stagePull(p({ conversion_status: 'approved', payout: 37.58 })),
            async () => {
              await storePgFeeStructureRows(toPgExecutor(pool()), schema(), [
                {
                  system: 30,
                  max_cap: 100000,
                },
              ]);
            },
          ),
          env: REVERSAL,
        },
      );
      await pull(
        '19-second-rejection-while-the-take-back-is-open-is-refused',
        'take_back_repeat',
        p({ conversion_status: 'rejected' }),
        {
          stage: stages(
            approved,
            stagePull(p({ conversion_status: 'rejected' }), REVERSAL),
          ),
          env: REVERSAL,
        },
      );
      await pull(
        '20-paid-then-reversed-order-takes-the-money-back',
        'paid word, paid-only cut-over',
        p({ conversion_status: 'rejected' }),
        {
          stage: stagePull(p({ conversion_status: 'paid' })),
          env: {
            ...REVERSAL,
            PAID_ONLY_WITHDRAW_FROM: '2026-11-01T00:00:00.000Z',
          },
        },
      );
      await pull(
        '21-take-back-is-skipped-for-a-currency-the-ledger-does-not-use',
        'stored EUR',
        p({ conversion_status: 'rejected' }),
        {
          stage: stages(
            approved,
            setRow({ conversion_id: 7001 }, { currency: 'EUR' }),
          ),
          env: REVERSAL,
        },
      );
      await pull(
        '22-take-back-line-write-fails-and-the-pull-row-is-not-saved',
        'create rejects',
        p({ conversion_status: 'rejected' }),
        {
          stage: approved,
          env: REVERSAL,
          fail: { collection: 'walletadjustments', op: 'create' },
        },
      );
      await pull(
        '23-approval-after-a-take-back-restores-the-money',
        'only the authoritative pull restores: a credit line, the marker is closed; payout 37.58, the amount is the take-back line, cut not rounded',
        p({ conversion_status: 'approved', payout: 37.58 }),
        {
          stage: stages(
            stagePull(p({ conversion_status: 'approved', payout: 37.58 })),
            stagePull(
              p({ conversion_status: 'rejected', payout: 37.58 }),
              REVERSAL,
            ),
          ),
          env: REVERSAL,
        },
      );
      await pull(
        '23a-restore-is-skipped-when-the-take-back-line-is-missing',
        'marker open, no line',
        p({ conversion_status: 'approved' }),
        {
          stage: stages(
            approved,
            setRow(
              { conversion_id: 7001 },
              {
                partner_reversal_open_at: new Date('2026-11-16T06:00:00.000Z'),
                partner_reversal_count: 1,
              },
            ),
          ),
          env: REVERSAL,
        },
      );
      await pull(
        '23b-approval-with-the-line-switch-off-reads-nothing',
        'switch unset, an order with no take-back',
        p({ conversion_status: 'approved' }),
        { stage: approved },
      );
      await pull(
        '24-rejection-of-a-pending-order-is-not-a-take-back',
        'line on, not confirmed',
        p({ conversion_status: 'rejected' }),
        { stage: stagePull(p()), env: REVERSAL },
      );
    });

    // ------------------------------------------------- Involve: attribution

    /** An order of USER2 attached to the member by a reviewed claim. */
    const claimRow = (user: typeof USER, over: Row = {}): Row => ({
      conversion_id: 7001,
      source: 'involve',
      offer_id: 10,
      merchant_id: 77,
      user_id: user,
      aff_sub1: tag(user),
      conversion_status: 'pending',
      attribution_source: 'member_claim',
      currency: 'THB',
      payout: 37.55,
      sale_amount: 1250.5,
      datetime_conversion: PURCHASE,
      createdAt: PURCHASE,
      updatedAt: PURCHASE,
      ...over,
    });

    /** An approved order of another member that already holds a merchant order. */
    const orderHeldByAnother = (orderId: string): Row => ({
      // Fixed, so the seeded row sorts before the row the step saves.
      _id: oid('e1', 1),
      conversion_id: 6999,
      source: 'involve',
      offer_id: 10,
      merchant_id: 77,
      user_id: OTHER,
      aff_sub1: tag(OTHER),
      conversion_status: 'approved',
      adv_sub2: orderId,
      currency: 'THB',
      payout: 12,
      sale_amount: 400,
      datetime_conversion: PURCHASE,
      createdAt: PURCHASE,
      updatedAt: PURCHASE,
    });

    /** Two GoGoTrack activations of USER, for an order that names another one. */
    const ACTIVATION_2 = oid('b1', 4);
    const activationOf = (id: typeof ACTIVATION): Row => ({
      _id: id,
      user_id: USER.toHexString(),
      merchant_id: 'synthetic-merchant',
      offer_id: 10,
      network_merchant_id: 77,
      source: 'gototrack',
      deeplink: 'https://go.example.test/a',
      createdAt: MINT_AT,
    });
    const twoActivations = plus({
      activations: [activationOf(ACTIVATION), activationOf(ACTIVATION_2)],
    });

    /** A held order, stored the way production stores it: by a postback. */
    const stagePostback =
      (over: Record<string, string | undefined> = {}, env: Env = {}) =>
      async () => {
        await withEnv(env, () =>
          pick('legacy').upsertFromPostback({
            conversion_id: '7001',
            offer_id: '10',
            offer_name: 'Synthetic Shop',
            datetime_conversion: stamp(PURCHASE),
            payout: '37.55',
            sale_amount: '1250.5',
            aff_sub: tag(USER),
            ...over,
          }),
        );
      };
    const mintAdded = (user: typeof USER) => async () => {
      await storePgLinkRows(toPgExecutor(pool()), schema(), [
        mint(user, 10, 77),
      ]);
    };
    const NO_CLICK: Env = { PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED: '1' };

    it('records the attribution and trust checks on Involve pulls', async () => {
      await pull(
        '30-no-issued-link-for-the-member-and-shop-is-held',
        'member without a mint',
        p({ aff_sub1: tag(USER2) }),
      );
      await pull(
        '30a-link-issued-under-the-relinked-card-matches',
        'provider id 21, catalogue 20',
        p({ offer_id: 21, merchant_id: 88 }),
        {
          world: plus({
            offers: [
              {
                source: 'involve',
                offer_id: 20,
                merchant_id: 88,
                provider_offer_id: 21,
                currency: 'THB',
              },
            ],
            mints: [mint(USER, 20, 88)],
          }),
        },
      );
      await pull(
        '31-offer-missing-from-the-catalogue-is-held',
        'offer 12, merchant 99: not in the catalogue',
        p({ offer_id: 12, merchant_id: 99 }),
      );
      await pull(
        '32-row-with-no-merchant-id-is-held-without-a-link-read',
        'merchant_id absent: the link check answers no before it reads',
        p({ merchant_id: undefined }),
      );
      await pull(
        '33-no-member-tag-is-held-as-an-unattributed-link',
        'no aff_sub1',
        p({ aff_sub1: undefined }),
      );
      await pull(
        '33a-unattributed-order-again-does-not-tell-analytics-twice',
        'duplicate outcome: nothing was applied, so no orphan event',
        p({ aff_sub1: undefined }),
        { stage: stagePull(p({ aff_sub1: undefined })) },
      );
      await pull(
        '34-guest-tag-is-held-as-an-unattributed-guest',
        'user_id:guest',
        p({ aff_sub1: 'user_id:guest' }),
      );
      await pull(
        '35-claim-attached-order-is-matched-without-a-link',
        'member_claim row stored',
        p({ aff_sub1: tag(USER2) }),
        { world: plus({ conversions: [claimRow(USER2)] }) },
      );
      await pull(
        '36-pull-confirms-the-hold-of-a-first-seen-approval',
        'SEC-9 unconfirmed_first_approval: released by the pull, flag cleared, receipt written',
        p({ conversion_id: 7002, conversion_status: 'approved' }),
        {
          stage: stagePostback({ conversion_id: '7002', status: 'approved' }),
        },
      );
      await pull(
        '36a-pull-of-an-order-it-already-released-keeps-its-receipt',
        'released by the pull an hour ago and read again: the order is not held, so no second receipt and the release record in raw is not rewritten',
        p({ conversion_id: 7002, conversion_status: 'approved' }),
        {
          stage: stages(
            stagePostback({ conversion_id: '7002', status: 'approved' }),
            stagePull(
              p({ conversion_id: 7002, conversion_status: 'approved' }),
            ),
            async () => {
              jest.setSystemTime(new Date(Date.now() + 60 * 60_000));
            },
          ),
        },
      );
      const oldPurchase = new Date('2026-10-20T05:00:00.000Z');
      await pull(
        '37-pull-confirms-the-hold-of-a-purchase-dated-before-the-first-link',
        'SEC-9 predates_mint: released by the pull',
        p({
          conversion_status: 'approved',
          datetime_conversion: oldPurchase,
        }),
        {
          stage: stagePostback({ datetime_conversion: stamp(oldPurchase) }),
        },
      );
      await pull(
        '37a-purchase-dated-before-the-first-link-is-not-held-by-the-pull',
        'only a postback judges the purchase date against the first link',
        p({ datetime_conversion: oldPurchase }),
      );
      await pull(
        '38-pull-keeps-the-hold-of-another-reason',
        'unmatched_attribution stays held: the pull confirms only a SEC-9 hold',
        p({ aff_sub1: tag(USER2) }),
        { stage: stagePull(p({ aff_sub1: tag(USER2) })) },
      );
      await pull(
        '38a-pull-rejection-of-a-held-order-keeps-the-hold',
        'a row still held is not moved by a rejection',
        p({ aff_sub1: tag(USER2), conversion_status: 'rejected' }),
        { stage: stagePull(p({ aff_sub1: tag(USER2) })) },
      );
      await pull(
        '39-held-order-whose-member-now-has-a-link-is-read-again',
        'unmatched_attribution hold, a link was issued since',
        p({ aff_sub1: tag(USER2), conversion_status: 'approved' }),
        {
          stage: stages(
            stagePull(p({ aff_sub1: tag(USER2) })),
            mintAdded(USER2),
          ),
        },
      );
      const release = {
        hold_release: {
          at: new Date('2026-11-16T05:00:00.000Z'),
          by: 'synthetic-reviewer',
          reason: 'unmatched_attribution',
        },
      };
      const released = stages(
        stagePull(p({ aff_sub1: tag(USER2) })),
        setRow(
          { conversion_id: 7001 },
          { ...release, conversion_status: 'pending', flagged: false },
        ),
      );
      await pull(
        '40-pull-counts-the-receipt-of-a-reviewed-release',
        'the member has no link; the receipt matches the row',
        p({ aff_sub1: tag(USER2), conversion_status: 'approved' }),
        { stage: released },
      );
      await pull(
        '40a-pulled-tag-of-another-member-than-the-receipt-is-quarantined',
        'the receipt is USER2s, the pulled tag names OTHER: the receipt does not count and the identity conflicts',
        p({ aff_sub1: tag(OTHER), conversion_status: 'approved' }),
        { stage: released },
      );
      await pull(
        '40b-pull-rejection-of-a-released-order-lands',
        'released order, rejected',
        p({ aff_sub1: tag(USER2), conversion_status: 'rejected' }),
        { stage: released },
      );
      await pull(
        '40c-pull-counts-the-receipt-of-a-reviewed-release-on-a-row-still-held',
        'the receipt stands but the row is still quarantined: the pull clears the flag and the order moves on',
        p({ aff_sub1: tag(USER2), conversion_status: 'approved' }),
        {
          stage: stages(
            stagePull(p({ aff_sub1: tag(USER2) })),
            setRow({ conversion_id: 7001 }, release),
          ),
        },
      );
    });

    // ------------------------------------------------- Involve: no click record

    it('records the orders the pull accepts for lack of a click record', async () => {
      const noMints = plus({ dropMints: true });
      const accepted = p({
        aff_sub1: tag(USER2),
        conversion_status: 'approved',
      });
      await pull(
        '41-switch-on-accepts-an-approved-order-of-a-live-member',
        'no mint, USER2 live: receipt authoritative_pull_no_click',
        accepted,
        { world: noMints, env: NO_CLICK },
      );
      await pull(
        '41a-switch-on-accepts-a-pending-order-of-a-live-member',
        'status pending',
        p({ aff_sub1: tag(USER2) }),
        { world: noMints, env: NO_CLICK },
      );
      await pull(
        '41b-accepted-order-again-keeps-its-receipt',
        'repeat',
        accepted,
        {
          world: noMints,
          env: NO_CLICK,
          stage: stagePull(accepted, NO_CLICK),
        },
      );
      await pull(
        '41c-switch-turned-off-later-the-receipt-still-counts',
        'the stored receipt keeps the order matched',
        accepted,
        { world: noMints, stage: stagePull(accepted, NO_CLICK) },
      );
      // The reverse of 41c, and the rule's rollout effect: the order was stored
      // while the switch was off (held for lack of a click, as 42 holds it) and
      // the switch is on when it is pulled again.
      await pull(
        '41d-switch-turned-on-later-lifts-the-hold-of-a-stored-unmatched-order',
        'held with the switch off, pulled again with it on: accepted, the flag cleared, the receipt written, held_before=yes',
        accepted,
        { world: noMints, env: NO_CLICK, stage: stagePull(accepted) },
      );
      await pull(
        '41e-update-guard-on-switch-turned-on-later-lifts-the-hold',
        'the same with the update guard on both times',
        accepted,
        {
          world: noMints,
          env: { ...NO_CLICK, ...GUARD },
          stage: stagePull(accepted, GUARD),
        },
      );
      await pull(
        '42-switch-off-holds-the-order-and-reads-no-member',
        'switch unset',
        accepted,
        { world: noMints },
      );
      await pull(
        '43-erased-member-is-not-accepted',
        'anonymized account',
        p({ aff_sub1: tag(ERASED), conversion_status: 'approved' }),
        { world: noMints, env: NO_CLICK },
      );
      await pull(
        '44-disabled-member-is-not-accepted',
        'disabled: true',
        p({ aff_sub1: tag(DISABLED), conversion_status: 'approved' }),
        { world: noMints, env: NO_CLICK },
      );
      await pull(
        '45-merged-member-is-not-accepted',
        'merged_into_user_id',
        p({ aff_sub1: tag(MERGED), conversion_status: 'approved' }),
        { world: noMints, env: NO_CLICK },
      );
      await pull(
        '46-member-with-no-account-row-is-not-accepted',
        'no users row',
        p({ aff_sub1: tag(NO_ACCOUNT), conversion_status: 'approved' }),
        { world: noMints, env: NO_CLICK },
      );
      await pull(
        '47-rejected-order-is-not-accepted-and-reads-no-member',
        'the partner turned it down',
        p({ aff_sub1: tag(USER2), conversion_status: 'rejected' }),
        { world: noMints, env: NO_CLICK },
      );
      await pull(
        '48-guest-tag-is-not-accepted-and-reads-no-member',
        'no member to credit',
        p({ aff_sub1: 'user_id:guest', conversion_status: 'approved' }),
        { world: noMints, env: NO_CLICK },
      );
      await pull(
        '49-order-a-person-kept-is-not-accepted',
        'hold_keep stands',
        accepted,
        {
          world: noMints,
          env: NO_CLICK,
          stage: stages(
            stagePull(accepted),
            setRow(
              { conversion_id: 7001 },
              {
                hold_keep: {
                  at: new Date('2026-11-16T05:00:00.000Z'),
                  by: 'synthetic-reviewer',
                  note: 'kept for review',
                },
              },
            ),
          ),
        },
      );
    });

    // ------------------------------------------------- Involve: activations

    it('records the activation receipt checks on Involve pulls', async () => {
      const activation = (over: Row = {}): Row => ({
        _id: ACTIVATION,
        user_id: USER.toHexString(),
        merchant_id: 'synthetic-merchant',
        offer_id: 10,
        network_merchant_id: 77,
        source: 'gototrack',
        deeplink: 'https://go.example.test/a',
        createdAt: MINT_AT,
        ...over,
      });
      const manualOffer: Row = {
        source: 'manual',
        offer_id: 900001,
        merchant_id: 900001,
        provider_offer_id: 10,
        provider_merchant_id: 77,
        currency: 'THB',
      };
      const manualActivation = (over: Row = {}): Row => ({
        _id: MANUAL_ACTIVATION,
        user_id: USER.toHexString(),
        merchant_id: 'synthetic-manual',
        offer_id: 900001,
        network_merchant_id: 77,
        provider_offer_id: 10,
        provider_merchant_id: 77,
        catalog_offer_id: 900001,
        catalog_offer_source: 'manual',
        catalog_max_cap: 200,
        catalog_currency: 'THB',
        catalog_policy_version: 1,
        source: 'shop_detail_manual',
        deeplink: 'https://go.example.test/m',
        expires_at: new Date('2026-12-17T05:00:00.000Z'),
        createdAt: MINT_AT,
        ...over,
      });
      await pull(
        '50-activation-of-the-same-member-stamps-the-receipt',
        'gototrack activation',
        p({ aff_sub2: ACTIVATION.toHexString() }),
        { world: plus({ activations: [activation()] }) },
      );
      await pull(
        '51-activation-of-another-member-is-held',
        'activation_user_mismatch',
        p({ aff_sub2: ACTIVATION.toHexString() }),
        {
          world: plus({
            activations: [activation({ user_id: OTHER.toHexString() })],
          }),
        },
      );
      await pull(
        '52-activation-id-that-resolves-to-nothing-is-held',
        'activation_receipt_unresolved',
        p({ aff_sub2: MISSING_ACTIVATION.toHexString() }),
        { world: plus({ activations: [activation()] }) },
      );
      await pull(
        '53-manual-offer-activation-matches-without-a-link',
        'manual receipt, live',
        p({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: plus({
            offers: [manualOffer],
            activations: [manualActivation()],
            dropMints: true,
          }),
        },
      );
      await pull(
        '54-manual-offer-activation-that-expired-is-held',
        'activation_expired',
        p({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: plus({
            offers: [manualOffer],
            activations: [
              manualActivation({
                expires_at: new Date('2026-11-16T05:00:00.000Z'),
              }),
            ],
          }),
        },
      );
      await pull(
        '55-manual-offer-without-a-receipt-is-held',
        'manual_activation_receipt_required',
        p(),
        { world: plus({ offers: [manualOffer] }) },
      );
      await pull(
        '56-manual-offer-repeat-after-expiry-recovers-the-stored-receipt',
        'stored attribution recovered',
        p({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: plus({
            offers: [manualOffer],
            activations: [manualActivation()],
          }),
          stage: stages(
            stagePull(p({ aff_sub2: MANUAL_ACTIVATION.toHexString() })),
            async () => {
              await pool().query(
                `UPDATE "${schema()}".gogosense_activation_events SET expires_at = $1 WHERE id = $2`,
                [
                  new Date('2026-11-16T05:00:00.000Z'),
                  MANUAL_ACTIVATION.toHexString(),
                ],
              );
            },
          ),
        },
      );
    });

    // ------------------------------------- Involve: a changed identity

    it('records a pulled row that names another member or offer than the stored one', async () => {
      const world = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 20,
            merchant_id: 88,
            currency: 'THB',
          },
        ],
        mints: [mint(USER2, 10, 77), mint(USER, 20, 88)],
      });
      const stage = stagePull(p());
      await pull(
        '57-legacy-pulled-row-of-another-member-is-quarantined',
        'same conversion_id, aff_sub1 of another member: immutable_attribution_conflict',
        p({ aff_sub1: tag(USER2) }),
        { world, stage },
      );
      await pull(
        '57a-legacy-pulled-row-of-another-offer-is-quarantined',
        'same conversion_id, offer 20 instead of 10: immutable_attribution_conflict',
        p({ offer_id: 20, merchant_id: 88 }),
        { world, stage },
      );
      await pull(
        '57b-legacy-pulled-row-naming-another-activation-is-quarantined',
        'same conversion_id, a second activation of the same member: immutable_attribution_conflict',
        p({ aff_sub2: ACTIVATION_2.toHexString() }),
        {
          world: twoActivations,
          stage: stagePull(p({ aff_sub2: ACTIVATION.toHexString() })),
        },
      );
    });

    // -------------------------------------------------- Involve: members

    it('records the owner and market reads on Involve pulls', async () => {
      await pull(
        '58-order-of-a-merged-member-lands-on-the-kept-account',
        'one hop',
        p({ aff_sub1: tag(MERGED) }),
      );
      await pull(
        '58a-claim-attached-order-of-a-merged-member-is-matched',
        'sameMemberAfterMerges on the stored row',
        p({ aff_sub1: tag(MERGED) }),
        { world: plus({ dropMints: true, conversions: [claimRow(USER)] }) },
      );
      await pull(
        '59-order-of-a-member-merged-twice-follows-the-chain',
        'two hops',
        p({ aff_sub1: tag(CHAIN) }),
      );
      await pull(
        '60-merge-chain-that-loops-refuses-the-order',
        'conversion_owner_unresolved: the pull reads it again next run',
        p({ aff_sub1: tag(LOOP_A) }),
      );
      await pull(
        '60a-receipt-of-an-order-held-for-a-member-whose-merge-chain-loops-does-not-count',
        'the stored order of USER carries a reviewed release; the pulled tag names a member whose chain loops: no receipt, the row is refused',
        p({ aff_sub1: tag(LOOP_A), conversion_status: 'approved' }),
        {
          world: plus({
            dropMints: true,
            conversions: [
              {
                conversion_id: 7001,
                source: 'involve',
                offer_id: 10,
                merchant_id: 77,
                user_id: USER,
                aff_sub1: tag(USER),
                conversion_status: 'pending',
                currency: 'THB',
                payout: 37.55,
                sale_amount: 1250.5,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
                hold_release: {
                  at: new Date('2026-11-16T05:00:00.000Z'),
                  by: 'synthetic-reviewer',
                  reason: 'unmatched_attribution',
                },
              },
            ],
          }),
        },
      );
      await pull(
        '60b-receipt-on-a-row-whose-owner-merge-chain-loops-does-not-count',
        'the stored row of LOOP_A carries a reviewed release; the pulled tag names USER, who has no link: the receipt is not read as the same member, the order is held and the identity conflicts',
        p({ aff_sub1: tag(USER), conversion_status: 'approved' }),
        {
          world: plus({
            dropMints: true,
            conversions: [
              {
                conversion_id: 7001,
                source: 'involve',
                offer_id: 10,
                merchant_id: 77,
                user_id: LOOP_A,
                aff_sub1: tag(LOOP_A),
                conversion_status: 'pending',
                currency: 'THB',
                payout: 37.55,
                sale_amount: 1250.5,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
                hold_release: {
                  at: new Date('2026-11-16T05:00:00.000Z'),
                  by: 'synthetic-reviewer',
                  reason: 'unmatched_attribution',
                },
              },
            ],
          }),
        },
      );
      await pull(
        '61-erased-member-keeps-the-order-and-its-market',
        'anonymized account',
        p({ aff_sub1: tag(ERASED) }),
      );
      await pull(
        '62-member-with-no-account-row-gets-no-market',
        'no users row',
        p({ aff_sub1: tag(NO_ACCOUNT) }),
      );
      await pull(
        '63-disabled-member-is-not-read-for-the-flag',
        'disabled: true',
        p({ aff_sub1: tag(DISABLED) }),
      );
      await pull(
        '64-member-of-another-market-stamps-it',
        'market SG',
        p({ aff_sub1: tag(SG) }),
      );
    });

    // ----------------------------------------------- Involve: price reads

    it('records the price read for a currency the ledger does not use', async () => {
      const sgd = p({ currency: 'SGD', payout: 12.345, sale_amount: 412.75 });
      await pull(
        '65-order-in-a-currency-the-ledger-does-not-use-is-priced',
        'SGD at 0.74',
        sgd,
      );
      await pull(
        '66-same-order-again-keeps-the-pinned-rate',
        'rate read from the row, no new quote',
        sgd,
        { stage: stagePull(sgd), fx: 0.5 },
      );
      await pull(
        '67-order-with-no-rate-is-stored-pending-in-its-currency',
        'no quote: the pull defers instead of refusing',
        sgd,
        { fx: null },
      );
      await pull(
        '68-later-pull-prices-the-order-that-waited',
        'fx pending cleared',
        sgd,
        {
          stage: async () => {
            fxRate = null;
            await pick('legacy').upsertFromAuthoritativePull(
              wireRow(sgd),
              'involve',
            );
            fxRate = 0.74;
          },
        },
      );
      // An earlier pull that found no rate (the same stand-in step 68 uses).
      const storedWithNoRate = (row: Row) => async () => {
        fxRate = null;
        await pick('legacy').upsertFromAuthoritativePull(
          wireRow(row),
          'involve',
        );
        fxRate = 0.74;
      };
      // #3097: an unpriced APPROVED order is not ledger money. It is held at
      // pending with the machine flag, and the partner's word is kept.
      const sgdApproved = p({
        currency: 'SGD',
        payout: 12.345,
        sale_amount: 412.75,
        conversion_status: 'approved',
      });
      await pull(
        '67a-approved-order-with-no-rate-is-held-at-pending-and-keeps-the-partners-word',
        'no quote: stored pending with ingest_fx_pending, raw.provider_conversion_status keeps approved',
        sgdApproved,
        { fx: null },
      );
      await pull(
        '68a-later-pull-prices-the-approved-order-that-waited',
        'the pull that finds a rate clears the machine flag and the order is approved',
        sgdApproved,
        { stage: storedWithNoRate(sgdApproved) },
      );
      // A guard that held the order keeps its own reason and its own status.
      const sgdHeld = p({
        aff_sub1: tag(USER2),
        currency: 'SGD',
        payout: 12.345,
        sale_amount: 412.75,
        conversion_status: 'approved',
      });
      await pull(
        '67b-held-order-with-no-rate-keeps-the-guards-reason',
        'no link for the member and no quote: stays quarantined as unmatched_attribution, the pending flag is set but never replaces the reason',
        sgdHeld,
        { fx: null },
      );
      await pull(
        '68b-later-pull-prices-the-held-order-and-keeps-the-guards-reason',
        'a rate is found: the pending flag is cleared, the guard reason stays (only the writer that set a reason clears it)',
        sgdHeld,
        { stage: storedWithNoRate(sgdHeld) },
      );
      await pull(
        '68c-later-pull-prices-a-held-order-whose-member-has-a-link-now-and-leaves-the-guards-flag',
        'a link was issued since, so this pull clears both the pending flag and the unmatched_attribution hold (#6772, as in 39)',
        sgdHeld,
        { stage: stages(storedWithNoRate(sgdHeld), mintAdded(USER2)) },
      );
      await pull(
        '69-order-with-a-non-numeric-amount-is-refused-and-left-for-retry',
        'payout is not a number: nothing is written',
        p({ currency: 'SGD', payout: 'n/a' }),
      );
    });

    // ------------------------------------------- Involve: stamps and holds

    it('records the stamps, snapshots and holds written around an Involve pull', async () => {
      const shopee = (over: Row = {}): Row =>
        p({
          offer_id: 5031,
          merchant_id: 103877,
          conversion_id: 7050,
          adv_sub5: '1234567|MALL|ORDERED_IN_SAME_SHOP',
          ...over,
        });
      const shopeeWorld = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 5031,
            merchant_id: 103877,
            offer_name: 'Synthetic Marketplace',
            commission_store: 2,
            currency: 'THB',
          },
        ],
        mints: [mint(USER, 5031, 103877)],
      });
      await pull(
        '70-marketplace-order-stamps-the-provider-shop',
        'adv_sub5 read',
        shopee(),
        { world: shopeeWorld },
      );
      await pull(
        '71-marketplace-order-with-an-unreadable-shop-field-stamps-nothing',
        'adv_sub5 two parts',
        shopee({ adv_sub5: '1234567|MALL' }),
        { world: shopeeWorld },
      );
      await pull(
        '72-upsize-snapshot-is-saved-once-for-a-new-order',
        'enforce from 1 Nov',
        p(),
        {
          env: { UPSIZE_MAX_CAP_ENFORCE_FROM: HISTORY_FROM },
          world: plus({ offers: [] }),
        },
      );
      await pull(
        '72a-upsize-snapshot-is-not-written-twice',
        'the stored order already carries the decision',
        p(),
        {
          env: { UPSIZE_MAX_CAP_ENFORCE_FROM: HISTORY_FROM },
          world: plus({ offers: [] }),
          stage: stagePull(p(), { UPSIZE_MAX_CAP_ENFORCE_FROM: HISTORY_FROM }),
        },
      );
      await pull(
        '73-terms-history-is-read-for-a-purchase-after-its-start',
        'BRAND_TERMS_HISTORY_FROM',
        p(),
        {
          env: { BRAND_TERMS_HISTORY_FROM: HISTORY_FROM },
          world: plus({
            versions: [
              {
                kind: 'fee_structure',
                effective_from: new Date('2026-10-01T00:00:00.000Z'),
                fee_percent: 25,
                global_max_cap: 90000,
              },
            ],
          }),
        },
      );
      await pull(
        '74-order-with-no-fee-structure-saves-no-terms',
        'fee_missing',
        p(),
        { world: { ...plus({}), fee: null } },
      );
      const compensated = plus({
        lines: [
          {
            _id: new Types.ObjectId(),
            user_id: USER,
            type: 'credit',
            reward_kind: 'compensation',
            amount: 10,
            currency: 'THB',
            idempotency_key: 'comp-pull-1',
            compensation_order: {
              partner: 'involve',
              offer_id: 10,
              merchant_id: 77,
              shop: 'Synthetic Shop',
              order_number: 'ORDER-11111111',
              order_number_key: 'ORDER-11111111',
            },
            createdAt: new Date('2026-11-14T05:00:00.000Z'),
          },
        ],
      });
      const compensatedRow = p({ adv_sub1: 'ORDER-11111111' });
      await pull(
        '75-order-the-member-was-compensated-for-is-held',
        'adv_sub1 names the compensated order',
        compensatedRow,
        { world: compensated },
      );
      await pull(
        '75a-compensation-hold-is-kept-on-a-later-pull',
        'stored hold stays',
        compensatedRow,
        { world: compensated, stage: stagePull(compensatedRow) },
      );
      await pull(
        '75b-compensated-order-already-approved-is-not-moved',
        'compensated_order_already_paid',
        compensatedRow,
        {
          world: compensated,
          stage: stages(
            stagePull(compensatedRow),
            setRow(
              { conversion_id: 7001 },
              {
                conversion_status: 'approved',
                partner_approved_at: new Date('2026-11-16T05:00:00.000Z'),
                flagged: false,
              },
            ),
          ),
        },
      );
      const flagged = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 30,
            merchant_id: 99,
            cashback_allowed: false,
            currency: 'THB',
          },
        ],
        mints: [mint(USER, 30, 99)],
      });
      const programmeRow = p({ offer_id: 30, merchant_id: 99 });
      const PROGRAMME: Env = { PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1' };
      await pull(
        '76-new-order-on-a-programme-that-allows-no-cashback-is-held',
        'switch on',
        programmeRow,
        { world: flagged, env: PROGRAMME },
      );
      await pull(
        '76a-flagged-programme-hold-is-kept-on-a-later-pull',
        'programme_cashback_hold_kept',
        programmeRow,
        {
          world: flagged,
          env: PROGRAMME,
          stage: stagePull(programmeRow, PROGRAMME),
        },
      );
      await pull(
        '77-flagged-programme-switch-off-reads-nothing',
        'switch unset',
        programmeRow,
        { world: flagged },
      );
      // The switch is on, outside the hold's own arm (#3118 item 5): only a NEW
      // order on a flagged programme is held, and only that one reads the
      // programme.
      await pull(
        '76b-switch-on-a-programme-that-allows-cashback-holds-nothing',
        'offer 10 allows cashback: the programme is read and the order is stored as it is',
        p(),
        { env: PROGRAMME },
      );
      await pull(
        '76c-switch-turned-on-later-does-not-hold-an-order-already-stored',
        'stored before the switch: the decision never reaches back, so the programme is not read',
        programmeRow,
        { world: flagged, env: PROGRAMME, stage: stagePull(programmeRow) },
      );
      // A reviewed release made in a window with the switch off, beside the hold
      // time an earlier window with the switch on wrote.
      const reviewedRelease = setRow(
        { conversion_id: 7001 },
        {
          hold_release: {
            at: new Date('2026-11-16T05:00:00.000Z'),
            by: 'synthetic-reviewer',
            reason: 'unmatched_attribution',
          },
          conversion_status: 'pending',
          flagged: false,
        },
      );
      await pull(
        '76d-released-programme-hold-is-not-held-again',
        'the reviewed release stands over the stored hold time: not held again, no programme_cashback_hold_kept line',
        programmeRow,
        {
          world: flagged,
          env: PROGRAMME,
          stage: stages(stagePull(programmeRow, PROGRAMME), reviewedRelease),
        },
      );
      // An order held at its first approval (SEC-9) that also carries the hold
      // time of an earlier window with the switch on: the pull confirms the
      // first approval and would store its receipt beside the kept hold.
      const heldAtFirstApproval = (offer: string, holdField: string) =>
        stages(
          stagePostback({
            conversion_id: '7001',
            offer_id: offer,
            status: 'approved',
          }),
          setRow(
            { conversion_id: 7001 },
            { [holdField]: new Date('2026-11-16T05:00:00.000Z') },
          ),
        );
      await pull(
        '76e-kept-programme-hold-drops-the-receipt-the-pull-confirms',
        'the hold is kept, the receipt of the SEC-9 confirmation is dropped and logged',
        p({ offer_id: 30, merchant_id: 99, conversion_status: 'approved' }),
        {
          world: flagged,
          env: PROGRAMME,
          stage: heldAtFirstApproval('30', 'programme_cashback_held_at'),
        },
      );
      const capped = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 40,
            merchant_id: 98,
            currency: 'THB',
            max_cap: 500,
          },
        ],
        mints: [mint(USER, 40, 98)],
      });
      const usd = p({
        offer_id: 40,
        merchant_id: 98,
        currency: 'USD',
        payout: 3.25,
        sale_amount: 99.9,
      });
      const CAP_GUARD: Env = { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' };
      await pull(
        '78-cap-currency-guard-on-holds-a-purchase-in-another-currency',
        'guard 1',
        usd,
        { world: capped, env: CAP_GUARD },
      );
      await pull(
        '78a-cap-currency-hold-is-kept-on-a-later-pull',
        'cap_currency_purchase_hold_kept',
        usd,
        { world: capped, env: CAP_GUARD, stage: stagePull(usd, CAP_GUARD) },
      );
      await pull(
        '78b-cap-currency-read-fails-with-the-guard-on',
        'offers read rejects, guard 1',
        usd,
        {
          world: capped,
          env: CAP_GUARD,
          fail: {
            collection: 'offers',
            op: 'find',
            when: (query) => {
              const { sql, params } = query.getFilter() as {
                sql: string;
                params: unknown[];
              };
              return (
                sql.includes('offers') &&
                sql.includes('IS NULL') &&
                sql.includes('max_cap') &&
                JSON.stringify(params).includes('40')
              );
            },
          },
        },
      );
      await pull(
        '79-cap-currency-guard-dry-run-only-logs',
        'guard dry-run',
        usd,
        {
          world: capped,
          env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: 'dry-run' },
        },
      );
      // The guard is on, outside the hold's own arm (#5438 slice 2): the same
      // four cases as the programme hold above.
      await pull(
        '78c-guard-on-a-purchase-in-the-programs-cap-currency-is-not-held',
        'a THB purchase on a THB-capped program, guard 1: the program is read and no mismatch is found',
        p({ offer_id: 40, merchant_id: 98 }),
        { world: capped, env: CAP_GUARD },
      );
      await pull(
        '78d-guard-turned-on-later-does-not-hold-a-purchase-already-stored',
        'stored before the guard: the decision never reaches back, so the program is not read',
        usd,
        { world: capped, env: CAP_GUARD, stage: stagePull(usd) },
      );
      await pull(
        '78e-released-cap-currency-hold-is-not-held-again',
        'the reviewed release stands over the stored hold time: not held again, no cap_currency_purchase_hold_kept line',
        usd,
        {
          world: capped,
          env: CAP_GUARD,
          stage: stages(stagePull(usd, CAP_GUARD), reviewedRelease),
        },
      );
      await pull(
        '78f-kept-cap-currency-hold-drops-the-receipt-the-pull-confirms',
        'the hold is kept, the receipt of the SEC-9 confirmation is dropped and logged',
        p({ offer_id: 40, merchant_id: 98, conversion_status: 'approved' }),
        {
          world: capped,
          env: CAP_GUARD,
          stage: heldAtFirstApproval('40', 'cap_currency_held_at'),
        },
      );
      await pull(
        '80-tap-snapshot-is-copied-onto-the-order',
        'aff_sub3 names a tap',
        p({ aff_sub3: `t_${TAP.toHexString()}` }),
        {
          stage: async () => {
            tapSnapshot = {
              tap_id: TAP,
              tap_partner: 'involve',
              tap_flow: 'synthetic',
            };
          },
        },
      );
    });

    // ------------------------------------ Involve: the merchant order claim

    it('records the merchant order claim of an approved pulled order', async () => {
      const claimed = p({
        conversion_status: 'approved',
        adv_sub2: 'ORDER-90001',
      });
      await pull(
        '86-approval-claims-the-merchant-order',
        'adv_sub2 names the order: claim written, then the order',
        claimed,
        { stage: stagePull(p({ adv_sub2: 'ORDER-90001' })) },
      );
      await pull(
        '86a-first-seen-approval-claims-the-merchant-order',
        'nothing stored before',
        claimed,
      );
      await pull(
        '87-approval-of-an-order-another-row-holds-is-quarantined',
        'stored row of another member has the same merchant order: merchant order conflict',
        claimed,
        {
          world: plus({ conversions: [orderHeldByAnother('ORDER-90001')] }),
          stage: stagePull(p({ adv_sub2: 'ORDER-90001' })),
        },
      );
    });

    // ------------------------------------------------- the network pulls

    type Network = 'accesstrade' | 'optimise' | 'impact';
    /** The mapper each network's pull adapter runs on a row it reads. */
    const PULL_MAPPERS: Record<
      Network,
      (raw: Record<string, unknown>) => Record<string, unknown> | null
    > = {
      accesstrade: mapAccesstradeConversionToConversionPayload,
      optimise: mapOptimiseConversionToConversionPayload,
      impact: mapImpactActionToConversionPayload,
    };

    /** A network: the pull adapter's mapper, then `upsertFromAuthoritativePull`. */
    const pullNetwork = (
      name: string,
      note: string,
      source: Network,
      raw: Record<string, unknown>,
      options: Options = {},
    ) => {
      // Off, the legacy writer cannot first-save a provider-identity order on
      // MongoDB (#6501); every network step runs with it on unless it says null.
      const env = { ...GUARD, ...options.env };
      return replay(
        name,
        {
          method: 'upsertFromAuthoritativePull',
          note,
          source,
          kind: options.kind ?? 'legacy',
          env,
          ...(options.fence ? { fence: options.fence } : {}),
          raw,
        },
        () => {
          fxRate = options.fx === undefined ? 0.74 : options.fx;
          return caught(() =>
            withEnv(env, () =>
              withRival(options.rival, () =>
                withFailure(options.fail, () =>
                  fenced(options.fence, async () => {
                    const mapped = PULL_MAPPERS[source](raw);
                    if (!mapped) return 'SKIPPED';
                    return pick(
                      options.kind ?? 'legacy',
                    ).upsertFromAuthoritativePull(mapped, source);
                  }),
                ),
              ),
            ),
          );
        },
        () => start(options),
      );
    };
    const stagePullNetwork =
      (
        source: Network,
        raw: Record<string, unknown>,
        env: Env = {},
        kind: ServiceKind = 'legacy',
      ) =>
      async () => {
        await withEnv({ ...GUARD, ...env }, async () => {
          await pick(kind).upsertFromAuthoritativePull(
            PULL_MAPPERS[source](raw) as Row,
            source,
          );
        });
      };

    /**
     * A pulled order stored under the id it had before #3110 (the 31-bit hash).
     * It is stored through the pull and the id is then set directly, because the
     * ingest settles `conversion_id` on every write and would store the new one.
     */
    const storedUnderOldId =
      (source: 'accesstrade' | 'optimise', raw: Record<string, unknown>) =>
      async () => {
        await stagePullNetwork(source, raw)();
        await setRow(
          {
            conversion_id: networkConversionId(
              source,
              String(raw.conversionId),
            ),
          },
          {
            conversion_id: legacyNetworkConversionId(
              source,
              String(raw.conversionId),
            ),
          },
        )();
      };

    const at = (over: Record<string, unknown> = {}) => ({
      conversionId: 'AT-synthetic-1',
      campaignId: 5101,
      campaignName: 'Synthetic AccessTrade Shop',
      uid: USER.toHexString(),
      conversionTime: '2026-11-15T05:00:00.000Z',
      status: 'pending',
      totalAmount: 980.25,
      reward: 24.5,
      ...over,
    });
    const op = (over: Record<string, unknown> = {}) => ({
      conversionId: 'OP-synthetic-1',
      productId: 5201,
      advertiserId: 5200,
      campaignName: 'Synthetic Optimise Shop',
      uid: USER.toHexString(),
      conversionDate: '2026-11-15T05:00:00.000Z',
      status: 'pending',
      orderValue: 640.4,
      commission: 16.01,
      ...over,
    });
    const im = (over: Record<string, unknown> = {}) => ({
      Id: 'IM-synthetic-1',
      CampaignId: 5301,
      CampaignName: 'Synthetic Impact Shop',
      State: 'PENDING',
      Payout: 8.75,
      Amount: 310.5,
      Currency: 'THB',
      EventDate: '2026-11-15T05:00:00.000Z',
      SubId1: USER.toHexString(),
      ...over,
    });
    const NO_GUARD: Env = { CONVERSION_UPDATE_GUARD_ENABLED: null };

    it('records AccessTrade pulls', async () => {
      await pullNetwork(
        '100-accesstrade-first-pending-order',
        'matched link, guard on',
        'accesstrade',
        at(),
      );
      await pullNetwork(
        '100a-accesstrade-first-order-cannot-be-saved-with-the-update-guard-off',
        'legacy writer, guard unset: first save of a provider-identity order succeeds (#6501)',
        'accesstrade',
        at(),
        { env: NO_GUARD },
      );
      await pullNetwork(
        '101-accesstrade-same-order-again',
        'duplicate outcome',
        'accesstrade',
        at(),
        { stage: stagePullNetwork('accesstrade', at()) },
      );
      await pullNetwork(
        '102-accesstrade-approval-is-stored-and-stamped',
        'the partner word is the raw status, approved',
        'accesstrade',
        at({ status: 'approved' }),
        { stage: stagePullNetwork('accesstrade', at()) },
      );
      await pullNetwork(
        '102a-accesstrade-approval-of-a-stored-order-with-the-update-guard-off',
        'guard unset on an order that is stored',
        'accesstrade',
        at({ status: 'approved' }),
        { stage: stagePullNetwork('accesstrade', at()), env: NO_GUARD },
      );
      await pullNetwork(
        '102b-accesstrade-success-word-is-never-the-paid-signal',
        'status success: folded to approved, the word is success, no paid time',
        'accesstrade',
        at({ status: 'success' }),
        { stage: stagePullNetwork('accesstrade', at()) },
      );
      await pullNetwork(
        '103-accesstrade-first-seen-approval-is-stored',
        'the pull is authoritative: not held',
        'accesstrade',
        at({ status: 'approved' }),
      );
      await pullNetwork(
        '104-accesstrade-rejection',
        'cancel word',
        'accesstrade',
        at({ status: 'cancel' }),
        { stage: stagePullNetwork('accesstrade', at()) },
      );
      await pullNetwork(
        '105-accesstrade-order-with-no-link-is-held',
        'USER2 has no mint',
        'accesstrade',
        at({ uid: USER2.toHexString() }),
      );
      await pullNetwork(
        '106-accesstrade-order-stored-under-the-old-id-keeps-it',
        'the 31-bit id is read first: the row keeps it and no second row is made',
        'accesstrade',
        at({ status: 'approved' }),
        { stage: storedUnderOldId('accesstrade', at()) },
      );
      await pullNetwork(
        '107-accesstrade-approval-locks-the-confirmed-order',
        'lock on',
        'accesstrade',
        at({ status: 'approved', reward: 37.58 }),
        {
          stage: stagePullNetwork('accesstrade', at({ reward: 37.58 })),
          env: LOCK,
        },
      );
      await pullNetwork(
        '108-accesstrade-rejection-of-a-confirmed-order-writes-a-take-back',
        'line on',
        'accesstrade',
        at({ status: 'rejected' }),
        {
          stage: stagePullNetwork('accesstrade', at({ status: 'approved' })),
          env: REVERSAL,
        },
      );
      await pullNetwork(
        '109-accesstrade-approval-after-a-take-back-restores-the-money',
        'only the pull restores',
        'accesstrade',
        at({ status: 'approved' }),
        {
          stage: stages(
            stagePullNetwork('accesstrade', at({ status: 'approved' })),
            stagePullNetwork(
              'accesstrade',
              at({ status: 'rejected' }),
              REVERSAL,
            ),
          ),
          env: REVERSAL,
        },
      );
      await pullNetwork(
        '110-accesstrade-stored-id-read-fails-before-anything-else-is-read',
        'the read that settles conversion_id rejects',
        'accesstrade',
        at(),
        { fail: { collection: 'conversions', op: 'findOne', nth: 1 } },
      );
      await pullNetwork(
        '110a-accesstrade-stored-order-read-fails-and-the-pull-row-is-not-saved',
        'the trust step read rejects',
        'accesstrade',
        at(),
        { fail: { collection: 'conversions', op: 'findOne', nth: 2 } },
      );
    });

    it('records Optimise pulls', async () => {
      await pullNetwork(
        '115-optimise-first-pending-order',
        'matched link',
        'optimise',
        op(),
      );
      await pullNetwork(
        '115a-optimise-first-order-with-the-update-guard-off',
        'legacy writer, guard unset: first save of a provider-identity order succeeds (#6501)',
        'optimise',
        op(),
        { env: NO_GUARD },
      );
      await pullNetwork(
        '115b-optimise-order-stored-under-the-old-id-keeps-it',
        'the 31-bit id is read first: the row keeps it and no second row is made',
        'optimise',
        op({ status: 'validated' }),
        { stage: storedUnderOldId('optimise', op()) },
      );
      await pullNetwork(
        '116-optimise-validated-order-is-stored-and-stamped',
        'status validated: folded to approved, the word is validated',
        'optimise',
        op({ status: 'validated' }),
        { stage: stagePullNetwork('optimise', op()) },
      );
      await pullNetwork(
        '117-optimise-rejection-passes-its-note-to-the-reason-queue',
        'rejectionReason',
        'optimise',
        op({
          status: 'declined',
          rejectionReason: 'Customer returned the goods',
        }),
        { stage: stagePullNetwork('optimise', op()) },
      );
      await pullNetwork(
        '118-optimise-order-with-no-link-is-held',
        'USER2 has no mint',
        'optimise',
        op({ uid: USER2.toHexString() }),
      );
    });

    it('records Impact pulls', async () => {
      await pullNetwork(
        '120-impact-order-without-a-link-is-stored-and-held',
        'no mint: a pull stores the row for forensics, a notice is dropped',
        'impact',
        im({ SubId1: USER2.toHexString() }),
      );
      await pullNetwork(
        '121-impact-order-with-a-link-is-stored-pending',
        'matched link, guard on',
        'impact',
        im(),
      );
      await pullNetwork(
        '121a-impact-first-order-with-the-update-guard-off',
        'legacy writer, guard unset: first save of a provider-identity order succeeds (#6501)',
        'impact',
        im(),
        { env: NO_GUARD },
      );
      await pullNetwork(
        '122-impact-approved-action-is-stored-approved',
        'the pull maps APPROVED to approved, a notice would store pending',
        'impact',
        im({ State: 'APPROVED' }),
        { stage: stagePullNetwork('impact', im()) },
      );
      await pullNetwork(
        '123-impact-reversed-action-rejects',
        'REVERSED',
        'impact',
        im({ State: 'REVERSED' }),
        { stage: stagePullNetwork('impact', im()) },
      );
      await pullNetwork(
        '124-impact-action-with-no-member-tag-is-held',
        'no SubId1',
        'impact',
        im({ SubId1: undefined }),
      );
    });

    // ---------------------------------------------------------- failures

    it('records the failures the service handles on a pull', async () => {
      await pull(
        '130-store-read-for-the-stored-order-fails',
        'the first stored-order read rejects: the trust step',
        p(),
        { fail: { collection: 'conversions', op: 'findOne', nth: 1 } },
      );
      await pull(
        '130a-store-read-for-the-stored-order-at-write-time-fails',
        'the second stored-order read rejects: the write-time read',
        p(),
        { fail: { collection: 'conversions', op: 'findOne', nth: 2 } },
      );
      await pull(
        '131-store-read-for-the-link-fails',
        'deeplinks read rejects',
        p(),
        { fail: { collection: 'deeplinks', op: 'findOne' } },
      );
      await pull(
        '132-store-read-for-the-owner-fails',
        'users read rejects',
        p(),
        { fail: { collection: 'users', op: 'findOne' } },
      );
      await pull(
        '133-store-read-for-compensations-fails',
        'walletadjustments read rejects',
        p({ adv_sub1: 'ORDER-11111111' }),
        { fail: { collection: 'walletadjustments', op: 'findOne' } },
      );
      await pull('134-order-write-fails', 'lifecycle write rejects', p(), {
        fail: { collection: 'conversions', op: 'findOneAndUpdate' },
      });
      await pull(
        '135-partner-word-write-fails-after-the-order-was-saved',
        'partner_status update rejects, the error reaches the caller',
        p(),
        {
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) => {
              const { sql } = query.getUpdate() as { sql: string };
              return /\bpartner_status\s*=\s*\$/i.test(sql);
            },
          },
        },
      );
      await pull(
        '135a-approval-time-write-fails-after-the-order-was-saved',
        'partner_approved_at update rejects, the error reaches the caller',
        p({ conversion_status: 'approved' }),
        {
          stage: stagePull(p()),
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) => {
              const { sql } = query.getUpdate() as { sql: string };
              return /\bpartner_approved_at\s*=\s*\$/i.test(sql);
            },
          },
        },
      );
      await pull(
        '135b-paid-time-write-fails-after-the-word-was-saved',
        'partner_paid_at update rejects, the error reaches the caller',
        p({ conversion_status: 'paid' }),
        {
          stage: stagePull(p({ conversion_status: 'approved' })),
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) => {
              const { sql } = query.getUpdate() as { sql: string };
              return /\bpartner_paid_at\s*=\s*\$/i.test(sql);
            },
          },
        },
      );
      await pull(
        '136-purchase-terms-write-fails-and-is-swallowed',
        'terms update rejects',
        p(),
        {
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) => {
              const { sql } = query.getUpdate() as { sql: string };
              return /\bterms_fee_percent\s*=\s*\$/i.test(sql);
            },
          },
        },
      );
      await pull(
        '136a-upsize-snapshot-write-fails-and-is-swallowed',
        'upsize update rejects',
        p(),
        {
          env: { UPSIZE_MAX_CAP_ENFORCE_FROM: HISTORY_FROM },
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) => {
              const { sql } = query.getUpdate() as { sql: string };
              return /\bupsize_\w+\s*=\s*\$/i.test(sql);
            },
          },
        },
      );
      await pull(
        '136b-provider-shop-write-fails-and-is-swallowed',
        'shop update rejects',
        p({
          offer_id: 5031,
          merchant_id: 103877,
          conversion_id: 7050,
          adv_sub5: '1234567|MALL|ORDERED_IN_SAME_SHOP',
        }),
        {
          world: plus({
            offers: [
              {
                source: 'involve',
                offer_id: 5031,
                merchant_id: 103877,
                offer_name: 'Synthetic Marketplace',
                commission_store: 2,
                currency: 'THB',
              },
            ],
            mints: [mint(USER, 5031, 103877)],
          }),
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) => {
              const { sql } = query.getUpdate() as { sql: string };
              return /\bprovider_shop\s*=\s*\$/i.test(sql);
            },
          },
        },
      );
      await pull(
        '137-member-merge-link-read-fails',
        'the owner read of a merged member rejects',
        p({ aff_sub1: tag(MERGED) }),
        { fail: { collection: 'users', op: 'findOne', nth: 2 } },
      );
    });

    // ---------------------------------------------------------- task-v2

    it('records the task-v2 writer on pulls, which opens a transaction', async () => {
      await pull('140-v2-first-pending-order', 'transaction', p(), {
        kind: 'v2',
      });
      await pull('141-v2-same-order-again', 'duplicate in a transaction', p(), {
        kind: 'v2',
        stage: stagePull(p(), {}, 'v2'),
      });
      await pull(
        '142-v2-first-seen-approval-is-stored-approved',
        'the pull is authoritative: no hold',
        p({ conversion_id: 7002, conversion_status: 'approved' }),
        { kind: 'v2' },
      );
      await pull(
        '143-v2-approval-of-a-stored-pending-order',
        'order stored by the legacy writer (no task-v2 version yet): the status change is applied, in a transaction',
        p({ conversion_status: 'approved' }),
        { kind: 'v2', stage: stagePull(p()) },
      );
      await pull(
        '143a-v2-status-change-of-an-order-task-v2-stored',
        'order stored by task-v2, the pull carries no update time',
        p({ conversion_status: 'approved' }),
        { kind: 'v2', stage: stagePull(p(), {}, 'v2') },
      );
      await pull(
        '144-v2-rejection-of-a-confirmed-order-writes-a-take-back',
        'order stored by the legacy writer; the line is written before the transaction',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          stage: stagePull(p({ conversion_status: 'approved' })),
          env: REVERSAL,
        },
      );
      await pull(
        '145-v2-pull-confirms-the-hold-of-a-first-seen-approval',
        'SEC-9 hold stored by the legacy writer, released by the v2 pull',
        p({ conversion_id: 7002, conversion_status: 'approved' }),
        {
          kind: 'v2',
          stage: stagePostback({ conversion_id: '7002', status: 'approved' }),
        },
      );
      await pull(
        '146-v2-pending-after-approved-is-refused',
        'a backwards move on an order the legacy writer stored',
        p(),
        { kind: 'v2', stage: stagePull(p({ conversion_status: 'approved' })) },
      );
      await pull(
        '147-v2-no-click-order-is-accepted',
        'no mint, USER2 live',
        p({ aff_sub1: tag(USER2), conversion_status: 'approved' }),
        { kind: 'v2', world: plus({ dropMints: true }), env: NO_CLICK },
      );
      await pull(
        '147a-v2-switch-turned-on-later-lifts-the-hold-of-a-stored-unmatched-order',
        'held by the task-v2 writer with the switch off, pulled again with it on: accepted, the flag cleared, the receipt written',
        p({ aff_sub1: tag(USER2), conversion_status: 'approved' }),
        {
          kind: 'v2',
          world: plus({ dropMints: true }),
          env: NO_CLICK,
          stage: stagePull(
            p({ aff_sub1: tag(USER2), conversion_status: 'approved' }),
            {},
            'v2',
          ),
        },
      );
      const identityWorld = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 20,
            merchant_id: 88,
            currency: 'THB',
          },
        ],
        mints: [mint(USER2, 10, 77), mint(USER, 20, 88)],
      });
      await pull(
        '148-v2-pulled-row-of-another-member-is-quarantined',
        'same conversion_id, aff_sub1 of another member: immutable_attribution_conflict',
        p({ aff_sub1: tag(USER2) }),
        { kind: 'v2', world: identityWorld, stage: stagePull(p(), {}, 'v2') },
      );
      await pull(
        '148a-v2-pulled-row-of-another-offer-is-quarantined',
        'same conversion_id, offer 20 instead of 10: immutable_attribution_conflict',
        p({ offer_id: 20, merchant_id: 88 }),
        { kind: 'v2', world: identityWorld, stage: stagePull(p(), {}, 'v2') },
      );
      await pull(
        '148b-v2-pulled-row-naming-another-activation-is-quarantined',
        'same conversion_id, a second activation of the same member: immutable_attribution_conflict',
        p({ aff_sub2: ACTIVATION_2.toHexString() }),
        {
          kind: 'v2',
          world: twoActivations,
          stage: stagePull(p({ aff_sub2: ACTIVATION.toHexString() }), {}, 'v2'),
        },
      );
      await pullNetwork(
        '149-v2-accesstrade-first-pending-order',
        'transaction',
        'accesstrade',
        at(),
        { kind: 'v2' },
      );
      await pullNetwork(
        '149a-v2-impact-order-without-a-link-is-stored-and-held',
        'transaction, quarantine rows',
        'impact',
        im({ SubId1: USER2.toHexString() }),
        { kind: 'v2' },
      );
      await pull(
        '150-v2-write-fails-inside-the-transaction-and-it-aborts',
        'insert rejects inside',
        p(),
        { kind: 'v2', fail: { collection: 'transitions', op: 'create' } },
      );
      await pull(
        '151-v2-approval-claims-the-merchant-order',
        'adv_sub2 names the order: the claim is written inside the transaction',
        p({ conversion_status: 'approved', adv_sub2: 'ORDER-90001' }),
        {
          kind: 'v2',
          stage: stagePull(p({ adv_sub2: 'ORDER-90001' }), {}, 'v2'),
        },
      );
      await pull(
        '151a-v2-approval-of-an-order-another-row-holds-is-quarantined',
        'stored row of another member has the same merchant order: merchant order conflict',
        p({ conversion_status: 'approved', adv_sub2: 'ORDER-90001' }),
        {
          kind: 'v2',
          world: plus({ conversions: [orderHeldByAnother('ORDER-90001')] }),
          stage: stagePull(p({ adv_sub2: 'ORDER-90001' }), {}, 'v2'),
        },
      );
    });

    // ------------------------------------------- the pull job's write fence

    const LOCK_LINE: Env = { ...LOCK, ...REVERSAL };
    const lockWriteFails: Fail = {
      collection: 'conversions',
      op: 'updateOne',
      when: (query) => {
        const { sql } = query.getUpdate() as { sql: string };
        return /\blocked_cashback\s*=\s*\$/i.test(sql);
      },
    };
    const confirmed = (kind: ServiceKind = 'legacy', env: Env = {}) =>
      stagePull(p({ conversion_status: 'approved' }), env, kind);

    it('records the pull under a scheduler write fence, legacy writer', async () => {
      await pull(
        '160-fenced-first-pending-order',
        'a pull job run: the lifecycle gets the fence and a hook; the update guard is on whatever the switch says',
        p(),
        { fence: {} },
      );
      await pull(
        '161-fenced-repeat-of-a-pending-order',
        'duplicate outcome',
        p(),
        { fence: {}, stage: stagePull(p()) },
      );
      await pull(
        '162-fenced-approval-of-a-stored-pending-order',
        'locks off: the hook runs the first lock and the line and both do nothing',
        p({ conversion_status: 'approved' }),
        { fence: {}, stage: stagePull(p()) },
      );
      await pull(
        '162a-fenced-approval-of-an-order-with-a-merchant-order-checks-the-fence-before-the-claim',
        'adv_sub2 names the order: the fence is checked again right before the claim is written, and once more before the order',
        p({ conversion_status: 'approved', adv_sub2: 'ORDER-90001' }),
        { fence: {}, stage: stagePull(p({ adv_sub2: 'ORDER-90001' })) },
      );
      await pull(
        '163-fenced-approval-locks-the-order-in-a-short-transaction',
        'lock on: the last lock runs in its own transaction, its first write is the fence check; payout 37.58, 26.306 is cut to 26.30',
        p({ conversion_status: 'approved', payout: 37.58 }),
        { fence: {}, env: LOCK, stage: stagePull(p({ payout: 37.58 })) },
      );
      await pull(
        '164-fenced-rejection-of-a-confirmed-order-writes-the-take-back',
        'lock and line on: the first lock, then the line; the notice is refused',
        p({ conversion_status: 'rejected' }),
        { fence: {}, env: LOCK_LINE, stage: confirmed('legacy', LOCK) },
      );
      await pull(
        '165-fenced-second-rejection-while-the-take-back-is-open-is-refused',
        'take_back_repeat',
        p({ conversion_status: 'rejected' }),
        {
          fence: {},
          env: LOCK_LINE,
          stage: stages(
            confirmed('legacy', LOCK),
            stagePull(p({ conversion_status: 'rejected' }), LOCK_LINE),
          ),
        },
      );
      await pull(
        '166-fenced-approval-after-a-take-back-restores-the-money',
        'only the pull restores',
        p({ conversion_status: 'approved' }),
        {
          fence: {},
          env: LOCK_LINE,
          stage: stages(
            confirmed('legacy', LOCK),
            stagePull(p({ conversion_status: 'rejected' }), LOCK_LINE),
          ),
        },
      );
      await pull(
        '167-fenced-first-lock-fails-and-the-notice-is-delayed',
        'the before_write lock write rejects: cashback_lock_failed notice=delayed, nothing of the notice is written',
        p({ conversion_status: 'rejected' }),
        {
          fence: {},
          env: LOCK,
          stage: confirmed(),
          fail: lockWriteFails,
        },
      );
      await pull(
        '168-fenced-last-lock-fails-and-the-written-notice-stands',
        'the after_write lock transaction rejects: logged, swallowed',
        p({ conversion_status: 'approved' }),
        {
          fence: {},
          env: LOCK,
          stage: stagePull(p()),
          fail: lockWriteFails,
        },
      );
      await pullNetwork(
        '169-fenced-accesstrade-first-order-saves-with-the-guard-switch-unset',
        'the fence turns the update guard on: the first save of a provider-identity order works (#6501 only bites unfenced)',
        'accesstrade',
        at(),
        { fence: {}, env: NO_GUARD },
      );
    });

    it('records the pull under a scheduler write fence, task-v2 writer', async () => {
      await pull(
        '170-fenced-v2-first-pending-order',
        'the hook runs first inside the transaction: the fence check, the lock, the line',
        p(),
        { kind: 'v2', fence: {} },
      );
      await pull(
        '171-fenced-v2-repeat-of-a-pending-order',
        'duplicate in a transaction',
        p(),
        { kind: 'v2', fence: {}, stage: stagePull(p(), {}, 'v2') },
      );
      await pull(
        '172-fenced-v2-approval-locks-the-order-in-a-short-transaction',
        'lock on: the first lock in the transaction, the last lock in its own; payout 37.58',
        p({ conversion_status: 'approved', payout: 37.58 }),
        {
          kind: 'v2',
          fence: {},
          env: LOCK,
          stage: stagePull(p({ payout: 37.58 }), {}, 'v2'),
        },
      );
      await pull(
        '173-fenced-v2-rejection-of-a-confirmed-order-writes-the-take-back-in-the-transaction',
        'lock and line on: the lock, the line and its marker commit with the refused notice',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          fence: {},
          env: LOCK_LINE,
          stage: confirmed('v2', LOCK),
        },
      );
      await pull(
        '174-fenced-v2-second-rejection-while-the-take-back-is-open-is-refused',
        'take_back_repeat in the transaction',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          fence: {},
          env: LOCK_LINE,
          stage: stages(confirmed('v2', LOCK), async () => {
            await withEnv(LOCK_LINE, () =>
              fenced({}, () =>
                pick('v2').upsertFromAuthoritativePull(
                  wireRow(p({ conversion_status: 'rejected' })),
                  'involve',
                ),
              ),
            );
          }),
        },
      );
      await pull(
        '175-fenced-v2-approval-after-a-take-back-restores-the-money',
        'the credit line and the cleared marker commit with the notice',
        p({ conversion_status: 'approved' }),
        {
          kind: 'v2',
          fence: {},
          env: LOCK_LINE,
          stage: stages(confirmed('v2', LOCK), async () => {
            await withEnv(LOCK_LINE, () =>
              fenced({}, () =>
                pick('v2').upsertFromAuthoritativePull(
                  wireRow(p({ conversion_status: 'rejected' })),
                  'involve',
                ),
              ),
            );
          }),
        },
      );
      await pull(
        '176-fenced-v2-first-lock-fails-and-the-whole-transaction-aborts',
        'the lock write rejects inside the transaction: cashback_lock_failed notice=delayed, nothing is written',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          fence: {},
          env: LOCK,
          stage: confirmed('v2'),
          fail: lockWriteFails,
        },
      );
      await pull(
        '177-fenced-v2-last-lock-fails-and-the-committed-notice-stands',
        'the after_write lock transaction rejects: logged, swallowed',
        p({ conversion_status: 'approved' }),
        {
          kind: 'v2',
          fence: {},
          env: LOCK,
          stage: stagePull(p(), {}, 'v2'),
          fail: lockWriteFails,
        },
      );
    });

    it('records a pull whose write fence is lost part way', async () => {
      // The fence calls of a legacy run: 1 before the hook, 2 in the hook after
      // the first lock, 3 before the first write, 4 in the last lock's short
      // transaction. An approved order that names a merchant order makes one
      // more call, right before the claim is written (180d: call 3 is that
      // check and the first write is 4). A task-v2 run: 1 in the hook, 2 in
      // the last lock's.
      const refusedAt = [
        ['180-fenced-lost-before-anything-is-written', 1],
        ['180a-fenced-lost-after-the-first-lock-before-the-notice', 2],
        ['180b-fenced-lost-just-before-the-first-write', 3],
      ] as const;
      for (const [name, lostAt] of refusedAt) {
        await pull(
          name,
          `the fence refuses at call ${lostAt}: WriteFenceLostError reaches the caller`,
          p({ conversion_status: 'rejected' }),
          { fence: { lostAt }, env: LOCK, stage: confirmed() },
        );
      }
      await pull(
        '180c-fenced-lost-in-the-last-lock-after-the-notice-was-written',
        'the fence refuses at call 4: the notice stands, the lock is not written, the error reaches the caller',
        p({ conversion_status: 'approved', payout: 37.58 }),
        {
          fence: { lostAt: 4 },
          env: LOCK,
          stage: stagePull(p({ payout: 37.58 })),
        },
      );
      await pull(
        '180d-fenced-lost-before-the-merchant-order-is-claimed',
        'adv_sub2 names the order, so the legacy run makes one more fence call before the claim: the fence refuses at call 3 and neither the claim nor the notice is written, the error reaches the caller',
        p({ conversion_status: 'approved', adv_sub2: 'ORDER-90001' }),
        {
          fence: { lostAt: 3 },
          stage: stagePull(p({ adv_sub2: 'ORDER-90001' })),
        },
      );
      await pull(
        '181-fenced-v2-lost-inside-the-transaction-so-it-aborts',
        'the fence refuses at call 1: nothing of the transaction is committed',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          fence: { lostAt: 1 },
          env: LOCK,
          stage: confirmed('v2'),
        },
      );
      await pull(
        '181a-fenced-v2-lost-in-the-last-lock-after-the-notice-committed',
        'the fence refuses at call 2: the notice is committed, the lock is not written, the error reaches the caller',
        p({ conversion_status: 'approved', payout: 37.58 }),
        {
          kind: 'v2',
          fence: { lostAt: 2 },
          env: LOCK,
          stage: stagePull(p({ payout: 37.58 }), {}, 'v2'),
        },
      );
    });

    // ------------------------------------------------- upsertConversion

    const ADMIN = { id: 'admin-synthetic-1', label: 'Synthetic Admin' };
    const ORDER = 'ORDER-ADMIN-1';
    const MANUAL_DIGEST = createHash('sha256')
      .update(`v1\0${77}\0${ORDER}`)
      .digest('hex');
    const MANUAL_PROVIDER_ID = `admin-order:${MANUAL_DIGEST}`;

    /**
     * The payload the admin's add-conversion builds (`AdminService`, the manual
     * conversion): a negative id from the order digest, the provider identity
     * under a namespace, `source` involve, always pending. The time is fixed
     * here; the route reads the clock.
     */
    const manualPayload = (over: Row = {}): Row => ({
      conversion_id: -Math.max(
        1,
        Number.parseInt(MANUAL_DIGEST.slice(0, 13), 16),
      ),
      provider_conversion_id: MANUAL_PROVIDER_ID,
      provider_account: 'default',
      source: 'involve',
      offer_id: 10,
      offer_name: 'Synthetic Shop',
      merchant_id: 77,
      aff_sub1: affSub1ForUserId(USER),
      adv_sub2: ORDER,
      sale_amount: 1250.5,
      payout: 37.55,
      base_payout: 37.55,
      bonus_payout: 0,
      currency: 'THB',
      conversion_status: 'pending',
      datetime_conversion: new Date('2026-11-17T05:10:00.000Z'),
      affiliate_remarks: 'Synthetic remark',
      raw: {
        source: 'admin_manual',
        admin_actor_id: ADMIN.id,
        admin_actor_label: ADMIN.label,
        remark: 'Synthetic remark',
      },
      admin_manual_effect_hash: createHash('sha256')
        .update(
          JSON.stringify({
            version: 1,
            merchant_id: 77,
            order_id: ORDER,
            offer_id: 10,
            user_id: USER.toHexString(),
            sale_amount: 1250.5,
            payout: 37.55,
            currency: 'THB',
          }),
        )
        .digest('hex'),
      ...over,
    });

    /** The audit row the add-conversion route writes in the same transaction. */
    const manualActivity = (): Row => ({
      actor_type: 'admin',
      actor_id: ADMIN.id,
      actor_label: ADMIN.label,
      action: 'conversion.create',
      entity_type: 'conversion',
      entity_id: MANUAL_PROVIDER_ID,
      summary: `Recorded a manual THB 37.55 conversion for order ${ORDER}`,
      metadata: {
        offer_id: 10,
        offer_name: 'Synthetic Shop',
        user_id: USER.toHexString(),
        sale_amount: 1250.5,
        payout: 37.55,
        order_id: ORDER,
      },
    });

    /** What a caller of `upsertConversion` asks for. */
    type Caller = {
      adapter: 'admin' | 'authoritative_pull';
      authoritative: boolean;
      /** The add-conversion route's audit hook, which may fail. */
      hook?: 'admin-activity' | 'admin-activity-fails';
    };
    const lifecycleOptionsOf = (
      caller: Caller,
    ): ConversionLifecycleOptions => ({
      adapter: caller.adapter,
      authoritative: caller.authoritative,
      ...(caller.hook
        ? {
            // `AdminActivityService.appendRequired(activity, session)` is
            // another module: a stand-in that records what it was asked.
            afterApplyInTransaction: async (session, outcome) => {
              calls.adminActivity.push({
                session: session !== undefined && session !== null,
                outcome: outcome.outcome,
                activity: manualActivity(),
              });
              if (caller.hook === 'admin-activity-fails') {
                throw new Error('audit write down');
              }
            },
          }
        : {}),
    });
    const ADD: Caller = {
      adapter: 'admin',
      authoritative: true,
      hook: 'admin-activity',
    };
    const SWEEP: Caller = { adapter: 'admin', authoritative: true };

    /**
     * The digest of a synthetic order is shown as a word in the recorded call
     * (the secret scan reads a 64-digit hash under a key as a secret). The
     * service gets the real payload, and stored rows and commands lose their
     * digests to `normalizeIds`. One 64-digit hash is left in the recordings:
     * the log line of step 205 names the provider id `admin-order:<digest>`, a
     * sha256 of synthetic values inside a message, under no key.
     */
    const maskDigests = (row: Row): unknown =>
      JSON.parse(
        JSON.stringify(row).replace(
          /[0-9a-f]{64}/g,
          'sha256-of-the-synthetic-order',
        ),
      );

    /** One `upsertConversion` step, called as the admin and the sweep call it. */
    const upsert = (
      name: string,
      note: string,
      caller: Caller,
      payload: Row,
      options: Options = {},
    ) =>
      replay(
        name,
        {
          method: 'upsertConversion',
          note,
          caller,
          kind: options.kind ?? 'v2',
          env: options.env ?? {},
          payload: maskDigests(payload),
        },
        () => {
          fxRate = options.fx === undefined ? 0.74 : options.fx;
          return caught(() =>
            withEnv(options.env ?? {}, () =>
              withRival(options.rival, () =>
                withFailure(options.fail, () =>
                  fenced(options.fence, () =>
                    pick(options.kind ?? 'v2').upsertConversion(
                      { ...payload },
                      lifecycleOptionsOf(caller),
                    ),
                  ),
                ),
              ),
            ),
          );
        },
        () => start(options),
      );
    const stageUpsert =
      (caller: Caller, payload: Row, kind: ServiceKind = 'v2') =>
      async () => {
        await pick(kind).upsertConversion(
          { ...payload },
          lifecycleOptionsOf(caller),
        );
      };

    it('records upsertConversion as the admin add-conversion route calls it', async () => {
      await upsert(
        '200-admin-add-first-manual-order-in-a-transaction',
        'the audit hook runs inside the transaction of the applied write',
        ADD,
        manualPayload(),
      );
      await upsert(
        '200a-admin-add-with-the-lock-and-line-switches-on',
        'an operator write is never priced or lined; a pending write reads the stored row only to refuse a move off approved',
        ADD,
        manualPayload(),
        { env: { ...LOCK, ...REVERSAL } },
      );
      await upsert(
        '201-admin-add-the-same-order-again-is-a-duplicate-and-writes-no-audit',
        'duplicate outcome: the hook is not called',
        ADD,
        manualPayload(),
        { stage: stageUpsert(ADD, manualPayload()) },
      );
      await upsert(
        '202-admin-add-on-the-legacy-writer-refuses-the-audit-hook',
        'no durable journal: 503 before anything is written',
        ADD,
        manualPayload(),
        { kind: 'legacy' },
      );
      await upsert(
        '203-admin-add-with-no-lifecycle-service-refuses-the-audit-hook',
        'the whole-row path throws 503 after its reads and stamps, before the write',
        ADD,
        manualPayload(),
        { kind: 'bare' },
      );
      await upsert(
        '204-admin-add-audit-hook-fails-and-the-order-is-not-stored',
        'the hook throws inside the transaction: it aborts',
        { ...ADD, hook: 'admin-activity-fails' },
        manualPayload(),
      );
      await upsert(
        '205-admin-add-of-a-merchant-order-another-row-holds-is-quarantined',
        'stored row of another member has the same merchant order: the route answers 409',
        ADD,
        manualPayload(),
        { world: plus({ conversions: [orderHeldByAnother(ORDER)] }) },
      );
      const sgd = manualPayload({
        currency: 'SGD',
        payout: 12.345,
        sale_amount: 412.75,
        base_payout: 12.345,
      });
      await upsert(
        '206-admin-add-in-a-currency-the-ledger-does-not-use-is-priced',
        'SGD at 0.74',
        ADD,
        sgd,
      );
      await upsert(
        '207-admin-add-with-no-rate-is-refused-and-never-deferred',
        'no quote: the admin lane never saves a waiting order, the route answers 503',
        ADD,
        sgd,
        { fx: null },
      );
      await upsert(
        '208-admin-add-for-a-merged-member-lands-on-the-kept-account',
        'one hop',
        ADD,
        manualPayload({ aff_sub1: affSub1ForUserId(MERGED) }),
      );
      await upsert(
        '209-admin-add-for-a-member-whose-merge-chain-loops-is-refused',
        'conversion_owner_unresolved adapter=admin: nothing is written',
        ADD,
        manualPayload({ aff_sub1: affSub1ForUserId(LOOP_A) }),
      );
    });

    // The row an earlier writer stored, as the tasks sweep (`changeConversionPaid`)
    // reads it, and what the sweep passes back: that row without its ids and
    // timestamps, as approved.
    const storedPaid = (over: Row = {}): Row => ({
      _id: oid('e2', 1),
      conversion_id: 7001,
      source: 'involve',
      offer_id: 10,
      merchant_id: 77,
      offer_name: 'Synthetic Shop',
      user_id: USER,
      aff_sub1: tag(USER),
      conversion_status: 'paid',
      partner_status: 'paid',
      currency: 'THB',
      sale_amount: 1250.5,
      payout: 37.55,
      base_payout: 37.55,
      bonus_payout: 0,
      datetime_conversion: PURCHASE,
      raw: { conversion_id: 7001, conversion_status: 'paid' },
      createdAt: PURCHASE,
      updatedAt: PURCHASE,
      ...over,
    });
    const sweepPayload = (row: Row): Row => ({
      ...Object.fromEntries(
        Object.entries(row).filter(
          ([key]) => !['_id', '__v', 'createdAt', 'updatedAt'].includes(key),
        ),
      ),
      conversion_status: 'approved',
    });

    it('records upsertConversion as the tasks sweep calls it', async () => {
      const paid = storedPaid();
      await upsert(
        '210-sweep-reingests-a-stored-paid-row-as-approved',
        'a row the pre-v2 writer stored: the first v2 write over it, in a transaction',
        SWEEP,
        sweepPayload(paid),
        { world: plus({ conversions: [paid] }) },
      );
      const spaced = storedPaid({ conversion_status: ' APPROVED ' });
      await upsert(
        '211-sweep-reingests-a-row-stored-with-unusual-casing',
        'status APPROVED with padding',
        SWEEP,
        sweepPayload(spaced),
        { world: plus({ conversions: [spaced] }) },
      );
      const accesstrade = storedPaid({
        conversion_id: 8468497338076569,
        source: 'accesstrade',
        provider_conversion_id: 'AT-synthetic-1',
        provider_account: 'default',
        offer_id: 5101,
        merchant_id: 5101,
        partner_status: 'success',
        raw: { conversionId: 'AT-synthetic-1', status: 'success' },
      });
      await upsert(
        '212-sweep-reingests-an-accesstrade-row',
        'the row of a network with a derived id',
        SWEEP,
        sweepPayload(accesstrade),
        { world: plus({ conversions: [accesstrade] }) },
      );
      await upsert(
        '213-sweep-reingest-of-a-row-the-task-v2-writer-stored-is-journaled-again',
        'a row the pull stored under task-v2, approved: the sweep payload differs, so a second transition is written',
        SWEEP,
        sweepPayload(storedPaid()),
        { stage: stagePull(p({ conversion_status: 'approved' }), {}, 'v2') },
      );
      await upsert(
        '214-sweep-reingest-keeps-the-keep-stamp-of-a-held-row',
        'an internal replay keeps raw.hold_kept_*: the ingest does not strip it',
        SWEEP,
        sweepPayload(
          storedPaid({
            raw: {
              conversion_id: 7001,
              conversion_status: 'paid',
              hold_kept_at: '2026-11-16T05:00:00.000Z',
              hold_kept_by: 'synthetic-reviewer',
              hold_kept_note: 'kept for review',
            },
          }),
        ),
        { world: plus({ conversions: [paid] }) },
      );
      await upsert(
        '215-admin-approval-of-an-order-with-an-open-take-back-is-not-refused',
        'an approval is never judged: operator_write, no read',
        SWEEP,
        sweepPayload(storedPaid({ conversion_status: 'approved' })),
        {
          world: plus({
            conversions: [
              storedPaid({
                conversion_status: 'approved',
                partner_reversal_open_at: new Date('2026-11-16T06:00:00.000Z'),
                partner_reversal_count: 1,
              }),
            ],
          }),
          env: REVERSAL,
        },
      );
      const open = storedPaid({
        conversion_status: 'approved',
        partner_reversal_open_at: new Date('2026-11-16T06:00:00.000Z'),
        partner_reversal_count: 1,
      });
      await upsert(
        '216-admin-write-that-moves-an-order-off-approved-while-its-take-back-is-open-is-refused',
        'operator_refused: a 409, nothing is written',
        SWEEP,
        { ...sweepPayload(open), conversion_status: 'rejected' },
        { world: plus({ conversions: [open] }) },
      );
      await upsert(
        '216a-admin-write-that-moves-an-order-to-pending-while-its-take-back-is-open-is-refused',
        'operator_refused for a move back to pending',
        SWEEP,
        { ...sweepPayload(open), conversion_status: 'pending' },
        { world: plus({ conversions: [open] }) },
      );
      await upsert(
        '216b-admin-write-that-rejects-an-order-with-no-take-back-lands',
        'the stored row is read to look for the marker; none is open',
        SWEEP,
        {
          ...sweepPayload(storedPaid({ conversion_status: 'approved' })),
          conversion_status: 'rejected',
        },
        {
          world: plus({
            conversions: [storedPaid({ conversion_status: 'approved' })],
          }),
        },
      );
      const abroad = storedPaid({ market: 'SG' });
      await upsert(
        '217-sweep-reingest-keeps-the-stored-market-and-reads-no-owner',
        'the row already names a market: the stamp is skipped, the account is not read',
        SWEEP,
        sweepPayload(abroad),
        { world: plus({ conversions: [abroad] }) },
      );
    });

    it('records the whole-row upsert that runs when no lifecycle service is wired', async () => {
      await pull(
        '220-whole-row-upsert-of-a-new-order',
        'no lifecycle: the row is written whole by one upsert, then the stamps and the partner word; analytics is told',
        p(),
        { kind: 'bare' },
      );
      await pull(
        '220a-whole-row-upsert-of-an-existing-order-overwrites-it',
        'the pending row is replaced by the approved one in one write',
        p({ conversion_status: 'approved' }),
        { kind: 'bare', stage: stagePull(p(), {}, 'bare') },
      );
      await pull(
        '221-whole-row-upsert-locks-the-confirmed-order',
        'lock on: before the write on the stored order, again after it',
        p({ conversion_status: 'approved', payout: 37.58 }),
        {
          kind: 'bare',
          env: LOCK,
          stage: stagePull(
            p({ conversion_status: 'approved', payout: 37.58 }),
            {},
            'bare',
          ),
        },
      );
      await pull(
        '222-whole-row-upsert-of-a-rejection-writes-a-take-back-line',
        'line on: the notice is refused, the line stands for it',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'bare',
          env: REVERSAL,
          stage: stagePull(p({ conversion_status: 'approved' }), {}, 'bare'),
        },
      );
      await pull(
        '223-whole-row-upsert-write-fails',
        'the upsert rejects: nothing else is written',
        p(),
        {
          kind: 'bare',
          fail: { collection: 'conversions', op: 'findOneAndUpdate' },
        },
      );
      await pull(
        '224-whole-row-upsert-of-an-unattributed-order-tells-analytics',
        'no member tag: conversion_orphaned',
        p({ aff_sub1: undefined }),
        { kind: 'bare' },
      );
      await pull(
        '225-whole-row-upsert-of-an-order-in-a-currency-the-ledger-does-not-use',
        'SGD at 0.74',
        p({ currency: 'SGD', payout: 12.345, sale_amount: 412.75 }),
        { kind: 'bare' },
      );
    });

    // ---------------------------------------------------- the duplicate key

    /**
     * A row a rival writer stored after the service read the order and before
     * it wrote it: the order as the real writer stores it (stored through the
     * pull, read back, removed), here under the given fields.
     */
    let snapshot: Row | undefined;
    const storedThenRemoved = async () => {
      await stagePull(p())();
      snapshot = (await readConversions()).find(
        (r) => Number(r.conversion_id) === 7001,
      );
      await pool().query(`DELETE FROM "${schema()}".conversions`);
    };
    const rivalStores =
      (over: Row = {}): Rival['act'] =>
      async (side) => {
        await side
          .collection('conversions')
          .insertOne({ ...snapshot, ...over } as never);
      };
    const firstWrite: Pick<Rival, 'collection' | 'op'> = {
      collection: 'conversions',
      op: 'findOneAndUpdate',
    };

    it('records a rival writer that stores the order between the read and the write', async () => {
      await pull(
        '240-legacy-rival-of-the-same-member-is-written-over-with-the-guard-off',
        'guard unset: the first write finds the rival row and sets over it, the rival approval is lost',
        p(),
        {
          stage: storedThenRemoved,
          rival: {
            ...firstWrite,
            act: rivalStores({ conversion_status: 'approved' }),
          },
        },
      );
      await pull(
        '240a-legacy-rival-of-the-same-member-is-judged-again-with-the-guard-on',
        'guard on: the first write inserts only, finds the rival row, and the notice is judged again on it (a backwards move is refused)',
        p(),
        {
          env: GUARD,
          stage: storedThenRemoved,
          rival: {
            ...firstWrite,
            act: rivalStores({ conversion_status: 'approved' }),
          },
        },
      );
      await pull(
        '241-legacy-rival-of-another-member-meets-the-unique-key-with-the-guard-off',
        'guard unset: the upsert inserts, E11000, the winner is read, the order is quarantined',
        p(),
        {
          stage: storedThenRemoved,
          rival: {
            ...firstWrite,
            act: rivalStores({ user_id: USER2, aff_sub1: tag(USER2) }),
          },
        },
      );
      await pull(
        '241a-legacy-rival-of-another-member-is-judged-again-with-the-guard-on',
        'guard on: the insert-only write finds the rival row, the notice is judged again on it and quarantined',
        p(),
        {
          env: GUARD,
          stage: storedThenRemoved,
          rival: {
            ...firstWrite,
            act: rivalStores({ user_id: USER2, aff_sub1: tag(USER2) }),
          },
        },
      );
      await pull(
        '242-legacy-row-that-keeps-moving-is-given-up-after-three-tries',
        'guard on: each guarded update finds the row moved on (a rival changes the payout before every try): conversion_update_raced, nothing is written',
        p({ conversion_status: 'approved' }),
        {
          env: GUARD,
          stage: stagePull(p()),
          rival: {
            ...firstWrite,
            every: true,
            act: async (side) => {
              await side
                .collection('conversions')
                .updateOne({ conversion_id: 7001 }, { $inc: { payout: 1 } });
            },
          },
        },
      );
      await pull(
        '245-legacy-first-write-that-loses-the-race-reads-the-winner-with-the-guard-off',
        'guard unset: the upsert fails with a duplicate key (injected) after a rival of the same member stored the order; the winner is read, nothing conflicts, and the notice is written over it',
        p(),
        {
          stage: storedThenRemoved,
          rival: {
            ...firstWrite,
            lose: true,
            act: rivalStores({ conversion_status: 'approved' }),
          },
        },
      );
      await pull(
        '245a-legacy-first-write-that-loses-the-race-is-judged-again-with-the-guard-on',
        'guard on: the insert-only write fails with a duplicate key (injected), the winner is read, and the notice is judged again on it (a backwards move is refused)',
        p(),
        {
          env: GUARD,
          stage: storedThenRemoved,
          rival: {
            ...firstWrite,
            lose: true,
            act: rivalStores({ conversion_status: 'approved' }),
          },
        },
      );
      const lineOf = async (side: PgSide): Promise<Row> => {
        const row = (await side
          .collection('conversions')
          .findOne({ conversion_id: 7001 })) as Row;
        const key = `partner-reversal:${String(row._id)}:1:take_back`;
        return {
          user_id: USER,
          type: 'debit',
          amount: 26.28,
          currency: 'THB',
          reason: 'Synthetic Shop notice: The store did not confirm this order',
          partner_reversal: {
            kind: 'take_back',
            conversion_object_id: row._id,
            conversion_id: '7001',
            source: 'involve',
            episode: 1,
            partner_status: 'rejected',
            reason_type: 'other',
            brand: 'Synthetic Shop',
          },
          admin_id: 'system:partner-reversal',
          admin_name: 'Partner notice (automatic)',
          idempotency_key: key,
          idempotency_effect_hash: lineEffectHash({
            amount: 26.28,
            currency: 'THB',
            episode: 1,
            kind: 'take_back',
            conversion: String(row._id),
          }),
          createdAt: new Date('2026-11-17T04:00:00.000Z'),
          updatedAt: new Date('2026-11-17T04:00:00.000Z'),
          __v: 0,
        };
      };
      const sameLineFirst: Rival = {
        collection: 'walletadjustments',
        op: 'create',
        act: async (side) => {
          await side
            .collection('walletadjustments')
            .insertOne((await lineOf(side)) as never);
        },
      };
      await pull(
        '243-take-back-line-a-rival-wrote-first-counts-as-written',
        'line on: the create meets the unique key, E11000 is caught, the marker is written',
        p({ conversion_status: 'rejected' }),
        {
          env: REVERSAL,
          stage: confirmed(),
          rival: sameLineFirst,
        },
      );
      await pull(
        '243a-take-back-line-a-rival-wrote-first-in-a-fenced-transaction-is-retried',
        'line on, task-v2 under a fence: the line the rival wrote after the transaction snapshot is a WriteConflict (112, TransientTransactionError), not a duplicate key: withTransaction aborts the transaction, runs the hook again in a new one, and that one reads the line',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          fence: {},
          env: REVERSAL,
          stage: confirmed('v2'),
          rival: sameLineFirst,
        },
      );
      await pull(
        '243b-take-back-line-duplicate-key-in-a-fenced-transaction-is-retried-once',
        'line on, task-v2 under a fence: the hook raises a duplicate key code once, the lifecycle runs the transaction again and the line is written',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          fence: {},
          env: REVERSAL,
          stage: confirmed('v2'),
          fail: { collection: 'walletadjustments', op: 'create', code: 11000 },
        },
      );
      await pull(
        '243c-take-back-line-duplicate-key-twice-in-a-fenced-transaction-reaches-the-caller',
        'the hook raises it on both tries: the second is not retried and the error reaches the caller',
        p({ conversion_status: 'rejected' }),
        {
          kind: 'v2',
          fence: {},
          env: REVERSAL,
          stage: confirmed('v2'),
          fail: {
            collection: 'walletadjustments',
            op: 'create',
            code: 11000,
            every: true,
          },
        },
      );
      await upsert(
        '244-whole-row-upsert-meets-the-provider-identity-key',
        'no lifecycle, admin payload: another row holds the provider identity, E11000 reaches the caller',
        SWEEP,
        manualPayload(),
        {
          kind: 'bare',
          rival: {
            ...firstWrite,
            act: async (side) => {
              await side.collection('conversions').insertOne({
                conversion_id: 6998,
                source: 'involve',
                provider_account: 'default',
                provider_conversion_id: MANUAL_PROVIDER_ID,
                offer_id: 10,
                merchant_id: 77,
                user_id: OTHER,
                aff_sub1: tag(OTHER),
                conversion_status: 'pending',
                currency: 'THB',
                payout: 1,
                sale_amount: 1,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
              } as never);
            },
          },
        },
      );

      // The duplicate key the task-v2 transaction's own conversion write raises
      // (fix round 1 of the review). A real server answers a key written after
      // the transaction's snapshot with WriteConflict, which the driver retries
      // itself (243a), so the duplicate is injected on the conversion write, as
      // in 243b. The lifecycle then reads the claim of the merchant order: its
      // own claim is retried once, another order's claim parks the order, and no
      // claim at all is an unrelated failure that reaches the caller.
      const claimedOrder = p({
        conversion_status: 'approved',
        adv_sub2: 'ORDER-90001',
      });
      // The same approval with another payout: a new notice, so the lifecycle
      // writes it (an identical approval is a duplicate and writes nothing).
      const repriced = { ...claimedOrder, payout: 40 };
      const approvedWithClaim = stagePull(claimedOrder, {}, 'v2');
      const takeBackOpen = stages(
        approvedWithClaim,
        stagePull(
          p({ conversion_status: 'rejected', adv_sub2: 'ORDER-90001' }),
          REVERSAL,
          'v2',
        ),
      );
      const conversionWriteDuplicate: Fail = {
        collection: 'conversions',
        op: 'findOneAndUpdate',
        code: 11000,
      };
      // The claim changes hands just before the write that then fails: the
      // rival acts first, and `lose` makes the write fail with the duplicate key.
      const claimChangesHands: Rival = {
        collection: 'conversions',
        op: 'updateOne',
        when: (query) => {
          const { sql } = query.getUpdate() as { sql: string };
          return (
            /^UPDATE\b/i.test(sql.trimStart()) &&
            sql.includes('COALESCE(version, 0)')
          );
        },
        lose: true,
        act: async (side) => {
          await side.collection('conversion_merchant_order_claims').updateOne(
            { provider_conversion_id: '7001' },
            {
              $set: {
                provider_conversion_id: '6999',
                canonical_identity: canonicalConversionIdentity({
                  source: 'involve',
                  conversion_id: 6999,
                }),
              },
            },
          );
        },
      };
      await pull(
        '246-v2-duplicate-key-of-the-transactions-own-write-is-retried-when-the-order-holds-its-claim',
        "task-v2 under a fence, line on, an approval that restores a take-back: the conversion write fails with a duplicate key (injected), the claim is this order's own, the transaction runs again once and commits with the restored money",
        repriced,
        {
          kind: 'v2',
          fence: {},
          env: REVERSAL,
          stage: takeBackOpen,
          fail: conversionWriteDuplicate,
        },
      );
      await pull(
        '246a-v2-duplicate-key-of-the-transactions-own-write-parks-the-order-when-another-order-holds-the-claim',
        'the same, but the claim names another order and the write fails with the duplicate key (injected): the transaction is rolled back with the restored money, the order is quarantined as a merchant order conflict, before_write_rolled_back',
        repriced,
        {
          kind: 'v2',
          fence: {},
          env: REVERSAL,
          stage: takeBackOpen,
          rival: claimChangesHands,
        },
      );
      await pull(
        '246b-v2-duplicate-key-of-the-transactions-own-write-parks-the-order-with-no-fence',
        'no fence, so no hook: another order holds the claim and the write fails with the duplicate key (injected): the order is quarantined, and the answer carries no before_write_rolled_back',
        repriced,
        { kind: 'v2', stage: approvedWithClaim, rival: claimChangesHands },
      );
      await pull(
        '246c-v2-duplicate-key-of-the-transactions-own-write-reaches-the-caller-when-no-claim-stands',
        'the first approval of an order that names a merchant order: the claim is rolled back with the transaction, so the duplicate is no claim conflict (injected) and is not retried',
        claimedOrder,
        {
          kind: 'v2',
          stage: stagePull(p({ adv_sub2: 'ORDER-90001' }), {}, 'v2'),
          fail: conversionWriteDuplicate,
        },
      );
    });
  },
);
