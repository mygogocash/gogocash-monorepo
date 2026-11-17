import type { OfferSource } from './schemas/offer.schema';
import type { OfferCashbackAllowedPort } from './offer-cashback-allowed.port';

/**
 * The contract every `OfferCashbackAllowedPort` adapter keeps (#6463 Part 5).
 * The MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each read is pinned by rows the filter must exclude, and those rows stay
 * in the store. `exists` has an implicit limit of one, so two matching rows
 * still answer a boolean, never a list. `distinct` has no limit: both
 * matching values come back, including the card's own id and a
 * `provider_offer_id` stored as text. A store failure throws. Nothing here
 * answers false or an empty list for a failure.
 *
 * The unique `{ source, offer_id }` index allows one Involve row and one
 * legacy row (no source) per offer id. Those two are the limit pin.
 *
 * A filter that lists two sources (`source: { $in: ['involve', null] }`) or
 * two fields (a `$or` over `offer_id` and `provider_offer_id`) is pinned
 * branch by branch. Each branch has a flagged row that only that branch
 * matches, and the test reads the stored rows to prove no other branch could
 * answer for it. An id with a row for each branch (offer 1001) hides both
 * branches, so it pins the limit of one and nothing else.
 */
export interface OfferCashbackAllowedContractHarness {
  port(): OfferCashbackAllowedPort;
  reset(): Promise<void>;
  insertOffer(doc: Record<string, unknown>): Promise<void>;
  storedOffers(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): OfferCashbackAllowedPort;
}

const INVOLVE = 'involve' as const;

function typedMembers(values: readonly unknown[]): string[] {
  return values.map((value) => `${typeof value}:${String(value)}`).sort();
}

async function seed(h: OfferCashbackAllowedContractHarness): Promise<void> {
  const rows: Array<Record<string, unknown>> = [
    { offer_id: 1001, source: INVOLVE, cashback_allowed: false },
    { offer_id: 1001, cashback_allowed: false },
    { offer_id: 1002, source: INVOLVE, cashback_allowed: true },
    { offer_id: 1003, source: INVOLVE },
    { offer_id: 1004, source: INVOLVE, cashback_allowed: null },
    { offer_id: 1005, source: 'manual', cashback_allowed: false },
    { offer_id: 1005, source: 'optimise', cashback_allowed: false },
    { offer_id: 1006, source: 'accesstrade', cashback_allowed: false },
    { offer_id: 1007, source: 'impact', cashback_allowed: false },
    {
      offer_id: 2001,
      source: INVOLVE,
      provider_offer_id: 1001,
      cashback_allowed: true,
    },
    { offer_id: 2001, provider_offer_id: 2001, cashback_allowed: true },
    {
      offer_id: 2001,
      source: 'manual',
      provider_offer_id: 7777,
      cashback_allowed: false,
    },
    {
      offer_id: 2001,
      source: 'optimise',
      provider_offer_id: 8888,
      cashback_allowed: false,
    },
    {
      offer_id: 9999,
      source: INVOLVE,
      provider_offer_id: 5555,
      cashback_allowed: false,
    },
    {
      offer_id: 5555,
      source: INVOLVE,
      provider_offer_id: 9100,
      cashback_allowed: false,
    },
    {
      offer_id: 6001,
      source: INVOLVE,
      provider_offer_id: '6100',
      cashback_allowed: false,
    },
    { offer_id: 3337, cashback_allowed: false },
    { offer_id: 3340, provider_offer_id: 3341, cashback_allowed: false },
    { offer_id: 777, source: 'accesstrade', cashback_allowed: false },
    { offer_id: 4648, source: INVOLVE, cashback_allowed: true },
    {
      offer_id: 5556,
      source: INVOLVE,
      provider_offer_id: 4648,
      cashback_allowed: false,
    },
  ];
  for (const row of rows) await h.insertOffer(row);
}

type OfferIdField = 'offer_id' | 'provider_offer_id';

/**
 * The source of every stored row that says no and holds `id` in `field`
 * (`null` for a legacy row with no source). A probe matches through one
 * branch alone when its own field answers exactly that branch's source and
 * the other field answers nothing.
 */
async function flaggedSources(
  h: OfferCashbackAllowedContractHarness,
  field: OfferIdField,
  id: number,
): Promise<Array<string | null>> {
  const stored = await h.storedOffers();
  return stored
    .filter((row) => row.cashback_allowed === false && row[field] === id)
    .map((row) => (typeof row.source === 'string' ? row.source : null));
}

/**
 * The two entries of `source: { $in: ['involve', null] }`. Each offer id has
 * one stored row, flagged, so only its own entry can match it.
 */
const SOURCE_BRANCHES: Array<{
  label: string;
  offerId: number;
  source: string | null;
}> = [
  {
    label: 'a flagged row stored as Involve alone',
    offerId: 5555,
    source: INVOLVE,
  },
  {
    label: 'a flagged legacy row with no source',
    offerId: 3337,
    source: null,
  },
];

/**
 * The four ways a programme id reaches a flagged row in
 * `existsInvolveProgrammeForbidden`: each source entry, through each field of
 * the `$or`. Each programme id appears in exactly one flagged row.
 */
const FORBIDDEN_BRANCHES: Array<{
  label: string;
  programmeId: number;
  source: string | null;
  field: OfferIdField;
}> = [
  {
    label: 'an Involve row by its offer id',
    programmeId: 9999,
    source: INVOLVE,
    field: 'offer_id',
  },
  {
    label: 'an Involve row by the numeric id it wraps',
    programmeId: 9100,
    source: INVOLVE,
    field: 'provider_offer_id',
  },
  {
    label: 'a legacy row with no source by its offer id',
    programmeId: 3337,
    source: null,
    field: 'offer_id',
  },
  {
    label: 'a legacy row with no source by the numeric id it wraps',
    programmeId: 3341,
    source: null,
    field: 'provider_offer_id',
  },
];

