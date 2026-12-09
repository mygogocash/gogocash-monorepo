import { Types } from 'mongoose';

import { mapAccesstradeConversionToConversionPayload } from 'src/accesstrade/accesstrade.mappers';
import { legacyNetworkConversionId } from 'src/affiliate/network-conversion-id';
import { toPgExecutor } from 'src/data-access/postgres/pg-sql';
import { mapImpactNoticeToConversionPayload } from 'src/impact/impact.mappers';
import { mapOptimiseConversionToConversionPayload } from 'src/optimise/optimise.mappers';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
} from 'src/test-support/local-postgres';
import { lineEffectHash } from 'src/withdraw/partner-reversal-line';

import {
  ACTIVATION,
  BRAKE,
  ENV_KEYS,
  GUARD,
  HISTORY_FROM,
  LOCK,
  MANUAL_ACTIVATION,
  MINT_AT,
  MISSING_ACTIVATION,
  PURCHASE,
  REVERSAL,
  TAP,
  caught,
  mint,
  oid,
  plus,
  stamp,
  tag,
  USER,
  USER2,
  OTHER,
  MERGED,
  CHAIN,
  LOOP_A,
  ERASED,
  DISABLED,
  SG,
  NO_ACCOUNT,
  type Env,
  type Fail,
  type Row,
  type World,
} from './testing/conversion-ingest-recording';
import {
  storePgFeeStructureRows,
  storePgWalletAdjustmentRows,
} from './conversion-ingest.postgres.adapter';
import { usePgIngestRig as useIngestRig } from './testing/conversion-ingest-recording.postgres';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website). It is replaced by a stand-in whose calls are
// recorded; everything else in `utils/helper` is the real module.
const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

/**
 * #6466 Part 1. The commands the conversion ingest service sends from its
 * postback entry points, recorded on the code before its database calls move
 * behind the data-access layer: `upsertFromPostback` (Involve) and
 * `upsertFromNetworkPostback` (AccessTrade, Optimise, Impact). Each step runs on
 * a real MongoDB replica set (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI) and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-postback/`.
 *
 * KEPT, per step: the call; what it answered or threw; the Nest log lines; the
 * calls the stand-ins received, with their arguments; the driver commands on
 * every collection of the step's database (none is left out); and the rows
 * left behind (conversions, ledger lines, transitions, quarantines, outbox).
 *
 * REAL: the service, the conversion lifecycle (its legacy writer, the one
 * production runs today, and, for the `t` steps, its task-v2 writer, which
 * opens a MongoDB transaction), the helpers under `withdraw/` (cashback lock,
 * partner reversal line, purchase terms and upsize snapshots), the Shopee shop
 * stamp, the flagged programme hold service, and the mappers the controllers
 * call. STUBBED, with every call recorded: analytics, notifications, the
 * provisional score (its calls and its `enabledForIngestion` switch), sponsor
 * attribution, tracking taps, the partner order notice log, the rejection
 * reason queue, the task-v2 transaction gate (`durableJournalRequired`,
 * `assertReady`), the revision fence and the exchange rate lookup. The revision
 * fence records the instant and whether a session was passed (a boolean, never
 * the session). The write fence is not reachable from a postback (only a
 * scheduler run sets one), so it is not wired; Part 2 covers it.
 *
 * Transactions: the log keeps a command's `inTransaction: true` when the driver
 * sent `autocommit: false`, and keeps `commitTransaction` and
 * `abortTransaction` as rows with no collection (the shared summary drops
 * them). The task-v2 steps show the lifecycle's writes between those rows.
 *
 * Commands: what a recording sees is what `summarizeMongoCommand` keeps
 * (filter, update, limit, projection, a non-zero skip, upsert, multi). It drops
 * `maxTimeMS`, `hint`, `collation`, `arrayFilters`, concerns, session fields
 * and a generated insert `_id`. A sort is kept as ordered `[key, direction]`
 * pairs: the driver sends a Map, which the shared summary would turn into `{}`,
 * and a pair list keeps the order of a sort on two keys. A command the summary
 * does not know is kept as `{ op, collection }`. The handshake, ping and
 * session clean-up commands carry no collection and are not kept. `.lean()`
 * never reaches the driver, so it is not visible.
 *
 * Ids: a fixed id (hex starting `0f`) keeps its hex. A generated id is numbered
 * by its first appearance in the step (`generated-id-1`, `generated-id-2`), so
 * two ids that swap places change the recording. Two hashes are forced to one
 * word: the effect hash of a take-back line (it hashes a generated id) and the
 * ambiguity key of a quarantine (see `normalizeIds`). Any other hash longer
 * than an id keeps its last 16 hex digits.
 *
 * Guard configuration: production's value of CONVERSION_UPDATE_GUARD_ENABLED
 * is not known here (default off, knowledge/delivery/kill-switches.md). Both
 * settings are recorded: Involve with it off (01 to 11) and on (01a, 12a);
 * AccessTrade, Optimise and Impact with it on (every network step) and off
 * (70, 81a, 85a: the first save fails; 72a: the approval of a stored order).
 *
 * Not reachable from a postback, so not recorded: the merchant-order claim for
 * a network order (the AccessTrade, Optimise and Impact mappers do not carry
 * `adv_sub2`, the only field the claim reads for those shops), and the
 * take-back self-heal's merged-owner read (the notice's member is forwarded to
 * the kept account before it is compared with the stored row's member).
 *
 * The harness (the connection, the models, the real service with its stand-ins,
 * the clock, the environment and the failures of a step, and the log of driver
 * commands) is shared with Part 2 and lives in
 * `./testing/conversion-ingest-recording.ts`. It moved there from this spec in
 * Part 2, with every recording here replaying unedited.
 *
 * A step's clock is 12:00 on 17 Nov 2026 in Bangkok plus its own number in
 * minutes (a letter suffix shares its number's clock). Every id is synthetic,
 * hosts end in `example.test`, and the clock and the environment variables are
 * set per step and restored in `finally`. A failed step does not stop the later
 * steps of its test: every failure is listed when the test ends.
 */

