import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type {
  ConversionIngestPort,
  MintIdentity,
  MintNetwork,
} from './conversion-ingest.port';

/**
 * The contract every `ConversionIngestPort` adapter keeps (#6466 Part 4). The
 * MongoDB adapter runs it on a real replica set and on the in-memory fake; a
 * Postgres adapter runs the same suite.
 *
 * Every filter predicate of every read has a decoy: a row that meets every
 * other condition and differs in that one alone. Every branch of an either-or
 * (a source rule, the two partner ids, the identities of a link list) has a
 * row that only that branch matches. Every member-scoped read holds another
 * member's matching link. A sorted read is shown with its rows stored in an
 * order that is neither the sorted one nor its reverse, and with each decoy
 * older than the wanted link, so it would sort first. Every answer is checked
 * by its exact keys. A store failure rejects with an error whose message is
 * not the unfinished-port sentinel, so the red run, which points the port at a
 * stub that throws it, fails on the assertion. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'conversion-ingest port is not built';

type Row = Record<string, unknown>;

export interface ConversionIngestContractHarness {
  port(): ConversionIngestPort;
  reset(): Promise<void>;
  /**
   * Catalogue rows, written outside the port. `_id` is 24-digit hex text, and
   * the harness stores it in the store's own id kind. A key a row lacks is
   * absent, and a key set to null is stored as null.
   */
  storeOffers(rows: Row[]): Promise<void>;
  /** Tracking links, written outside the port. `_id` and `user_id` are hex text, stored as the store's own id kind. */
  storeLinks(rows: Row[]): Promise<void>;
  /** A port over a store whose every read fails. */
  brokenPort(): ConversionIngestPort;
}

/** A 24-digit hex id, the text of a row id or a member id. */
const hex = (n: number): string => `6466a${String(n).padStart(19, '0')}`;

/** `base` with `over` on top, and the keys in `omit` removed so they are absent. */
function row(base: Row, over: Row = {}, omit: string[] = []): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

/** A day of November 2026, at 05:00 UTC. */
const day = (d: number): Date => new Date(Date.UTC(2026, 10, d, 5));

async function expectRejection(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

/** A found row that holds `kept` exactly and `empty` with no value (absent or null), and nothing else. */
function expectFoundWithNoValue(
  found: unknown,
  empty: string,
  kept: Row = {},
): void {
  expect(found).not.toBeNull();
  expectPlainRow(found);
  const record = found as Row;
  const others = Object.keys(record).filter((key) => key !== empty);
  expect(others.sort()).toEqual(Object.keys(kept).sort());
  for (const [key, value] of Object.entries(kept)) {
    expect(record[key]).toEqual(value);
  }
  expect(record[empty] ?? null).toBeNull();
}

/** `[label, fields to set, fields to remove]`: the wanted row with one condition broken. */
type Decoy = [string, Row, string[]];

const MEMBER = hex(901);
const OTHER_MEMBER = hex(902);
/** The partner id Involve retargeted (it sits in `provider_offer_id` or `provider_merchant_id`). */
const PARTNER_ID = 4400;
/** A partner id no wanted row carries. */
const OTHER_PARTNER_ID = 6600;
const PARTNER_MERCHANT_ID = 5500;

/** The identity a member's link was issued under: offer 10, merchant 77. */
const DIRECT: MintIdentity = { offer_id: 10, merchant_id: 77 };
/** The relinked card's identity: offer 12, merchant 78. */
const RELINKED: MintIdentity = { offer_id: 12, merchant_id: 78 };

// ---- the stored rows ----------------------------------------------------------

/** The Involve catalogue row of offer 10, whose merchant is 77. */
const involveOffer = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(301),
      offer_id: 10,
      merchant_id: 77,
      source: 'involve',
      offer_name: 'Synthetic Shop',
      provider_offer_id: OTHER_PARTNER_ID,
      provider_merchant_id: PARTNER_MERCHANT_ID,
      currency: 'THB',
      max_cap: 50,
    },
    over,
    omit,
  );

