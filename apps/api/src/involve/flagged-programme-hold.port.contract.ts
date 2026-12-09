import type { OfferTerms } from 'src/withdraw/brand-terms-versions';

import type { FlaggedProgrammeHoldPort } from './flagged-programme-hold.port';

export type BrandTermsVersionSeed = {
  id: string;
  scope: string;
  offer_source?: string;
  offer_id?: number | string | null;
  effective_from: Date | string | number | null;
  before: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
};

export type FlaggedProgrammeHoldContractHarness = {
  port(): FlaggedProgrammeHoldPort;
  brokenPort(): FlaggedProgrammeHoldPort;
  reset(): Promise<void>;
  seedVersions(rows: readonly BrandTermsVersionSeed[]): Promise<void>;
};

const T0 = new Date('2026-11-05T00:00:00.000Z');
const atMinutes = (m: number) => new Date(T0.getTime() + m * 60_000);
const idOf = (n: number) => n.toString(16).padStart(24, '0');

export function describeFlaggedProgrammeHoldContract(
  name: string,
  makeHarness: () => FlaggedProgrammeHoldContractHarness,
): void {
  describe(`FlaggedProgrammeHoldPort contract (${name})`, () => {
    let harness: FlaggedProgrammeHoldContractHarness;
    let port: FlaggedProgrammeHoldPort;

    beforeEach(async () => {
      harness = makeHarness();
      await harness.reset();
      port = harness.port();
    });

    it('returns the earliest version strictly after purchasedAt for the matching source and offerId', async () => {
      await harness.seedVersions([
        {
          id: idOf(1),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: 2001,
          effective_from: atMinutes(0),
          before: { max_cap: 100, member_rate: 1.5, cap_currency: 'THB' },
        },
        {
          id: idOf(2),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: 2001,
          effective_from: atMinutes(20),
          before: { max_cap: 200, member_rate: 2.5, cap_currency: 'USD' },
        },
        {
          id: idOf(3),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: 2001,
          effective_from: atMinutes(10),
          before: { max_cap: 300, member_rate: 3.5, cap_currency: 'THB' },
        },
        {
          id: idOf(4),
          scope: 'offer',
          offer_source: 'accesstrade',
          offer_id: 2001,
          effective_from: atMinutes(5),
          before: { max_cap: 999, member_rate: 9.9, cap_currency: 'THB' },
        },
        {
          id: idOf(5),
          scope: 'fee_structure',
          offer_source: 'involve',
          offer_id: 2001,
          effective_from: atMinutes(5),
          before: { max_cap: 888, member_rate: 8.8, cap_currency: 'THB' },
        },
      ]);

      // Exactly at atMinutes(0) is NOT strictly after, so atMinutes(10) wins over atMinutes(20).
      const result: OfferTerms | null = await port.loadOfferTermsReplacedAfter({
        purchasedAt: atMinutes(0),
        offer: { source: 'involve', offerId: 2001 },
      });
      expect(result).toEqual({
        max_cap: 300,
        member_rate: 3.5,
        cap_currency: 'THB',
      });
    });

    it('breaks equal effective_from ties deterministically by _id', async () => {
      const sameTime = atMinutes(10);
      await harness.seedVersions([
        {
          id: idOf(20),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: 77,
          effective_from: sameTime,
          before: { max_cap: 20, member_rate: 2, cap_currency: 'USD' },
        },
        {
          id: idOf(10),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: 77,
          effective_from: sameTime,
          before: { max_cap: 10, member_rate: 1, cap_currency: 'THB' },
        },
      ]);

      await expect(
        port.loadOfferTermsReplacedAfter({
          purchasedAt: atMinutes(0),
          offer: { source: 'involve', offerId: 77 },
        }),
      ).resolves.toEqual({
        max_cap: 10,
        member_rate: 1,
        cap_currency: 'THB',
      });
    });

    it('ignores non-date effective_from rows and non-numeric offer_id rows and returns null when none match', async () => {
      await harness.seedVersions([
        {
          id: idOf(1),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: 500,
          effective_from: '2026-11-05T01:00:00.000Z',
          before: { max_cap: 111, member_rate: 1 },
        },
        {
          id: idOf(2),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: '500',
          effective_from: atMinutes(15),
          before: { max_cap: 222, member_rate: 2 },
        },
        {
          id: idOf(3),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: null,
          effective_from: atMinutes(15),
          before: { max_cap: 333, member_rate: 3 },
        },
      ]);

      await expect(
        port.loadOfferTermsReplacedAfter({
          purchasedAt: atMinutes(0),
          offer: { source: 'involve', offerId: 500 },
        }),
      ).resolves.toBeNull();
    });

    it('returns null-normalized fields when stored before values are unreadable', async () => {
      await harness.seedVersions([
        {
          id: idOf(1),
          scope: 'offer',
          offer_source: 'involve',
          offer_id: 901,
          effective_from: atMinutes(15),
          before: { max_cap: '10', member_rate: null, cap_currency: 'EUR' },
        },
      ]);

      await expect(
        port.loadOfferTermsReplacedAfter({
          purchasedAt: atMinutes(0),
          offer: { source: 'involve', offerId: 901 },
        }),
      ).resolves.toEqual({
        max_cap: null,
        member_rate: null,
        cap_currency: null,
      });
    });

    it('rejects on a broken store', async () => {
      await expect(
        harness.brokenPort().loadOfferTermsReplacedAfter({
          purchasedAt: atMinutes(0),
          offer: { source: 'involve', offerId: 1 },
        }),
      ).rejects.toThrow();
    });
  });
}