externalPostgresConfigured();
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

type Query = Record<string, string | Date | undefined>;
/**
 * The query as sent: Involve's zone-less local stamp, built from the instant
 * the recording names, so the stored purchase time does not depend on TZ.
 */
const wire = (query: Query): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(query).map(([key, value]) => [
      key,
      value instanceof Date ? stamp(value) : value,
    ]),
  );

/** An Involve postback query, the member tagged and the offer minted. */
const q = (over: Query = {}): Query => ({
  conversion_id: '7001',
  offer_id: '10',
  offer_name: 'Synthetic Shop',
  datetime_conversion: PURCHASE,
  payout: '37.55',
  sale_amount: '1250.5',
  aff_sub: tag(USER),
  ...over,
});

describePostgres(
  'conversion ingest postback routes, recorded on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(180_000);
    let fxRate: number | null = 0.74;
    let tapSnapshot: Row | undefined;

    // The harness (the connection, the models, the real service with its
    // stand-ins, the clock and the failures of a step) is shared with the
    // later Parts of #6466: see ./testing/conversion-ingest-recording.ts.
    const rig = useIngestRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-postback`,
      schemaPrefix: 'recorded_ingest_postback',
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
      ],
    });
    const {
      pool,
      schema,
      readConversions,
      replay,
      withEnv,
      withFailure,
      seed,
      pick,
      stages,
      setRow,
      APPROVED,
      PAID,
    } = rig;

    type Options = {
      kind?: 'legacy' | 'v2';
      env?: Env;
      /** Stored state made through the service before the step, no env. */
      stage?: () => Promise<void>;
      /** The world the step starts from. */
      world?: World;
      fx?: number | null;
      /** One store call that fails, as a one-shot rejection before the driver. */
      fail?: Fail;
    };

    /** Involve: one `upsertFromPostback` step. */
    const involve = (
      name: string,
      note: string,
      query: Query,
      options: Options = {},
    ) =>
      replay(
        name,
        {
          method: 'upsertFromPostback',
          note,
          kind: options.kind ?? 'legacy',
          env: options.env ?? {},
          query,
        },
        () => {
          fxRate = options.fx === undefined ? 0.74 : options.fx;
          return caught(() =>
            withEnv(options.env ?? {}, () =>
              withFailure(options.fail, () =>
                pick(options.kind ?? 'legacy').upsertFromPostback(wire(query)),
              ),
            ),
          );
        },
        () => start(options),
      );

    type Network = 'accesstrade' | 'optimise' | 'impact';
    const MAPPERS: Record<
      Network,
      (raw: Record<string, unknown>) => Record<string, unknown> | null
    > = {
      accesstrade: mapAccesstradeConversionToConversionPayload,
      optimise: mapOptimiseConversionToConversionPayload,
      impact: mapImpactNoticeToConversionPayload,
    };

    /** A network: the controller's mapper, then `upsertFromNetworkPostback`. */
    const network = (
      name: string,
      note: string,
      source: Network,
      payload: Record<string, unknown>,
      options: Options = {},
    ) => {
      // Off, the legacy writer cannot first-save a provider-identity order on
      // MongoDB (#6501, step 70); every other network step runs with it on.
      const env = { ...GUARD, ...options.env };
      return replay(
        name,
        {
          method: 'upsertFromNetworkPostback',
          note,
          source,
          kind: options.kind ?? 'legacy',
          env,
          payload,
        },
        () => {
          fxRate = options.fx === undefined ? 0.74 : options.fx;
          return caught(() =>
            withEnv(env, () =>
              withFailure(options.fail, async () => {
                const mapped = MAPPERS[source](payload);
                if (!mapped) return 'SKIPPED';
                return pick(options.kind ?? 'legacy').upsertFromNetworkPostback(
                  mapped,
                  source,
                );
              }),
            ),
          );
        },
        () => start(options),
      );
    };

    /** Reset and seed the world, then run the stage that stores earlier state. */
    async function start(options: Options) {
      await seed(options.world ?? {});
      fxRate = 0.74;
      await options.stage?.();
    }

    /** Store a row the way production does: through the service. */
    const stageInvolve =
      (query: Query, env: Env = {}, kind: 'legacy' | 'v2' = 'legacy') =>
      async () => {
        await withEnv(env, () => pick(kind).upsertFromPostback(wire(query)));
      };
    const stageNetwork =
      (source: Network, payload: Record<string, unknown>, env: Env = {}) =>
      async () => {
        await withEnv({ ...GUARD, ...env }, async () => {
          await pick('legacy').upsertFromNetworkPostback(
            MAPPERS[source](payload) as Row,
            source,
          );
        });
      };

    beforeEach(() => {
      fxRate = 0.74;
      tapSnapshot = undefined;
      for (const key of ENV_KEYS) delete process.env[key];
    });

    // ------------------------------------------------- Involve: statuses

    it('records Involve first, repeated and changed statuses', async () => {
      await involve(
        '01-first-pending-order-of-a-member-with-a-link',
        'matched mint, THB',
        q(),
      );
      await involve(
        '02-the-same-pending-order-again-is-one-effect',
        'duplicate outcome',
        q(),
        {
          stage: stageInvolve(q()),
        },
      );
      await involve(
        '03-stored-pending-order-then-rejected',
        'status change lands',
        q({ status: 'rejected' }),
        {
          stage: stageInvolve(q()),
        },
      );
      await involve(
        '04-approval-of-a-stored-pending-order-waits-for-the-pull',
        'D36, nothing written',
        q({ status: 'approved' }),
        {
          stage: stageInvolve(q()),
        },
      );
      await involve(
        '05-first-seen-approval-is-held-for-the-pull',
        'unconfirmed_first_approval',
        q({ conversion_id: '7002', status: 'approved' }),
      );
      await involve(
        '06-first-seen-paid-word-is-held-and-takes-no-word',
        'status paid, first seen',
        q({ conversion_id: '7003', status: 'paid' }),
      );
      const approved = stages(stageInvolve(q()), APPROVED(7001));
      await involve(
        '07-approval-on-a-stored-approved-order-writes-nothing',
        'postback_on_approved_order',
        q({ status: 'approved' }),
        { stage: approved },
      );
      await involve(
        '08-paid-word-on-a-stored-approved-order-writes-nothing',
        'postback_awaits_pull',
        q({ status: 'paid' }),
        { stage: approved },
      );
      await involve(
        '09-rejection-of-a-stored-approved-order-lands-with-the-line-off',
        'reversal switch off',
        q({ status: 'rejected' }),
        { stage: approved },
      );
      await involve(
        '10-brake-off-approves-a-stored-pending-order-and-stamps-the-time',
        'D36 brake false',
        q({ status: 'approved' }),
        { stage: stageInvolve(q()), env: BRAKE },
      );
      await involve(
        '01a-update-guard-on-first-save-of-a-pending-order',
        'guard on, Involve, nothing stored yet',
        q(),
        { env: GUARD },
      );
      const claimed = q({ adv_sub2: 'ORDER-90001' });
      await involve(
        '10a-brake-off-approval-claims-the-merchant-order',
        'adv_sub2 names the order: claim written, then the order',
        q({ status: 'approved', adv_sub2: 'ORDER-90001' }),
        { stage: stageInvolve(claimed), env: BRAKE },
      );
      await involve(
        '10b-brake-off-approval-of-an-order-another-row-holds-is-quarantined',
        'stored row of another member has the same merchant order: merchant order conflict',
        q({ status: 'approved', adv_sub2: 'ORDER-90001' }),
        {
          world: plus({
            conversions: [
              {
                // Fixed, so the seeded row sorts before the row the step saves.
                _id: oid('e1', 1),
                conversion_id: 6999,
                source: 'involve',
                offer_id: 10,
                merchant_id: 77,
                user_id: OTHER,
                aff_sub1: tag(OTHER),
                conversion_status: 'approved',
                adv_sub2: 'ORDER-90001',
                currency: 'THB',
                payout: 12,
                sale_amount: 400,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
              },
            ],
          }),
          stage: stageInvolve(claimed),
          env: BRAKE,
        },
      );
      await involve(
        '12a-update-guard-on-repeat-of-a-pending-order',
        'guard on, Involve',
        q(),
        { stage: stageInvolve(q(), GUARD), env: GUARD },
      );
      await involve(
        '11-brake-off-paid-word-stamps-the-paid-time',
        'D36 brake false',
        q({ status: 'paid' }),
        { stage: stageInvolve(q()), env: BRAKE },
      );
    });

    // ------------------------------------------- Involve: lock and reversal

    it('records the cashback lock and the partner reversal on Involve orders', async () => {
      const approved = stages(stageInvolve(q()), APPROVED(7001));
      await involve(
        '12-lock-after-the-write-that-confirms-an-order',
        'lock on, brake false',
        q({ status: 'approved' }),
        { stage: stageInvolve(q()), env: { ...BRAKE, ...LOCK } },
      );
      await involve(
        '13-lock-before-the-write-on-a-confirmed-order',
        'lock on, rejection',
        q({ status: 'rejected' }),
        { stage: approved, env: LOCK },
      );
      await involve(
        '14-lock-skips-an-order-with-a-stored-payout-of-zero',
        'payout 0',
        q({ status: 'approved', payout: '0' }),
        {
          stage: stageInvolve(q({ payout: '0' })),
          env: { ...BRAKE, ...LOCK },
        },
      );
      await involve(
        '15-rejection-of-a-confirmed-order-writes-a-take-back-line',
        'line on',
        q({ status: 'rejected' }),
        { stage: approved, env: REVERSAL },
      );
      const cutOrder = q({ payout: '37.58' });
      await involve(
        '12b-lock-cuts-the-cashback-to-two-decimals',
        'payout 37.58, fee 30%: 26.306 is cut to 26.30, not rounded to 26.31',
        q({ status: 'approved', payout: '37.58' }),
        { stage: stageInvolve(cutOrder), env: { ...BRAKE, ...LOCK } },
      );
      await involve(
        '15a-take-back-cuts-the-amount-to-two-decimals',
        'payout 37.58, fee 30%: 26.306 is cut to 26.30, not rounded to 26.31',
        q({ status: 'rejected', payout: '37.58' }),
        {
          stage: stages(stageInvolve(cutOrder), APPROVED(7001)),
          env: REVERSAL,
        },
      );
      // No saved terms (the order was first stored before any fee existed), so
      // the take-back prices the order from the fee read now, and its own cut
      // is the one that applies.
      await involve(
        '15d-take-back-of-an-order-saved-without-terms-cuts-the-amount-to-two-decimals',
        'payout 37.58, fee 30% read at the notice: 26.306 is cut to 26.30',
        q({ status: 'rejected', payout: '37.58' }),
        {
          world: { ...plus({}), fee: null },
          stage: stages(stageInvolve(cutOrder), APPROVED(7001), async () => {
            await storePgFeeStructureRows(toPgExecutor(pool()), schema(), [
              {
                system: 30,
                max_cap: 100000,
              },
            ]);
          }),
          env: REVERSAL,
        },
      );
      // A crash between the take-back line and its marker: the line is stored,
      // the order is not marked. The merged-owner read of this self-heal (the
      // line looked up on the kept and the closed account) cannot be reached
      // from a postback: the notice's member is forwarded to the kept account
      // before the judge compares it with the stored row's member, so a row
      // that still names the closed account is `other_order` (see isNoticeOrder
      // in withdraw/partner-reversal-line.ts).
      const lineWithoutMarker = (owner: Types.ObjectId) => async () => {
        const rows = await readConversions();
        const row = rows.find((r) => Number(r.conversion_id) === 7001) as Row;
        const key = `partner-reversal:${String(row._id)}:1:take_back`;
        await storePgWalletAdjustmentRows(toPgExecutor(pool()), schema(), [
          {
            user_id: owner,
            type: 'debit',
            amount: 26.28,
            currency: 'THB',
            reason:
              'Synthetic Shop notice: The store did not confirm this order',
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
          },
        ]);
      };
      await involve(
        '15b-take-back-line-without-its-marker-is-finished-by-the-next-rejection',
        'finishSplitPair: the stored line stands, the marker is written, the notice is answered as the take-back',
        q({ status: 'rejected' }),
        {
          stage: stages(approved, lineWithoutMarker(USER)),
          env: REVERSAL,
        },
      );
      await involve(
        '16-second-rejection-while-the-take-back-is-open-is-refused',
        'take_back_repeat',
        q({ status: 'rejected' }),
        {
          stage: stages(
            approved,
            stageInvolve(q({ status: 'rejected' }), REVERSAL),
          ),
          env: REVERSAL,
        },
      );
      await involve(
        '17-paid-then-reversed-order-takes-the-money-back',
        'paid word, paid-only cut-over',
        q({ status: 'rejected' }),
        {
          stage: stages(stageInvolve(q()), PAID(7001)),
          env: {
            ...REVERSAL,
            PAID_ONLY_WITHDRAW_FROM: '2026-11-01T00:00:00.000Z',
          },
        },
      );
      await involve(
        '18-take-back-is-skipped-for-a-currency-the-ledger-does-not-use',
        'stored EUR',
        q({ status: 'rejected' }),
        {
          stage: stages(
            approved,
            setRow({ conversion_id: 7001 }, { currency: 'EUR' }),
          ),
          env: REVERSAL,
        },
      );
      await involve(
        '19-take-back-line-write-fails-and-the-notice-is-not-saved',
        'create rejects',
        q({ status: 'rejected' }),
        {
          stage: approved,
          env: REVERSAL,
          fail: { collection: 'walletadjustments', op: 'create' },
        },
      );
    });

    // ------------------------------------------------- Involve: trust checks

    it('records the attribution and trust checks on Involve postbacks', async () => {
      await involve(
        '20-no-issued-link-for-the-member-and-shop-is-held',
        'member without a mint',
        q({ aff_sub: tag(USER2) }),
      );
      await involve(
        '21-offer-missing-from-the-catalogue-is-held-with-no-merchant',
        'offer 12 unknown',
        q({ offer_id: '12' }),
      );
      await involve(
        '22-no-member-tag-is-held-as-an-unattributed-link',
        'no aff_sub',
        q({ aff_sub: undefined }),
      );
      await involve(
        '23-guest-tag-is-held-as-an-unattributed-guest',
        'user_id:guest',
        q({ aff_sub: 'user_id:guest' }),
      );
      await involve(
        '24-claim-attached-order-is-matched-without-a-link',
        'member_claim row stored',
        q({ aff_sub: tag(USER2) }),
        {
          world: plus({
            conversions: [
              {
                conversion_id: 7001,
                source: 'involve',
                offer_id: 10,
                merchant_id: 77,
                user_id: USER2,
                aff_sub1: tag(USER2),
                conversion_status: 'pending',
                attribution_source: 'member_claim',
                currency: 'THB',
                payout: 37.55,
                sale_amount: 1250.5,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
              },
            ],
          }),
        },
      );
      await involve(
        '25-a-repeat-keeps-the-reason-of-the-stored-hold',
        'stored unconfirmed_first_approval',
        q({ conversion_id: '7002', status: 'approved' }),
        {
          stage: stageInvolve(q({ conversion_id: '7002', status: 'approved' })),
        },
      );
      await involve(
        '26-purchase-dated-before-the-first-link-is-held',
        'predates_mint, ten days',
        q({ datetime_conversion: new Date('2026-10-20T05:00:00.000Z') }),
      );
      await involve(
        '27-purchase-minutes-old-skips-the-first-link-lookup',
        'inside the day of slack',
        q({ datetime_conversion: new Date('2026-11-17T04:30:00.000Z') }),
      );
      await involve(
        '28-link-issued-under-the-relinked-card-matches',
        'provider id 21, catalogue 20',
        q({ offer_id: '21' }),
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
      const released = stages(
        stageInvolve(q()),
        setRow(
          { conversion_id: 7001 },
          {
            hold_release: {
              at: new Date('2026-11-16T05:00:00.000Z'),
              by: 'synthetic-reviewer',
              reason: 'unmatched_attribution',
            },
          },
        ),
      );
      await involve(
        '29-approval-for-a-released-order-is-dropped',
        'released_row_postback_skipped',
        q({ status: 'approved' }),
        { stage: released },
      );
      await involve(
        '30-rejection-for-a-released-order-still-lands',
        'released order, rejected',
        q({ status: 'rejected' }),
        { stage: released },
      );
    });

    it('records the activation receipt checks on Involve postbacks', async () => {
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
      await involve(
        '31-activation-of-the-same-member-stamps-the-receipt',
        'gototrack activation',
        q({ aff_sub2: ACTIVATION.toHexString() }),
        { world: plus({ activations: [activation()] }) },
      );
      await involve(
        '32-activation-of-another-member-is-held',
        'activation_user_mismatch',
        q({ aff_sub2: ACTIVATION.toHexString() }),
        {
          world: plus({
            activations: [activation({ user_id: OTHER.toHexString() })],
          }),
        },
      );
      await involve(
        '33-activation-id-that-resolves-to-nothing-is-held',
        'activation_receipt_unresolved',
        q({ aff_sub2: MISSING_ACTIVATION.toHexString() }),
        { world: plus({ activations: [activation()] }) },
      );
      await involve(
        '34-manual-offer-activation-matches-without-a-link',
        'manual receipt, live',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: plus({
            offers: [manualOffer],
            activations: [manualActivation()],
            dropMints: true,
          }),
        },
      );
      await involve(
        '35-manual-offer-activation-that-expired-is-held',
        'activation_expired',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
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
      await involve(
        '36-manual-offer-without-a-receipt-is-held',
        'manual_activation_receipt_required',
        q(),
        { world: plus({ offers: [manualOffer] }) },
      );
      await involve(
        '37-manual-offer-repeat-after-expiry-recovers-the-stored-receipt',
        'stored attribution recovered',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: plus({
            offers: [manualOffer],
            activations: [manualActivation()],
          }),
          stage: stages(
            stageInvolve(q({ aff_sub2: MANUAL_ACTIVATION.toHexString() })),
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

    it('records a repeat notice that names another member or offer', async () => {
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
      for (const [name, kind, number] of [
        ['legacy', 'legacy', '62'],
        ['task-v2', 'v2', '106'],
      ] as const) {
        const stage = stageInvolve(q(), {}, kind);
        await involve(
          `${number}-${name}-repeat-notice-of-another-member-is-quarantined`,
          'same conversion_id, aff_sub of another member: immutable_attribution_conflict',
          q({ aff_sub: tag(USER2) }),
          { kind, world, stage },
        );
        await involve(
          `${number}a-${name}-repeat-notice-of-another-offer-is-quarantined`,
          'same conversion_id, offer 20 instead of 10: immutable_attribution_conflict',
          q({ offer_id: '20' }),
          { kind, world, stage },
        );
      }
    });

    // -------------------------------------------------- Involve: members

    it('records the owner and market reads on Involve postbacks', async () => {
      await involve(
        '38-order-of-a-merged-member-lands-on-the-kept-account',
        'one hop',
        q({ aff_sub: tag(MERGED) }),
      );
      await involve(
        '38a-claim-attached-order-of-a-merged-member-is-matched',
        'sameMemberAfterMerges on the stored row',
        q({ aff_sub: tag(MERGED) }),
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
                attribution_source: 'member_claim',
                currency: 'THB',
                payout: 37.55,
                sale_amount: 1250.5,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
              },
            ],
          }),
        },
      );
      await involve(
        '39-order-of-a-member-merged-twice-follows-the-chain',
        'two hops',
        q({ aff_sub: tag(CHAIN) }),
      );
      await involve(
        '40-merge-chain-that-loops-refuses-the-order',
        'conversion_owner_unresolved',
        q({ aff_sub: tag(LOOP_A) }),
      );
      await involve(
        '41-erased-member-keeps-the-order-and-its-market',
        'anonymized account',
        q({ aff_sub: tag(ERASED) }),
      );
      await involve(
        '42-member-with-no-account-row-gets-no-market',
        'no users row',
        q({ aff_sub: tag(NO_ACCOUNT) }),
      );
      await involve(
        '43-disabled-member-is-not-read-for-the-flag',
        'disabled: true',
        q({ aff_sub: tag(DISABLED) }),
      );
      await involve(
        '44-member-of-another-market-stamps-it',
        'market SG',
        q({ aff_sub: tag(SG) }),
      );
    });

    // ----------------------------------------------- Involve: price reads

    it('records the price read for a currency the ledger does not use', async () => {
      await involve(
        '45-order-in-a-currency-the-ledger-does-not-use-is-priced',
        'SGD at 0.74',
        q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
      );
      await involve(
        '46-same-order-again-keeps-the-pinned-rate',
        'rate read from the row, no new quote',
        q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
        {
          stage: stageInvolve(
            q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
          ),
          fx: 0.5,
        },
      );
      await involve(
        '47-order-with-no-rate-is-stored-pending-in-its-currency',
        'no quote',
        q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
        { fx: null },
      );
      await involve(
        '48-later-notice-prices-the-order-that-waited',
        'fx pending cleared',
        q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
        {
          world: undefined,
          stage: async () => {
            fxRate = null;
            await pick('legacy').upsertFromPostback(
              wire(
                q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
              ),
            );
            fxRate = 0.74;
          },
        },
      );
    });

    // ------------------------------------------- Involve: stamps and holds

    it('records the stamps, snapshots and holds written around an Involve order', async () => {
      const shopee = (over: Query = {}) =>
        q({
          offer_id: '5031',
          conversion_id: '7050',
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
      await involve(
        '50-marketplace-order-stamps-the-provider-shop',
        'adv_sub5 read',
        shopee(),
        { world: shopeeWorld },
      );
      await involve(
        '51-marketplace-order-with-an-unreadable-shop-field-stamps-nothing',
        'adv_sub5 two parts',
        shopee({ adv_sub5: '1234567|MALL' }),
        { world: shopeeWorld },
      );
      await involve(
        '52-upsize-snapshot-is-saved-once-for-a-new-order',
        'enforce from 1 Nov',
        q(),
        {
          env: { UPSIZE_MAX_CAP_ENFORCE_FROM: HISTORY_FROM },
          world: plus({ offers: [] }),
        },
      );
      await involve(
        '53-terms-history-is-read-for-a-purchase-after-its-start',
        'BRAND_TERMS_HISTORY_FROM',
        q(),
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
      await involve(
        '54-order-with-no-fee-structure-saves-no-terms',
        'fee_missing',
        q(),
        { world: { ...plus({}), fee: null } },
      );
      const compensated = plus({
        lines: [
          {
            user_id: USER,
            type: 'credit',
            reward_kind: 'compensation',
            amount: 10,
            currency: 'THB',
            idempotency_key: 'comp-postback-1',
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
      await involve(
        '55-order-the-member-was-compensated-for-is-held',
        'adv_sub1 names the compensated order',
        q({ adv_sub1: 'ORDER-11111111' }),
        { world: compensated },
      );
      await involve(
        '56-compensation-hold-is-kept-on-a-later-write',
        'stored hold stays',
        q({ adv_sub1: 'ORDER-11111111' }),
        {
          world: compensated,
          stage: stageInvolve(q({ adv_sub1: 'ORDER-11111111' })),
        },
      );
      await involve(
        '56a-compensated-order-already-approved-is-not-moved',
        'compensated_order_already_paid',
        q({ adv_sub1: 'ORDER-11111111' }),
        {
          world: compensated,
          stage: stages(
            stageInvolve(q({ adv_sub1: 'ORDER-11111111' })),
            APPROVED(7001),
            setRow({ conversion_id: 7001 }, { flagged: false }),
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
      await involve(
        '57-new-order-on-a-programme-that-allows-no-cashback-is-held',
        'switch on',
        q({ offer_id: '30' }),
        { world: flagged, env: { PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1' } },
      );
      await involve(
        '57a-flagged-programme-hold-is-kept-on-a-later-write',
        'programme_cashback_hold_kept',
        q({ offer_id: '30' }),
        {
          world: flagged,
          env: { PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1' },
          stage: stageInvolve(q({ offer_id: '30' }), {
            PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1',
          }),
        },
      );
      await involve(
        '58-flagged-programme-switch-off-reads-nothing',
        'switch unset',
        q({ offer_id: '30' }),
        { world: flagged },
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
      const usd = q({
        offer_id: '40',
        currency: 'USD',
        payout: '3.25',
        sale_amount: '99.9',
      });
      await involve(
        '59-cap-currency-guard-on-holds-a-purchase-in-another-currency',
        'guard 1',
        usd,
        { world: capped, env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' } },
      );
      await involve(
        '59a-cap-currency-hold-is-kept-on-a-later-write',
        'cap_currency_purchase_hold_kept',
        usd,
        {
          world: capped,
          env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' },
          stage: stageInvolve(usd, { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' }),
        },
      );
      await involve(
        '59b-cap-currency-read-fails-with-the-guard-on',
        'offers read rejects, guard 1',
        usd,
        {
          world: capped,
          env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' },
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
      await involve(
        '60-cap-currency-guard-dry-run-only-logs',
        'guard dry-run',
        usd,
        {
          world: capped,
          env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: 'dry-run' },
        },
      );
      await involve(
        '61-tap-snapshot-is-copied-onto-the-order',
        'aff_sub3 names a tap',
        q({ aff_sub3: `t_${TAP.toHexString()}` }),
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

    // ---------------------------------------------------------- AccessTrade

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
    it('records AccessTrade postbacks', async () => {
      await network(
        '70-accesstrade-first-order-cannot-be-saved-with-the-update-guard-off',
        'legacy writer, guard unset: first save of a provider-identity order succeeds (#6501)',
        'accesstrade',
        at(),
        { env: { CONVERSION_UPDATE_GUARD_ENABLED: null } },
      );
      await network(
        '69-accesstrade-first-pending-order',
        'matched link, guard on',
        'accesstrade',
        at(),
      );
      await network(
        '72a-accesstrade-approval-of-a-stored-order-with-the-update-guard-off',
        'order stored with the guard on; the guard is unset for the approval',
        'accesstrade',
        at({ status: 'success' }),
        {
          stage: stageNetwork('accesstrade', at()),
          env: { CONVERSION_UPDATE_GUARD_ENABLED: null },
        },
      );
      await network(
        '71-accesstrade-same-order-again',
        'duplicate',
        'accesstrade',
        at(),
        { stage: stageNetwork('accesstrade', at()) },
      );
      await network(
        '72-accesstrade-approval-is-stored-and-stamped',
        'networks may approve by postback',
        'accesstrade',
        at({ status: 'success' }),
        { stage: stageNetwork('accesstrade', at()) },
      );
      await network(
        '73-accesstrade-first-seen-approval-is-stored',
        'no pull to confirm, not held',
        'accesstrade',
        at({ status: 'approved' }),
      );
      await network(
        '74-accesstrade-rejection',
        'status change',
        'accesstrade',
        at({ status: 'cancel' }),
        { stage: stageNetwork('accesstrade', at()) },
      );
      await network(
        '75-accesstrade-order-with-no-link-is-held',
        'other member',
        'accesstrade',
        at({ uid: USER2.toHexString() }),
      );
      await network(
        '76-accesstrade-order-stored-under-the-old-id-keeps-it',
        'legacy 31-bit id',
        'accesstrade',
        at(),
        {
          stage: async () => {
            const legacyId = legacyNetworkConversionId(
              'accesstrade',
              'AT-synthetic-1',
            );
            await withEnv(GUARD, () =>
              pick('legacy').upsertFromNetworkPostback(
                {
                  ...(MAPPERS.accesstrade(at()) as Row),
                  conversion_id: legacyId,
                },
                'accesstrade',
              ),
            );
          },
        },
      );
      await network(
        '77-accesstrade-approval-locks-the-confirmed-order',
        'lock on',
        'accesstrade',
        at({ status: 'success' }),
        { stage: stageNetwork('accesstrade', at()), env: LOCK },
      );
      const approvedAt = stages(
        stageNetwork('accesstrade', at({ status: 'success' })),
      );
      await network(
        '78-accesstrade-rejection-of-a-confirmed-order-writes-a-take-back',
        'line on',
        'accesstrade',
        at({ status: 'cancel' }),
        { stage: approvedAt, env: REVERSAL },
      );
      await network(
        '79-accesstrade-approval-while-a-take-back-is-open-is-not-restored',
        'restore_skipped: not authoritative',
        'accesstrade',
        at({ status: 'success' }),
        {
          stage: stages(
            approvedAt,
            stageNetwork('accesstrade', at({ status: 'cancel' }), REVERSAL),
          ),
          env: REVERSAL,
        },
      );
      await network(
        '80-accesstrade-store-read-fails-and-the-notice-is-not-saved',
        'predecessor read rejects',
        'accesstrade',
        at(),
        {
          fail: { collection: 'conversions', op: 'findOne', nth: 2 },
        },
      );
    });

    // -------------------------------------------------------------- Optimise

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
    it('records Optimise postbacks', async () => {
      await network(
        '81-optimise-first-pending-order',
        'matched link',
        'optimise',
        op(),
      );
      await network(
        '81a-optimise-first-order-with-the-update-guard-off',
        'legacy writer, guard unset: first save of a provider-identity order succeeds (#6501)',
        'optimise',
        op(),
        { env: { CONVERSION_UPDATE_GUARD_ENABLED: null } },
      );
      await network(
        '82-optimise-validated-order-is-stored-and-stamped',
        'validated',
        'optimise',
        op({ status: 'validated' }),
        { stage: stageNetwork('optimise', op()) },
      );
      await network(
        '83-optimise-rejection-passes-its-note-to-the-reason-queue',
        'rejectionReason',
        'optimise',
        op({ status: 'rejected', rejectionReason: 'synthetic: returned item' }),
        { stage: stageNetwork('optimise', op()) },
      );
    });

    // ---------------------------------------------------------------- Impact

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
    it('records Impact notices', async () => {
      await network(
        '84-impact-notice-without-a-link-is-dropped',
        'no mint, nothing stored',
        'impact',
        im({ SubId1: USER2.toHexString() }),
      );
      await network(
        '85-impact-notice-with-a-link-is-stored-pending',
        'matched',
        'impact',
        im(),
      );
      await network(
        '85a-impact-first-notice-with-the-update-guard-off',
        'legacy writer, guard unset: first save of a provider-identity order succeeds (#6501)',
        'impact',
        im(),
        { env: { CONVERSION_UPDATE_GUARD_ENABLED: null } },
      );
      await network(
        '86-impact-approved-notice-is-stored-as-pending',
        'D36',
        'impact',
        im({ State: 'APPROVED' }),
      );
      await network(
        '87-impact-reversed-notice-rejects',
        'status change',
        'impact',
        im({ State: 'REVERSED' }),
        { stage: stageNetwork('impact', im()) },
      );
      await network(
        '88-impact-notice-for-a-released-order-is-dropped',
        'released row',
        'impact',
        im({ State: 'PENDING' }),
        {
          stage: stages(
            stageNetwork('impact', im()),
            setRow(
              { source: 'impact' },
              {
                hold_release: {
                  at: new Date('2026-11-16T05:00:00.000Z'),
                  by: 'synthetic-reviewer',
                  reason: 'unmatched_attribution',
                },
              },
            ),
          ),
        },
      );
    });

    // ------------------------------------------------------------- failures

    it('records the failures the service handles', async () => {
      await involve(
        '90-store-read-for-the-stored-order-fails',
        'predecessor read rejects, lookup phase',
        q(),
        { fail: { collection: 'conversions', op: 'findOne', nth: 1 } },
      );
      await involve(
        '91-store-read-for-the-link-fails',
        'deeplinks read rejects',
        q(),
        { fail: { collection: 'deeplinks', op: 'findOne' } },
      );
      await involve(
        '92-store-read-for-the-owner-fails',
        'users read rejects',
        q(),
        { fail: { collection: 'users', op: 'findOne' } },
      );
      await involve(
        '93-store-read-for-compensations-fails',
        'walletadjustments read rejects',
        q({ adv_sub1: 'ORDER-11111111' }),
        { fail: { collection: 'walletadjustments', op: 'findOne' } },
      );
      await involve('94-order-write-fails', 'lifecycle write rejects', q(), {
        fail: { collection: 'conversions', op: 'findOneAndUpdate' },
      });
      await involve(
        '95-partner-word-write-fails-after-the-order-was-saved',
        'partner_status update rejects',
        q({ status: 'pending' }),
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
      await involve(
        '96-lock-write-fails-and-is-swallowed',
        'locked_cashback update rejects',
        q({ status: 'approved' }),
        {
          stage: stageInvolve(q()),
          env: { ...BRAKE, ...LOCK },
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
      await involve(
        '97-purchase-terms-write-fails-and-is-swallowed',
        'terms update rejects',
        q(),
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
    });

    // ---------------------------------------------------------- transactions

    it('records the task-v2 writer, which opens a transaction', async () => {
      await involve('100-v2-first-pending-order', 'transaction', q(), {
        kind: 'v2',
      });
      await involve(
        '101-v2-same-order-again',
        'duplicate in a transaction',
        q(),
        { kind: 'v2', stage: stageInvolve(q(), {}, 'v2') },
      );
      await involve(
        '102-v2-first-seen-approval-is-held',
        'quarantine rows',
        q({ conversion_id: '7002', status: 'approved' }),
        { kind: 'v2' },
      );
      await involve(
        '103-v2-rejection-of-a-stored-pending-order',
        'order stored by the legacy writer (no task-v2 version yet): the status change is applied, in a transaction',
        q({ status: 'rejected' }),
        { kind: 'v2', stage: stageInvolve(q()) },
      );
      await involve(
        '103a-v2-postback-on-an-order-task-v2-stored-is-quarantined-as-ambiguous',
        'order stored by task-v2, a postback carries no update time: provider_order_ambiguous',
        q({ status: 'rejected' }),
        { kind: 'v2', stage: stageInvolve(q(), {}, 'v2') },
      );
      await network(
        '104-v2-accesstrade-first-pending-order',
        'transaction',
        'accesstrade',
        at(),
        { kind: 'v2' },
      );
      await involve(
        '105-v2-write-fails-inside-the-transaction-and-it-aborts',
        'insert rejects inside',
        q(),
        {
          kind: 'v2',
          fail: { collection: 'transitions', op: 'create' },
        },
      );
    });
  },
);