/** The Involve catalogue row (offer 12, merchant 78) that partner id 4400 was relinked to. */
const relinkedOffer = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(311),
      offer_id: 12,
      merchant_id: 78,
      source: 'involve',
      offer_name: 'Relinked Shop',
      provider_offer_id: PARTNER_ID,
      provider_merchant_id: PARTNER_MERCHANT_ID,
      currency: 'THB',
    },
    over,
    omit,
  );

/** A legacy catalogue row of offer 10 with no source field, whose merchant is 79. */
const legacyOffer = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(321),
      offer_id: 10,
      merchant_id: 79,
      offer_name: 'Legacy Shop',
      provider_offer_id: OTHER_PARTNER_ID,
      currency: 'THB',
    },
    over,
    omit,
  );

/** A manual catalogue row bound to partner offer 4400 and partner merchant 5500. */
const manualOffer = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(331),
      offer_id: 13,
      merchant_id: 80,
      source: 'manual',
      offer_name: 'Manual Shop',
      provider_offer_id: PARTNER_ID,
      provider_merchant_id: PARTNER_MERCHANT_ID,
    },
    over,
    omit,
  );

/** A tracking link of MEMBER under DIRECT, minted through Involve on day `n`. */
const link = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(500 + n),
      user_id: MEMBER,
      offer_id: DIRECT.offer_id,
      merchant_id: DIRECT.merchant_id,
      source: 'involve',
      destination_hash: `hash-${n}`,
      tracking_url: `https://track.example.test/${n}`,
      createdAt: day(n),
      updatedAt: day(n),
    },
    over,
    omit,
  );

/** A link the same in every way but one: it differs from the wanted link in that condition alone. */
const PREDICATE_DECOYS: Decoy[] = [
  ["another member's link", { user_id: OTHER_MEMBER }, []],
  ['a link for another offer', { offer_id: 11 }, []],
  ['a link for another merchant', { merchant_id: 76 }, []],
];

/** The sources an Involve mint is recorded under, each with a link only that branch matches. */
const INVOLVE_SOURCE_BRANCHES: Decoy[] = [
  ['an involve link', { source: 'involve' }, []],
  ['an Xtra click link', { source: 'involve_xtra_click' }, []],
  ['a legacy link with no source field', {}, ['source']],
];

/** Links that are not an Involve mint, whatever else they match. */
const INVOLVE_SOURCE_DECOYS: Decoy[] = [
  ['a link whose source is null', { source: null }, []],
  ['an optimise link', { source: 'optimise' }, []],
  ['an accesstrade link', { source: 'accesstrade' }, []],
];

const OTHER_NETWORKS: MintNetwork[] = ['optimise', 'accesstrade', 'impact'];

/** For a network other than Involve: links of every other source, and one with none. */
const otherNetworkDecoys = (network: MintNetwork): Decoy[] => [
  ...['involve', 'involve_xtra_click', 'optimise', 'accesstrade', 'impact']
    .filter((source) => source !== network)
    .map((source): Decoy => [
      `a link whose source is ${source}`,
      { source },
      [],
    ]),
  ['a link with no source field', {}, ['source']],
  ['a link whose source is null', { source: null }, []],
];

const sortedIds = (ids: string[]): string[] => [...ids].sort();

