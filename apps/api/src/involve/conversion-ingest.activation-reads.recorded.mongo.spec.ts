import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';

import {
  ACTIVATION,
  ENV_KEYS,
  MANUAL_ACTIVATION,
  MINT_AT,
  PURCHASE,
  USER,
  caught,
  oid,
  plus,
  stamp,
  tag,
  useIngestRig,
  type Fail,
  type Row,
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
 * #6466 Part 7. The arms of the conversion ingest's activation and
 * compensation reads that the recordings of Parts 1 to 3 do not reach,
 * recorded on the code before those reads move behind the data-access layer.
 * A coverage run of the nine recorded specs (the seven `conversion-ingest`
 * suites, `optimise` and `tasks`) on that code left these arms untaken:
 *
 * - the member's compensation (`findOrderCompensation`): a compensation whose
 *   creation time is missing, stored as text, or text that is no date; and,
 *   though not a branch, two compensations for the order, so the answer
 *   depends on the read's oldest-first sort (01 to 04);
 * - the manual-offer receipt (`findOwnedManualOfferActivation`): an activation
 *   id that is not the text of a store id, a store failure, and a live receipt
 *   the read finds but the service cannot use (10 to 13);
 * - the activation linkage (`applyActivationLinkage`): a store failure, a
 *   notice with no member tag, an activation whose member is stored as a store
 *   id or not at all, a manual receipt whose partner identity does not match
 *   the notice, and the two repeats that recover the stored attribution when
 *   the receipt row is gone or the notice carries no receipt id (20 to 26).
 *
 * Not recorded, and why: the arms where the service has no activation model or
 * no compensation model (every rig wires both, as InvolveModule does; the
 * module spec pins them on a stub port); a compensation read for a member id
 * that is not the text of a store id (no recorded step reaches it: the
 * postback paths set a member id only from a parsed tag, and both claim-attach
 * paths refuse such a member before the read); and a manual receipt checked
 * against a notice with no currency
 * (the postback mapper always sets one, `THB` when the notice names none, and
 * no recorded pull or upsertConversion step carries a manual receipt).
 *
 * Each step runs on a real MongoDB replica set (`npm run test:mongo`; skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI) and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-activation-reads/`. KEPT, REAL
 * and STUBBED are as in Part 1's postback suite
 * (`conversion-ingest.recorded.mongo.spec.ts`), whose harness this spec shares:
 * the call, what it answered or threw, the log lines, the stand-ins' calls, the
 * driver commands and the rows left behind. Every id is synthetic, hosts end in
 * `example.test`, and the clock and the environment variables are set per step
 * and restored in `finally`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Query = Record<string, string | Date>;
/**
 * The query as sent: Involve's zone-less local stamp, built from the instant
 * the recording names, so the stored purchase time does not depend on TZ.
 */
const wire = (query: Query): Record<string, string> =>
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

/** `query` without its member tag. */
function untagged(query: Query): Query {
  const copy = { ...query };
  delete copy.aff_sub;
  return copy;
}

/** `query` without its receipt id. */
function withoutReceipt(query: Query): Query {
  const copy = { ...query };
  delete copy.aff_sub2;
  return copy;
}

/** A row with `over` on top and the keys in `omit` removed, so they are absent. */
function shaped(base: Row, over: Row, omit: string[]): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

const ORDER = 'ORDER-11111111';
const COMPENSATION = oid('c7', 1);
const LATER_COMPENSATION = oid('c7', 2);

/** The member's compensation for ORDER, made on 14 Nov. */
const compensation = (over: Row = {}, omit: string[] = []): Row =>
  shaped(
    {
      _id: COMPENSATION,
      user_id: USER,
      type: 'credit',
      reward_kind: 'compensation',
      amount: 10,
      currency: 'THB',
      compensation_order: { order_number_key: ORDER },
      createdAt: new Date('2026-11-14T05:00:00.000Z'),
    },
    over,
    omit,
  );

/** A GoGoTrack activation of the member for offer 10. */
const activation = (over: Row = {}, omit: string[] = []): Row =>
  shaped(
    {
      _id: ACTIVATION,
      user_id: USER.toHexString(),
      merchant_id: 'synthetic-merchant',
      offer_id: 10,
      network_merchant_id: 77,
      source: 'gototrack',
      deeplink: 'https://go.example.test/a',
      createdAt: MINT_AT,
    },
    over,
    omit,
  );

/** The manual catalogue row that binds Involve's offer 10 and merchant 77. */
const MANUAL_OFFER: Row = {
  source: 'manual',
  offer_id: 900001,
  merchant_id: 900001,
  provider_offer_id: 10,
  provider_merchant_id: 77,
  currency: 'THB',
};

/** A live manual-offer receipt of the member for that row. */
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

/** The world of a manual-offer order: the binding row and `receipts`, no issued link. */
const manualWorld = (receipts: Row[]): World =>
  plus({ offers: [MANUAL_OFFER], activations: receipts, dropMints: true });

/** The linkage read alone: the activation read by its id and nothing else. */
const linkageRead = (query: { getFilter(): Row }): boolean =>
  Object.keys(query.getFilter()).join() === '_id';

describeLocalMongo(
  'conversion ingest activation and compensation reads, recorded before the layer list (#6466 Part 7)',
  () => {
    jest.setTimeout(180_000);

    const rig = useIngestRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-activation-reads`,
      databasePrefix: 'recorded_ingest_activation',
      baseMongoUri: baseMongoUri!,
      fxToUsd: mockFxToUsd,
      fxRate: () => 0.74,
      tapSnapshot: () => undefined,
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
    const { models, replay, withFailure, seed, pick, stages } = rig;

    type Options = {
      /** Stored state made through the service before the step. */
      stage?: () => Promise<void>;
      /** The world the step starts from. */
      world?: World;
      /** One store call that fails, as a one-shot rejection before the driver. */
      fail?: Fail;
    };

    /** Reset and seed the world, then run the stage that stores earlier state. */
    async function start(options: Options) {
      await seed(options.world ?? plus({}));
      await options.stage?.();
    }

    /** Involve: one `upsertFromPostback` step on the legacy writer. */
    const involve = (
      name: string,
      note: string,
      query: Query,
      options: Options = {},
    ) =>
      replay(
        name,
        { method: 'upsertFromPostback', note, kind: 'legacy', env: {}, query },
        () =>
          caught(() =>
            withFailure(options.fail, () =>
              pick('legacy').upsertFromPostback(wire(query)),
            ),
          ),
        () => start(options),
      );

    /** Store a row the way production does: through the service. */
    const stageInvolve = (query: Query) => async () => {
      await pick('legacy').upsertFromPostback(wire(query));
    };

    beforeEach(() => {
      for (const key of ENV_KEYS) delete process.env[key];
    });

    it('records the compensation read on a creation time that is missing, text or no date, and on two compensations', async () => {
      await involve(
        '01-compensation-with-no-creation-time-holds-the-order-with-no-time',
        'the compensation row has no createdAt: the order is held and the hold names no compensation time',
        q({ adv_sub1: ORDER }),
        { world: plus({ lines: [compensation({}, ['createdAt'])] }) },
      );
      await involve(
        '02-compensation-whose-creation-time-is-text-holds-the-order-at-that-time',
        'createdAt is stored as ISO text: the hold names the time the text spells',
        q({ adv_sub1: ORDER }),
        {
          world: plus({
            lines: [compensation({ createdAt: '2026-11-14T05:00:00.000Z' })],
          }),
        },
      );
      await involve(
        '03-compensation-whose-creation-time-is-no-date-holds-the-order-with-no-time',
        'createdAt is text that is no date: the order is held and the hold names no compensation time',
        q({ adv_sub1: ORDER }),
        {
          world: plus({ lines: [compensation({ createdAt: 'not a date' })] }),
        },
      );
      await involve(
        '04-oldest-of-two-compensations-for-the-order-names-the-hold',
        'two compensations for the order, the later one stored first: the read sorts oldest first, so the hold names the 12 Nov one',
        q({ adv_sub1: ORDER }),
        {
          world: plus({
            lines: [
              compensation({
                _id: LATER_COMPENSATION,
                createdAt: new Date('2026-11-14T05:00:00.000Z'),
              }),
              compensation({ createdAt: new Date('2026-11-12T05:00:00.000Z') }),
            ],
          }),
        },
      );
    });

    it('records the manual-offer receipt read on an id that is no store id, a store failure and a receipt it cannot use', async () => {
      await involve(
        '10-receipt-id-that-is-no-store-id-reads-no-activation',
        'aff_sub2 is not the text of a store id: neither activation read is sent, and the order of an ordinary offer is ingested as usual',
        q({ aff_sub2: 'not-a-store-id' }),
      );
      await involve(
        '11-receipt-id-that-is-no-store-id-on-a-manual-offer-is-held',
        'the same on the manual offer: no activation read, and with no usable receipt the order is held as one that needs a receipt',
        q({ aff_sub2: 'not-a-store-id' }),
        { world: manualWorld([manualActivation()]) },
      );
      await involve(
        '12-store-read-for-the-manual-receipt-fails',
        'the first activation read (the owned live receipt) rejects: the lookup phase fails and the notice is not saved',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: manualWorld([manualActivation()]),
          fail: { collection: 'activations', op: 'findOne', nth: 1 },
        },
      );
      await involve(
        '13-live-receipt-whose-policy-names-another-catalogue-offer-is-not-used',
        'the receipt is found but its catalogue policy names offer 900002, not its own 900001: it is not used, and the linkage holds the order as a manual identity mismatch',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: manualWorld([manualActivation({ catalog_offer_id: 900002 })]),
        },
      );
    });

    it('records the activation linkage read on a store failure, a notice with no tag, the stored member forms, a manual identity mismatch and the recovered receipts', async () => {
      await involve(
        '20-store-read-for-the-activation-receipt-fails',
        'the read of the activation by its id rejects: the notice is not saved',
        q({ aff_sub2: ACTIVATION.toHexString() }),
        {
          world: plus({ activations: [activation()] }),
          fail: {
            collection: 'activations',
            op: 'findOne',
            when: linkageRead,
          },
        },
      );
      await involve(
        '21-activation-receipt-on-a-notice-with-no-member-tag-is-not-stamped',
        'aff_sub2 names a stored activation but the notice tags no member: no receipt is stamped, and the order is held as unattributed',
        untagged(q({ aff_sub2: ACTIVATION.toHexString() })),
        { world: plus({ activations: [activation()] }) },
      );
      await involve(
        '22-activation-whose-member-is-stored-as-a-store-id-matches-by-its-text',
        'the activation keeps its member as an ObjectId, not text: its text is the tagged member, so the receipt is stamped',
        q({ aff_sub2: ACTIVATION.toHexString() }),
        { world: plus({ activations: [activation({ user_id: USER })] }) },
      );
      await involve(
        '23-activation-with-no-member-is-held-as-another-members',
        'the activation has no user_id: its member reads as empty text, so the order is held as an activation of another member',
        q({ aff_sub2: ACTIVATION.toHexString() }),
        { world: plus({ activations: [activation({}, ['user_id'])] }) },
      );
      await involve(
        '24-live-manual-receipt-for-another-partner-offer-is-held-as-a-mismatch',
        'the receipt is for partner offer 11: the owned-receipt read does not find it for offer 10, the linkage read does, and the order is held as a manual identity mismatch',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        { world: manualWorld([manualActivation({ provider_offer_id: 11 })]) },
      );
      await involve(
        '25-repeat-notice-whose-receipt-row-is-gone-recovers-the-stored-receipt',
        'the order was stored with its manual receipt, then the receipt row was removed: the linkage read finds nothing and the stored attribution is recovered',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: manualWorld([manualActivation()]),
          stage: stages(
            stageInvolve(q({ aff_sub2: MANUAL_ACTIVATION.toHexString() })),
            async () => {
              await models.activations.collection.deleteOne({
                _id: MANUAL_ACTIVATION,
              });
            },
          ),
        },
      );
      await involve(
        '26-repeat-notice-with-no-receipt-id-keeps-the-stored-receipt-but-is-held-as-unmatched',
        'the order was stored with its manual receipt; the repeat carries no aff_sub2, so no activation is read: the linkage recovers the stored attribution, and the attribution check, which needs a live receipt or a receipt id, holds the order as unmatched',
        withoutReceipt(q({ aff_sub2: MANUAL_ACTIVATION.toHexString() })),
        {
          world: manualWorld([manualActivation()]),
          stage: stageInvolve(q({ aff_sub2: MANUAL_ACTIVATION.toHexString() })),
        },
      );
    });
  },
);