export function describeOfferCashbackAllowedPortContract(
  name: string,
  harness: () => OfferCashbackAllowedContractHarness,
): void {
  describe(`OfferCashbackAllowedPort contract: ${name}`, () => {
    let h: OfferCashbackAllowedContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      await seed(h);
    });

    it('answers true for two flagged Involve rows, and false for every excluded row', async () => {
      const port = h.port();
      const matching = (await h.storedOffers()).filter(
        (row) =>
          row.offer_id === 1001 &&
          (row.source === INVOLVE || row.source == null) &&
          row.cashback_allowed === false,
      );
      expect(matching).toHaveLength(2);

      await expect(port.existsFlaggedInvolveProgramme(1001)).resolves.toBe(
        true,
      );
      await expect(port.existsFlaggedInvolveProgramme(1002)).resolves.toBe(
        false,
      );
      await expect(port.existsFlaggedInvolveProgramme(1003)).resolves.toBe(
        false,
      );
      await expect(port.existsFlaggedInvolveProgramme(1004)).resolves.toBe(
        false,
      );
      await expect(port.existsFlaggedInvolveProgramme(1005)).resolves.toBe(
        false,
      );
      await expect(port.existsFlaggedInvolveProgramme(1006)).resolves.toBe(
        false,
      );
      await expect(port.existsFlaggedInvolveProgramme(1007)).resolves.toBe(
        false,
      );
      await expect(port.existsFlaggedInvolveProgramme(4242)).resolves.toBe(
        false,
      );
    });

    it.each(SOURCE_BRANCHES)(
      'existsFlaggedInvolveProgramme answers true for $label',
      async ({ offerId, source }) => {
        expect(await flaggedSources(h, 'offer_id', offerId)).toEqual([source]);
        await expect(
          h.port().existsFlaggedInvolveProgramme(offerId),
        ).resolves.toBe(true);
      },
    );

    it('returns every wrapped id, including the card id, and drops other networks', async () => {
      const values = await h.port().distinctInvolveProviderOfferIds(2001);
      expect(typedMembers(values)).toEqual(typedMembers([1001, 2001]));
    });

    it('returns a provider id stored as text, and does not treat that text as a numeric programme', async () => {
      const stored = (await h.storedOffers()).find(
        (row) => row.offer_id === 6001,
      );
      expect(stored?.provider_offer_id).toBe('6100');

      const values = await h.port().distinctInvolveProviderOfferIds(6001);
      expect(typedMembers(values)).toEqual(typedMembers(['6100']));
      await expect(
        h.port().existsInvolveProgrammeForbidden(6100),
      ).resolves.toBe(false);
    });

    it('forbids a programme by its offer id or by a numeric wrapped id, and not by another network', async () => {
      const port = h.port();
      await expect(port.existsInvolveProgrammeForbidden(1001)).resolves.toBe(
        true,
      );
      await expect(port.existsInvolveProgrammeForbidden(9100)).resolves.toBe(
        true,
      );
      await expect(port.existsInvolveProgrammeForbidden(4648)).resolves.toBe(
        true,
      );
      await expect(port.existsInvolveProgrammeForbidden(1002)).resolves.toBe(
        false,
      );
      await expect(port.existsInvolveProgrammeForbidden(1005)).resolves.toBe(
        false,
      );
      await expect(port.existsInvolveProgrammeForbidden(4242)).resolves.toBe(
        false,
      );
    });

    it.each(FORBIDDEN_BRANCHES)(
      'existsInvolveProgrammeForbidden answers true for $label',
      async ({ programmeId, source, field }) => {
        const other: OfferIdField =
          field === 'offer_id' ? 'provider_offer_id' : 'offer_id';
        expect(await flaggedSources(h, field, programmeId)).toEqual([source]);
        expect(await flaggedSources(h, other, programmeId)).toEqual([]);
        await expect(
          h.port().existsInvolveProgrammeForbidden(programmeId),
        ).resolves.toBe(true);
      },
    );

    it("counts only the programme's own rows, on the network asked for", async () => {
      const port = h.port();
      const cases: Array<[OfferSource, number, boolean]> = [
        ['involve', 1001, true],
        ['involve', 3337, true],
        ['accesstrade', 777, true],
        ['involve', 777, false],
        ['optimise', 1001, false],
        ['involve', 4648, false],
        ['impact', 1007, true],
        ['manual', 1005, true],
        ['accesstrade', 1006, true],
      ];
      for (const [source, offerId, forbidden] of cases) {
        await expect(
          port.existsProgrammeForbiddenForSource(source, offerId),
        ).resolves.toBe(forbidden);
      }
    });

    it.each(SOURCE_BRANCHES)(
      'existsProgrammeForbiddenForSource counts $label for the Involve network',
      async ({ offerId, source }) => {
        expect(await flaggedSources(h, 'offer_id', offerId)).toEqual([source]);
        await expect(
          h.port().existsProgrammeForbiddenForSource(INVOLVE, offerId),
        ).resolves.toBe(true);
      },
    );

    it('throws when the store cannot be read, and does not answer false or an empty list', async () => {
      const broken = h.brokenPort();
      await expect(
        broken.existsFlaggedInvolveProgramme(1001),
      ).rejects.toThrow();
      await expect(
        broken.distinctInvolveProviderOfferIds(2001),
      ).rejects.toThrow();
      await expect(
        broken.existsInvolveProgrammeForbidden(1001),
      ).rejects.toThrow();
      await expect(
        broken.existsProgrammeForbiddenForSource('involve', 1001),
      ).rejects.toThrow();
    });
  });
}