export function describeConversionIngestPortContract(
  name: string,
  harness: () => ConversionIngestContractHarness,
): void {
  describe(`ConversionIngestPort contract: ${name}`, () => {
    let h: ConversionIngestContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('involveOfferMerchant', () => {
      it('returns the merchant id of the Involve row for the offer and nothing else: no store id, name, partner id or cap', async () => {
        await h.storeOffers([involveOffer()]);

        const found = await h.port().involveOfferMerchant(10);

        expectExactPortRow(found, ['merchant_id']);
        expect(found).toEqual({ merchant_id: 77 });
      });

      const DECOYS: Decoy[] = [
        ['a row for another offer', { offer_id: 11 }, []],
        ['a manual row', { source: 'manual' }, []],
        ['an optimise row', { source: 'optimise' }, []],
        ['a row with no source field', {}, ['source']],
        ['a row whose source is null', { source: null }, []],
      ];

      it.each(DECOYS)(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeOffers([
            involveOffer({ merchant_id: 99, ...over }, omit),
          ]);

          await expect(h.port().involveOfferMerchant(10)).resolves.toBeNull();
        },
      );

      it('answers the wanted row when a decoy of each kind is stored before it', async () => {
        await h.storeOffers([
          ...DECOYS.map(([, over, omit], i) =>
            involveOffer(
              { _id: hex(340 + i), merchant_id: 90 + i, ...over },
              omit,
            ),
          ),
          involveOffer(),
        ]);

        await expect(h.port().involveOfferMerchant(10)).resolves.toEqual({
          merchant_id: 77,
        });
      });

      it('finds a row that has no merchant id, as a row whose merchant id has no value', async () => {
        await h.storeOffers([involveOffer({}, ['merchant_id'])]);

        expectFoundWithNoValue(
          await h.port().involveOfferMerchant(10),
          'merchant_id',
        );
      });

      it('finds a row whose merchant id is stored as null, as a row whose merchant id has no value', async () => {
        await h.storeOffers([involveOffer({ merchant_id: null })]);

        expectFoundWithNoValue(
          await h.port().involveOfferMerchant(10),
          'merchant_id',
        );
      });

      it('answers null when the catalogue holds no row', async () => {
        await expect(h.port().involveOfferMerchant(10)).resolves.toBeNull();
      });
    });

    describe('relinkedInvolveOfferMerchant', () => {
      it('returns the merchant id of the Involve row bound to the partner id and nothing else', async () => {
        await h.storeOffers([relinkedOffer()]);

        const found = await h.port().relinkedInvolveOfferMerchant(PARTNER_ID);

        expectExactPortRow(found, ['merchant_id']);
        expect(found).toEqual({ merchant_id: 78 });
      });

      it.each<[string, Row]>([
        [
          'its partner offer id alone',
          {
            provider_offer_id: PARTNER_ID,
            provider_merchant_id: OTHER_PARTNER_ID,
          },
        ],
        [
          'its partner merchant id alone',
          {
            provider_offer_id: OTHER_PARTNER_ID,
            provider_merchant_id: PARTNER_ID,
          },
        ],
      ])('finds a row through %s', async (_label, over) => {
        await h.storeOffers([relinkedOffer(over)]);

        await expect(
          h.port().relinkedInvolveOfferMerchant(PARTNER_ID),
        ).resolves.toEqual({ merchant_id: 78 });
      });

      it.each<Decoy>([
        ['a manual row', { source: 'manual' }, []],
        ['a row with no source field', {}, ['source']],
        ['a row whose source is null', { source: null }, []],
        [
          'a row that carries neither partner id',
          {
            provider_offer_id: OTHER_PARTNER_ID,
            provider_merchant_id: PARTNER_MERCHANT_ID,
          },
          [],
        ],
        [
          'a row whose own offer id is the partner id and neither partner id is',
          { offer_id: PARTNER_ID, provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
      ])(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeOffers([relinkedOffer(over, omit)]);

          await expect(
            h.port().relinkedInvolveOfferMerchant(PARTNER_ID),
          ).resolves.toBeNull();
        },
      );

      it('finds a row that has no merchant id, as a row whose merchant id has no value', async () => {
        await h.storeOffers([relinkedOffer({}, ['merchant_id'])]);

        expectFoundWithNoValue(
          await h.port().relinkedInvolveOfferMerchant(PARTNER_ID),
          'merchant_id',
        );
      });

      it('answers null when no row carries the partner id', async () => {
        await h.storeOffers([involveOffer()]);

        await expect(
          h.port().relinkedInvolveOfferMerchant(PARTNER_ID),
        ).resolves.toBeNull();
      });
    });

    describe('legacyOfferMerchant', () => {
      it('returns the merchant id of the row for the offer that has no source field, and nothing else', async () => {
        await h.storeOffers([legacyOffer()]);

        const found = await h.port().legacyOfferMerchant(10);

        expectExactPortRow(found, ['merchant_id']);
        expect(found).toEqual({ merchant_id: 79 });
      });

      it.each<Decoy>([
        ['an Involve row', { source: 'involve' }, []],
        ['a manual row', { source: 'manual' }, []],
        ['a row whose source is null', { source: null }, []],
        ['a row for another offer', { offer_id: 11 }, []],
      ])(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeOffers([legacyOffer(over, omit)]);

          await expect(h.port().legacyOfferMerchant(10)).resolves.toBeNull();
        },
      );

      it('finds a legacy row that has no merchant id, as a row whose merchant id has no value', async () => {
        await h.storeOffers([legacyOffer({}, ['merchant_id'])]);

        expectFoundWithNoValue(
          await h.port().legacyOfferMerchant(10),
          'merchant_id',
        );
      });

      it('answers null when the catalogue holds no row', async () => {
        await expect(h.port().legacyOfferMerchant(10)).resolves.toBeNull();
      });
    });

    describe('hasManualProviderBinding', () => {
      it('answers true for a manual row with the partner offer and merchant', async () => {
        await h.storeOffers([manualOffer()]);

        await expect(
          h.port().hasManualProviderBinding(PARTNER_ID, PARTNER_MERCHANT_ID),
        ).resolves.toBe(true);
      });

      it.each<Decoy>([
        ['an Involve row', { source: 'involve' }, []],
        ['a row with no source field', {}, ['source']],
        [
          'a row for another partner offer',
          { provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
        [
          'a row for another partner merchant',
          { provider_merchant_id: 5501 },
          [],
        ],
        ['a row with no partner merchant', {}, ['provider_merchant_id']],
      ])(
        'answers false for %s when a partner merchant is given',
        async (_label, over, omit) => {
          await h.storeOffers([manualOffer(over, omit)]);

          await expect(
            h.port().hasManualProviderBinding(PARTNER_ID, PARTNER_MERCHANT_ID),
          ).resolves.toBe(false);
        },
      );

      it.each<Decoy>([
        ['the partner merchant', {}, []],
        ['another partner merchant', { provider_merchant_id: 5501 }, []],
        ['no partner merchant', {}, ['provider_merchant_id']],
      ])(
        'answers true for a manual row with %s when no partner merchant is given',
        async (_label, over, omit) => {
          await h.storeOffers([manualOffer(over, omit)]);

          await expect(
            h.port().hasManualProviderBinding(PARTNER_ID, null),
          ).resolves.toBe(true);
        },
      );

      it.each<Decoy>([
        ['an Involve row', { source: 'involve' }, []],
        [
          'a row for another partner offer',
          { provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
      ])(
        'answers false for %s when no partner merchant is given',
        async (_label, over, omit) => {
          await h.storeOffers([manualOffer(over, omit)]);

          await expect(
            h.port().hasManualProviderBinding(PARTNER_ID, null),
          ).resolves.toBe(false);
        },
      );

      it('answers false when the catalogue holds no row', async () => {
        await expect(
          h.port().hasManualProviderBinding(PARTNER_ID, PARTNER_MERCHANT_ID),
        ).resolves.toBe(false);
        await expect(
          h.port().hasManualProviderBinding(PARTNER_ID, null),
        ).resolves.toBe(false);
      });
    });

    describe('relinkedInvolveCatalogueIdentity', () => {
      it("returns the relinked row's own offer id and merchant id and nothing else", async () => {
        await h.storeOffers([relinkedOffer()]);

        const found = await h
          .port()
          .relinkedInvolveCatalogueIdentity(PARTNER_ID);

        expectExactPortRow(found, ['offer_id', 'merchant_id']);
        expect(found).toEqual({ offer_id: 12, merchant_id: 78 });
      });

      it.each<Decoy>([
        ['an Involve row', { source: 'involve' }, []],
        ['a row whose source is null', { source: null }, []],
        ['a legacy row with no source field', {}, ['source']],
        [
          'a row bound through its partner offer id alone',
          {
            provider_offer_id: PARTNER_ID,
            provider_merchant_id: OTHER_PARTNER_ID,
          },
          [],
        ],
        [
          'a row bound through its partner merchant id alone',
          {
            provider_offer_id: OTHER_PARTNER_ID,
            provider_merchant_id: PARTNER_ID,
          },
          [],
        ],
      ])('finds %s', async (_label, over, omit) => {
        await h.storeOffers([relinkedOffer(over, omit)]);

        await expect(
          h.port().relinkedInvolveCatalogueIdentity(PARTNER_ID),
        ).resolves.toEqual({ offer_id: 12, merchant_id: 78 });
      });

      it.each<Decoy>([
        ['a manual row', { source: 'manual' }, []],
        ['an optimise row', { source: 'optimise' }, []],
        [
          'a row that carries neither partner id',
          {
            provider_offer_id: OTHER_PARTNER_ID,
            provider_merchant_id: PARTNER_MERCHANT_ID,
          },
          [],
        ],
        [
          'a row whose own offer id is the partner id and neither partner id is',
          { offer_id: PARTNER_ID, provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
      ])(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeOffers([relinkedOffer(over, omit)]);

          await expect(
            h.port().relinkedInvolveCatalogueIdentity(PARTNER_ID),
          ).resolves.toBeNull();
        },
      );

      it('finds a row that has no merchant id, with its offer id and a merchant id that has no value', async () => {
        await h.storeOffers([relinkedOffer({}, ['merchant_id'])]);

        expectFoundWithNoValue(
          await h.port().relinkedInvolveCatalogueIdentity(PARTNER_ID),
          'merchant_id',
          { offer_id: 12 },
        );
      });

      it('answers null when no row carries the partner id', async () => {
        await h.storeOffers([involveOffer()]);

        await expect(
          h.port().relinkedInvolveCatalogueIdentity(PARTNER_ID),
        ).resolves.toBeNull();
      });
    });

    describe('hasMint', () => {
      it.each(INVOLVE_SOURCE_BRANCHES)(
        'counts %s as an Involve mint',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit)]);

          await expect(
            h.port().hasMint(MEMBER, 'involve', DIRECT),
          ).resolves.toBe(true);
        },
      );

      it.each(INVOLVE_SOURCE_DECOYS)(
        'does not count %s as an Involve mint',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit)]);

          await expect(
            h.port().hasMint(MEMBER, 'involve', DIRECT),
          ).resolves.toBe(false);
        },
      );

      it.each(OTHER_NETWORKS)(
        'counts a link whose source is %s for that network',
        async (network) => {
          await h.storeLinks([link(1, { source: network })]);

          await expect(h.port().hasMint(MEMBER, network, DIRECT)).resolves.toBe(
            true,
          );
        },
      );

      describe.each(OTHER_NETWORKS)('for %s', (network) => {
        it.each(otherNetworkDecoys(network))(
          'does not count %s',
          async (_label, over, omit) => {
            await h.storeLinks([link(1, over, omit)]);

            await expect(
              h.port().hasMint(MEMBER, network, DIRECT),
            ).resolves.toBe(false);
          },
        );
      });

      describe.each<MintNetwork>(['involve', ...OTHER_NETWORKS])(
        'on %s',
        (network) => {
          it.each(PREDICATE_DECOYS)(
            'does not count %s, which meets every other condition',
            async (_label, over, omit) => {
              await h.storeLinks([link(1, { source: network, ...over }, omit)]);

              await expect(
                h.port().hasMint(MEMBER, network, DIRECT),
              ).resolves.toBe(false);
            },
          );
        },
      );

      it('looks for the identity it is given: a link under the relinked card counts for that identity only', async () => {
        await h.storeLinks([link(1, RELINKED)]);

        await expect(
          h.port().hasMint(MEMBER, 'involve', RELINKED),
        ).resolves.toBe(true);
        await expect(h.port().hasMint(MEMBER, 'involve', DIRECT)).resolves.toBe(
          false,
        );
      });

      it('answers false when the member has no link', async () => {
        await expect(h.port().hasMint(MEMBER, 'involve', DIRECT)).resolves.toBe(
          false,
        );
      });
    });

    describe('firstMint', () => {
      it('returns the creation time of the oldest qualifying link and nothing else', async () => {
        // Stored in an order that is neither the sorted one nor its reverse.
        await h.storeLinks([link(3), link(1), link(2)]);

        const found = await h.port().firstMint(MEMBER, 'involve', DIRECT);

        expectExactPortRow(found, ['createdAt']);
        expect(found).toEqual({ createdAt: day(1) });
      });

      it.each(PREDICATE_DECOYS)(
        'passes over %s, though it is older',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit), link(5)]);

          await expect(
            h.port().firstMint(MEMBER, 'involve', DIRECT),
          ).resolves.toEqual({ createdAt: day(5) });
        },
      );

      it.each(INVOLVE_SOURCE_BRANCHES)(
        'finds %s on its own as an Involve mint',
        async (_label, over, omit) => {
          await h.storeLinks([link(4, over, omit)]);

          await expect(
            h.port().firstMint(MEMBER, 'involve', DIRECT),
          ).resolves.toEqual({ createdAt: day(4) });
        },
      );

      it.each(INVOLVE_SOURCE_DECOYS)(
        'passes over %s for Involve, though it is older',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit), link(5)]);

          await expect(
            h.port().firstMint(MEMBER, 'involve', DIRECT),
          ).resolves.toEqual({ createdAt: day(5) });
        },
      );

      describe.each(OTHER_NETWORKS)('for %s', (network) => {
        it('finds the oldest link whose source is the network', async () => {
          await h.storeLinks([
            link(6, { source: network }),
            link(4, { source: network }),
            link(5, { source: network }),
          ]);

          await expect(
            h.port().firstMint(MEMBER, network, DIRECT),
          ).resolves.toEqual({ createdAt: day(4) });
        });

        it.each(otherNetworkDecoys(network))(
          'passes over %s, though it is older',
          async (_label, over, omit) => {
            await h.storeLinks([
              link(1, over, omit),
              link(5, { source: network }),
            ]);

            await expect(
              h.port().firstMint(MEMBER, network, DIRECT),
            ).resolves.toEqual({ createdAt: day(5) });
          },
        );
      });

      it('answers a link with no creation time before every dated link, as a found row whose creation time has no value', async () => {
        await h.storeLinks([link(2), link(7, {}, ['createdAt']), link(1)]);

        expectFoundWithNoValue(
          await h.port().firstMint(MEMBER, 'involve', DIRECT),
          'createdAt',
        );
      });

      it('answers null when the member has no qualifying link', async () => {
        await h.storeLinks([link(1, { user_id: OTHER_MEMBER })]);

        await expect(
          h.port().firstMint(MEMBER, 'involve', DIRECT),
        ).resolves.toBeNull();
      });
    });

    describe('mintIds', () => {
      it('returns the id of each qualifying link as text', async () => {
        await h.storeLinks([link(1), link(2)]);

        const ids = await h.port().mintIds(MEMBER, 'involve', [DIRECT]);

        expect(ids.every((id) => typeof id === 'string')).toBe(true);
        expect(sortedIds(ids)).toEqual([hex(501), hex(502)]);
      });

      it('returns the links of every identity, each through a link only that identity matches', async () => {
        await h.storeLinks([link(1), link(2, RELINKED), link(3)]);

        expect(
          sortedIds(
            await h.port().mintIds(MEMBER, 'involve', [DIRECT, RELINKED]),
          ),
        ).toEqual([hex(501), hex(502), hex(503)]);
        expect(
          sortedIds(await h.port().mintIds(MEMBER, 'involve', [RELINKED])),
        ).toEqual([hex(502)]);
        expect(
          sortedIds(await h.port().mintIds(MEMBER, 'involve', [DIRECT])),
        ).toEqual([hex(501), hex(503)]);
      });

      it("matches an identity's offer and merchant together: a link with one identity's offer and the other's merchant is left out", async () => {
        await h.storeLinks([
          link(1, {
            offer_id: DIRECT.offer_id,
            merchant_id: RELINKED.merchant_id,
          }),
          link(2, {
            offer_id: RELINKED.offer_id,
            merchant_id: DIRECT.merchant_id,
          }),
          link(3),
        ]);

        expect(
          sortedIds(
            await h.port().mintIds(MEMBER, 'involve', [DIRECT, RELINKED]),
          ),
        ).toEqual([hex(503)]);
      });

      it('lists a link once when two identities are the same', async () => {
        await h.storeLinks([link(1)]);

        expect(
          await h.port().mintIds(MEMBER, 'involve', [DIRECT, DIRECT]),
        ).toEqual([hex(501)]);
      });

      it.each(PREDICATE_DECOYS)(
        'leaves out %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeLinks([link(1), link(2, over, omit)]);

          expect(
            await h.port().mintIds(MEMBER, 'involve', [DIRECT, RELINKED]),
          ).toEqual([hex(501)]);
        },
      );

      it('lists a link of each Involve source branch, and none whose source is null or another network', async () => {
        await h.storeLinks([
          ...INVOLVE_SOURCE_BRANCHES.map(([, over, omit], i) =>
            link(1 + i, over, omit),
          ),
          ...INVOLVE_SOURCE_DECOYS.map(([, over, omit], i) =>
            link(11 + i, over, omit),
          ),
        ]);

        expect(
          sortedIds(await h.port().mintIds(MEMBER, 'involve', [DIRECT])),
        ).toEqual([hex(501), hex(502), hex(503)]);
      });

      it.each(INVOLVE_SOURCE_BRANCHES)(
        'lists %s on its own',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit)]);

          expect(await h.port().mintIds(MEMBER, 'involve', [DIRECT])).toEqual([
            hex(501),
          ]);
        },
      );

      describe.each(OTHER_NETWORKS)('for %s', (network) => {
        it('lists only the links whose source is the network', async () => {
          await h.storeLinks([
            link(1, { source: network }),
            ...otherNetworkDecoys(network).map(([, over, omit], i) =>
              link(11 + i, over, omit),
            ),
          ]);

          expect(await h.port().mintIds(MEMBER, network, [DIRECT])).toEqual([
            hex(501),
          ]);
        });

        it.each(PREDICATE_DECOYS)(
          'leaves out %s',
          async (_label, over, omit) => {
            await h.storeLinks([
              link(1, { source: network }),
              link(2, { source: network, ...over }, omit),
            ]);

            expect(await h.port().mintIds(MEMBER, network, [DIRECT])).toEqual([
              hex(501),
            ]);
          },
        );
      });

      it('answers an empty list when the member has no qualifying link', async () => {
        await h.storeLinks([link(1, { user_id: OTHER_MEMBER })]);

        await expect(
          h.port().mintIds(MEMBER, 'involve', [DIRECT]),
        ).resolves.toEqual([]);
      });
    });

    describe('a member id that is not the text of a store id', () => {
      it.each<[string, (port: ConversionIngestPort) => Promise<unknown>]>([
        ['hasMint', (p) => p.hasMint('not-a-member-id', 'involve', DIRECT)],
        ['firstMint', (p) => p.firstMint('not-a-member-id', 'involve', DIRECT)],
        ['mintIds', (p) => p.mintIds('not-a-member-id', 'involve', [DIRECT])],
      ])('rejects from %s', async (_name, call) => {
        await h.storeLinks([link(1)]);

        await expectRejection(() => call(h.port()));
      });
    });

    describe('a store failure', () => {
      it.each<[string, (port: ConversionIngestPort) => Promise<unknown>]>([
        ['involveOfferMerchant', (p) => p.involveOfferMerchant(10)],
        [
          'relinkedInvolveOfferMerchant',
          (p) => p.relinkedInvolveOfferMerchant(PARTNER_ID),
        ],
        ['legacyOfferMerchant', (p) => p.legacyOfferMerchant(10)],
        [
          'hasManualProviderBinding with a partner merchant',
          (p) => p.hasManualProviderBinding(PARTNER_ID, PARTNER_MERCHANT_ID),
        ],
        [
          'hasManualProviderBinding with no partner merchant',
          (p) => p.hasManualProviderBinding(PARTNER_ID, null),
        ],
        [
          'relinkedInvolveCatalogueIdentity',
          (p) => p.relinkedInvolveCatalogueIdentity(PARTNER_ID),
        ],
        ['hasMint', (p) => p.hasMint(MEMBER, 'involve', DIRECT)],
        [
          'hasMint on another network',
          (p) => p.hasMint(MEMBER, 'impact', DIRECT),
        ],
        ['firstMint', (p) => p.firstMint(MEMBER, 'involve', DIRECT)],
        ['mintIds', (p) => p.mintIds(MEMBER, 'involve', [DIRECT, RELINKED])],
      ])(
        'rejects from %s and never answers null, false or empty',
        async (_name, call) => {
          await expectRejection(() => call(h.brokenPort()));
        },
      );
    });
  });
}
