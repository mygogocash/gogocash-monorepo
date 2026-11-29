import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ComparePort } from './compare.port';

/**
 * The contract every `ComparePort` adapter keeps (#6397 Part 1). The MongoDB
 * adapter runs it now; a later store runs the same suite.
 *
 * The fee read adds no projection, so an extra stored field comes back.
 * One fee row is the whole answer. Only a live offer is a rank, and a brand
 * token matches only in the asked market. Shortest display name wins inside
 * the 20-row read, and the offer name stands in for a missing one. A dot in
 * the token stays a dot. An offer row's keys are the rank fields only. A
 * store failure is a thrown error, never null or an empty rank.
 */
export interface CompareContractHarness {
  port(): ComparePort;
  reset(): Promise<void>;
  insertFee(doc: Record<string, unknown>): Promise<void>;
  insertOffer(doc: Record<string, unknown>): Promise<void>;
  freshId(): string;
  brokenFeePort(): ComparePort;
  brokenOfferPort(): ComparePort;
}

function liveTh(doc: Record<string, unknown>): Record<string, unknown> {
  return {
    countries_iso: ['TH'],
    is_global: false,
    source: 'involve',
    ...doc,
  };
}

/** What the live rule refuses, one condition each (#2874 included). */
const REFUSED = [
  { disabled: true },
  { status: 'pending_review' },
  { status: 'rejected' },
  { partner_availability: 'unavailable' },
  { cashback_allowed: false },
];

/** Every field an offer row carries besides `_id`, with its stored value. */
const ROW_FIELDS = {
  offer_id: 31,
  merchant_id: 41,
  source: 'involve',
  offer_name: 'Shopee Thailand',
  offer_name_display: 'Shopee',
  lookup_value: 'shopee',
  commission_store: 5,
  product_type: [{ name: 'All', amount: '5' }],
  max_cap: 100,
  upsize_max_cap: 200,
  upsize_start_date: '2026-11-01',
  upsize_end_date: '2026-11-30',
  upsize_start_time: '00:00',
  upsize_end_time: '23:59',
  competitor_rates: [
    {
      platform: 'shopback',
      net_rate_percent: 4,
      as_of: '2026-11-01',
      caveat: 'none',
    },
  ],
};

/** The stored partner link and terms, which no row carries (#3129, #3130). */
const PARTNER_ONLY = {
  tracking_link: 'https://track.example/secret',
  preview_url: 'https://track.example/preview',
  commissions: [{ rate: '9%' }],
  special_commissions: [{ name: 'VIP', rate: '9%' }],
  validation_terms: 30,
  payment_terms: 45,
  description: 'private partner description',
};

