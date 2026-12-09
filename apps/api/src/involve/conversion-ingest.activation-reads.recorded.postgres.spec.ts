import {
  externalPostgresConfigured,
  postgresTestSkipReason,
} from 'src/test-support/local-postgres';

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
  usePgIngestRig,
  type Fail,
  type Row,
  type World,
} from './testing/conversion-ingest-recording.postgres';

const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

externalPostgresConfigured();
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

type Query = Record<string, string | Date>;
const wire = (query: Query): Record<string, string> =>
  Object.fromEntries(
    Object.entries(query).map(([key, value]) => [
      key,
      value instanceof Date ? stamp(value) : value,
    ]),
  );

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

function untagged(query: Query): Query {
  const copy = { ...query };
  delete copy.aff_sub;
  return copy;
}

function withoutReceipt(query: Query): Query {
  const copy = { ...query };
  delete copy.aff_sub2;
  return copy;
}

function shaped(base: Row, over: Row, omit: string[]): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

const ORDER = 'ORDER-11111111';
const COMPENSATION = oid('c7', 1);
const LATER_COMPENSATION = oid('c7', 2);

const compensation = (over: Row = {}, omit: string[] = []): Row =>
  shaped(
    {
      _id: COMPENSATION,
      user_id: USER,
      type: 'credit',
      reward_kind: 'compensation',
      amount: 10,
      currency: 'THB',
      idempotency_key:
        (
          over._id as { toHexString?: () => string } | undefined
        )?.toHexString?.() ?? COMPENSATION.toHexString(),
      compensation_order: {
        partner: 'involve',
        offer_id: 10,
        merchant_id: 77,
        shop: 'Synthetic Shop',
        order_number: ORDER,
        order_number_key: ORDER,
      },
      createdAt: new Date('2026-11-14T05:00:00.000Z'),
    },
    over,
    omit,
  );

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

const MANUAL_OFFER: Row = {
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

const manualWorld = (receipts: Row[]): World =>
  plus({ offers: [MANUAL_OFFER], activations: receipts, dropMints: true });

const linkageRead = (query: { getFilter(): Row }): boolean => {
  const { sql } = query.getFilter() as { sql: string };
  return /\bWHERE\s+id\s*=/i.test(sql) && !/\bsource\s*=/i.test(sql);
};

describePostgres(
  'conversion ingest activation and compensation reads, recorded on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(180_000);

    const rig = usePgIngestRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-activation-reads`,
      schemaPrefix: 'recorded_ingest_activation',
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
    const { replay, withFailure, seed, pick, stages, pool, schema } = rig;

    type Options = {
      stage?: () => Promise<void>;
      world?: World;
      fail?: Fail;
    };

    async function start(options: Options) {
      await seed(options.world ?? plus({}));
      await options.stage?.();
    }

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
              await pool().query(
                `DELETE FROM "${schema()}".gogosense_activation_events WHERE id = $1`,
                [MANUAL_ACTIVATION.toHexString()],
              );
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