export function describeComparePortContract(
  name: string,
  harness: () => CompareContractHarness,
): void {
  describe(`ComparePort contract: ${name}`, () => {
    let h: CompareContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reads the one fee row, including a field rank does not use', async () => {
      await h.insertFee({ system: 30, max_cap: 500, note: 'kept' });
      const fee = await h.port().readFee();
      expectPlainRow(fee);
      expect(fee?.system).toBe(30);
      expect(fee?.max_cap).toBe(500);
      expect(fee?.note).toBe('kept');
    });

    it('answers null when no fee row is stored', async () => {
      await expect(h.port().readFee()).resolves.toBeNull();
    });

    it('reads a live offer by catalog id and drops an extra field', async () => {
      const id = h.freshId();
      await h.insertOffer(
        liveTh({
          _id: id,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          lookup_value: 'shopee',
          commission_store: 7,
          leak: 'hidden',
        }),
      );
      const row = await h.port().findOfferById(id);
      expectPlainRow(row);
      expect(row?.offer_name_display).toBe('Shopee');
      expect(String(row?._id)).toBe(id);
      expect(row).not.toHaveProperty('leak');
    });

    it('answers null for a disabled offer and for a missing id', async () => {
      const disabled = h.freshId();
      await h.insertOffer(
        liveTh({
          _id: disabled,
          disabled: true,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
        }),
      );
      await expect(h.port().findOfferById(disabled)).resolves.toBeNull();
      await expect(h.port().findOfferById(h.freshId())).resolves.toBeNull();
    });

    it('picks the shortest display name for a brand token', async () => {
      await h.insertOffer(
        liveTh({
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          lookup_value: 'shopee',
          offer_id: 1,
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_name: 'Shopee Malaysia Campaign',
          offer_name_display: 'Shopee Malaysia Campaign',
          lookup_value: 'shopee-my',
          offer_id: 2,
        }),
      );
      const row = await h.port().findBrandTokenOffer('shopee', 'TH');
      expectPlainRow(row);
      expect(row?.offer_id).toBe(1);
      expect(row?.offer_name_display).toBe('Shopee');
    });

    it('ranks an offer with no display name by its offer name', async () => {
      // Stored first, with only its long offer name to rank by.
      await h.insertOffer(
        liveTh({
          offer_name: 'Shopee Official Thailand Store',
          lookup_value: 'shopee-official',
          offer_id: 31,
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_name: 'Shopee Mall Thailand Official Store',
          offer_name_display: 'Shopee Mall',
          offer_id: 32,
        }),
      );
      const row = await h.port().findBrandTokenOffer('shopee', 'TH');
      expect(row?.offer_id).toBe(32);
    });

    it('matches the token through the offer name, the display name or the lookup slug alone', async () => {
      await h.insertOffer(
        liveTh({
          offer_name: 'Kiwi Store',
          offer_name_display: 'Fruit Shop One',
          lookup_value: 'fruit-shop-one',
          offer_id: 41,
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_name: 'Fruit Shop Two',
          offer_name_display: 'Mango',
          lookup_value: 'fruit-shop-two',
          offer_id: 42,
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_name: 'Fruit Shop Three',
          offer_name_display: 'Fruit Shop Three',
          lookup_value: 'papaya',
          offer_id: 43,
        }),
      );
      const port = h.port();
      expect((await port.findBrandTokenOffer('kiwi', 'TH'))?.offer_id).toBe(41);
      expect((await port.findBrandTokenOffer('mango', 'TH'))?.offer_id).toBe(
        42,
      );
      expect((await port.findBrandTokenOffer('papaya', 'TH'))?.offer_id).toBe(
        43,
      );
    });

    it('does not treat a dot in the token as any character', async () => {
      // Stored first: twenty names a wildcard dot would match. Read that
      // way, they fill the 20-row read, the name check after it drops them
      // all, and the real offer is never seen.
      for (let n = 1; n <= 20; n += 1) {
        await h.insertOffer(
          liveTh({
            offer_name: `sxpee ${n}`,
            offer_name_display: `sxpee ${n}`,
            offer_id: 100 + n,
          }),
        );
      }
      await h.insertOffer(
        liveTh({
          offer_name: 's.pee',
          offer_name_display: 's.pee',
          offer_id: 7,
        }),
      );
      const row = await h.port().findBrandTokenOffer('s.pee', 'TH');
      expect(row?.offer_id).toBe(7);
    });

    it('skips an offer the live rule refuses, by id and by brand token', async () => {
      // Each refused row has the shorter name, so read, it would win.
      const refused: string[] = [];
      for (const [index, refusal] of REFUSED.entries()) {
        const id = h.freshId();
        refused.push(id);
        await h.insertOffer(
          liveTh({
            _id: id,
            offer_name: 'Shopee',
            offer_name_display: 'Shopee',
            offer_id: 90 + index,
            ...refusal,
          }),
        );
      }
      await h.insertOffer(
        liveTh({
          offer_name: 'Shopee Thailand',
          offer_name_display: 'Shopee Thailand',
          offer_id: 8,
        }),
      );
      for (const id of refused) {
        await expect(h.port().findOfferById(id)).resolves.toBeNull();
      }
      const row = await h.port().findBrandTokenOffer('shopee', 'TH');
      expect(row?.offer_id).toBe(8);
    });

    it('matches a brand-token offer sold in every market, and none sold only elsewhere or nowhere', async () => {
      const market = (
        offerId: number,
        name: string,
        fields: Record<string, unknown>,
      ) =>
        h.insertOffer({
          offer_id: offerId,
          offer_name: name,
          offer_name_display: name,
          source: 'involve',
          ...fields,
        });
      await market(11, 'alpha', { is_global: true, countries_iso: ['VN'] });
      await market(12, 'bravo', {
        is_global: false,
        countries_iso: ['INTERNATIONAL'],
      });
      await market(13, 'charlie', {
        is_global: false,
        countries_iso: ['GLOBAL'],
      });
      await market(14, 'delta', { is_global: false, countries_iso: ['VN'] });
      await market(15, 'echo', {});
      const port = h.port();
      for (const [name, offerId] of [
        ['alpha', 11],
        ['bravo', 12],
        ['charlie', 13],
      ] as const) {
        expect((await port.findBrandTokenOffer(name, 'TH'))?.offer_id).toBe(
          offerId,
        );
      }
      for (const name of ['delta', 'echo']) {
        await expect(port.findBrandTokenOffer(name, 'TH')).resolves.toBeNull();
      }
    });

    it('returns the rank fields as stored, and never the partner link or terms', async () => {
      // Live by stored values here, not by missing fields.
      const id = h.freshId();
      await h.insertOffer(
        liveTh({
          _id: id,
          ...ROW_FIELDS,
          ...PARTNER_ONLY,
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        }),
      );
      const port = h.port();
      for (const row of [
        await port.findOfferById(id),
        await port.findBrandTokenOffer('shopee', 'TH'),
      ]) {
        expectPlainRow(row);
        expect(String(row?._id)).toBe(id);
        expect(row).toMatchObject(ROW_FIELDS);
        expect(Object.keys(row ?? {}).sort()).toEqual(
          ['_id', ...Object.keys(ROW_FIELDS)].sort(),
        );
        for (const field of Object.keys(PARTNER_ONLY)) {
          expect(row).not.toHaveProperty(field);
        }
      }
    });

    it('keeps the shorter name that sits inside the 20-row brand read', async () => {
      // Nineteen longer matches, then the shortest of that window, then a
      // still shorter name. The read keeps 20 rows in storage order, so the
      // last row never competes.
      for (let n = 1; n <= 19; n += 1) {
        const name = `Brandcap Campaign ${String(n).padStart(2, '0')}`;
        await h.insertOffer(
          liveTh({
            offer_name: name,
            offer_name_display: name,
            offer_id: 400 + n,
          }),
        );
      }
      await h.insertOffer(
        liveTh({
          offer_name: 'Brandcap Extra',
          offer_name_display: 'Brandcap Extra',
          offer_id: 420,
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_name: 'Brandcap',
          offer_name_display: 'Brandcap',
          offer_id: 421,
        }),
      );
      const row = await h.port().findBrandTokenOffer('brandcap', 'TH');
      expect(row?.offer_id).toBe(420);
    });

    it('throws when the fee store cannot be read', async () => {
      await expect(h.brokenFeePort().readFee()).rejects.toThrow();
    });

    it('throws when the offer store cannot be read', async () => {
      await expect(
        h.brokenOfferPort().findOfferById(h.freshId()),
      ).rejects.toThrow();
      await expect(
        h.brokenOfferPort().findBrandTokenOffer('shopee', 'TH'),
      ).rejects.toThrow();
    });
  });
}
