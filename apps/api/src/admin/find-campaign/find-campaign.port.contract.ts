import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { FindCampaignPort } from './find-campaign.port';

/**
 * The contract every `FindCampaignPort` adapter keeps (#6402 Part 41). The
 * in-memory models run it in CI (`find-campaign.port.contract.fake.spec.ts`);
 * a real replica set runs it with `npm run test:mongo`
 * (`find-campaign.port.contract.mongo.spec.ts`), which also pins the
 * collection names. Data is synthetic.
 *
 * Each filter clause has a decoy that differs from a wanted row in that
 * clause alone, and each branch of a `$in` has a row that matches through it
 * alone: the partner (`involve`, a legacy row with no source, one whose
 * source is null, another partner) and the link (missing, not text, empty);
 * the manual holder's source, brand (missing, null) and host; the brand's
 * id. Every read pins the exact keys of its rows, and every method rejects on
 * a store that is down.
 */
type Row = Record<string, unknown>;

export interface FindCampaignContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): FindCampaignPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes programmes exactly as given, outside the port. */
  storeProgrammes(...rows: Row[]): Promise<void>;
  /** Writes brands exactly as given, outside the port. */
  storeBrands(...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): FindCampaignPort;
}

const PROGRAMME = 3;
const BRAND = 4;

/** A fixed 24-hex id: `640241`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640241${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');

const PASTE = 'https://shop.example.invalid/campaign?id=1';

/** A synced Involve programme with a tracking link, in no brand. */
const synced = (n: number, over: Row = {}): Row => ({
  _id: idOf(PROGRAMME, n),
  source: 'involve',
  offer_id: 7000 + n,
  merchant_id: 7000 + n,
  offer_name: `Synthetic Find ${n}`,
  status: 'approved',
  tracking_link: `https://involve.example.invalid/${n}`,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
  ...over,
});

/** A manual programme of brand 1 on the pasted host. */
const manual = (n: number, over: Row = {}): Row =>
  synced(n, {
    source: 'manual',
    brand_id: idOf(BRAND, 1),
    tracking_link: `https://shop.example.invalid/manual/${n}`,
    ...over,
  });

const brand = (n: number, over: Row = {}): Row => ({
  _id: idOf(BRAND, n),
  brand_name: `Synthetic Brand ${n}`,
  disabled: false,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
  ...over,
});

/** A stored row without its `undefined` fields: "no such field" stores none. */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const sortedIds = (rows: Row[]) => rows.map((row) => row._id).sort();

export function describeFindCampaignPortContract(
  name: string,
  harness: () => FindCampaignContractHarness,
): void {
  describe(`FindCampaignPort contract: ${name}`, () => {
    let h: FindCampaignContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const storeProgrammes = (...rows: Row[]) =>
      h.storeProgrammes(...rows.map(clean));
    const storeBrands = (...rows: Row[]) => h.storeBrands(...rows.map(clean));

    describe('findPartnerRows', () => {
      it('reads an Involve row through the involve value alone', async () => {
        await storeProgrammes(synced(1));
        const rows = await h.port().findPartnerRows('involve');
        expect(sortedIds(rows)).toEqual([hexOf(PROGRAMME, 1)]);
      });

      it('reads an Involve legacy row that has no source, through the null branch alone', async () => {
        await storeProgrammes(synced(2, { source: undefined }));
        const rows = await h.port().findPartnerRows('involve');
        expect(sortedIds(rows)).toEqual([hexOf(PROGRAMME, 2)]);
      });

      it('reads an Involve row whose source is null, through the null branch alone', async () => {
        await storeProgrammes(synced(3, { source: null }));
        const rows = await h.port().findPartnerRows('involve');
        expect(sortedIds(rows)).toEqual([hexOf(PROGRAMME, 3)]);
      });

      it('does not read another partner row for Involve', async () => {
        await storeProgrammes(
          synced(4, { source: 'optimise' }),
          synced(5, { source: 'manual', brand_id: idOf(BRAND, 1) }),
        );
        await expect(h.port().findPartnerRows('involve')).resolves.toEqual([]);
      });

      it('reads another partner by its own source alone: no Involve row and no legacy row', async () => {
        await storeProgrammes(
          synced(6),
          synced(7, { source: undefined }),
          synced(8, { source: null }),
          synced(9, { source: 'accesstrade' }),
          synced(10, { source: 'optimise' }),
        );
        const rows = await h.port().findPartnerRows('optimise');
        expect(sortedIds(rows)).toEqual([hexOf(PROGRAMME, 10)]);
      });

      it('does not read a row whose link is missing, null, not text or empty', async () => {
        await storeProgrammes(
          synced(11, { tracking_link: undefined }),
          synced(12, { tracking_link: null }),
          synced(13, { tracking_link: 4242 }),
          synced(14, { tracking_link: '' }),
          synced(15, { tracking_link: ' ' }),
        );
        const rows = await h.port().findPartnerRows('involve');
        expect(sortedIds(rows)).toEqual([hexOf(PROGRAMME, 15)]);
      });

      it('reads every row of the partner with a link, of any campaign or brand', async () => {
        await storeProgrammes(
          synced(18, { brand_id: idOf(BRAND, 2) }),
          synced(17, { source: null }),
          synced(16),
        );
        const rows = await h.port().findPartnerRows('involve');
        expect(sortedIds(rows)).toEqual(
          [16, 17, 18].map((n) => hexOf(PROGRAMME, n)),
        );
      });

      it('answers the fields Find presents, the ids as text, and nothing else', async () => {
        await storeProgrammes(
          synced(19, {
            brand_id: idOf(BRAND, 3),
            partner_display_name: 'Synthetic Partner Name',
            commissions: [{ Commission: '5%' }],
            countries: 'Thailand',
            tracking_days: 30,
            confirm_days: 60,
            validation_terms: 45,
            payment_terms: 90,
            partner_description: 'Synthetic partner text',
            description: 'Synthetic description',
            commission_tracking: 'CPS',
            max_cap: 120,
            currency: 'THB',
            categories: 'Synthetic Category',
            offer_name_display: 'Synthetic Shown Name',
            countries_iso: ['TH'],
            is_global: false,
            // Never asked for.
            merchant_domains: ['synthetic.example.invalid'],
            app_deeplink: 'https://app.example.invalid/19',
          }),
        );
        const [row] = await h.port().findPartnerRows('involve');
        expectExactPortRow(row, [
          '_id',
          'offer_id',
          'offer_name',
          'partner_display_name',
          'commissions',
          'countries',
          'tracking_days',
          'confirm_days',
          'validation_terms',
          'payment_terms',
          'partner_description',
          'description',
          'source',
          'tracking_link',
          'commission_tracking',
          'max_cap',
          'currency',
          'categories',
          'brand_id',
          'offer_name_display',
          'countries_iso',
          'is_global',
        ]);
        expect(row).toMatchObject({
          _id: hexOf(PROGRAMME, 19),
          brand_id: hexOf(BRAND, 3),
          offer_id: 7019,
          tracking_link: 'https://involve.example.invalid/19',
        });
      });

      it('rejects on a store that is down, never answers no rows', async () => {
        await expect(
          h.brokenPort().findPartnerRows('involve'),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findManualHolders', () => {
      it('reads a manual programme in a brand whose link is on the pasted host', async () => {
        await storeProgrammes(manual(20));
        const rows = await h.port().findManualHolders(PASTE);
        expect(sortedIds(rows)).toEqual([hexOf(PROGRAMME, 20)]);
      });

      it('reads the host with www. and in capitals', async () => {
        await storeProgrammes(
          manual(21, { tracking_link: 'HTTPS://WWW.SHOP.EXAMPLE.INVALID/Y' }),
        );
        const rows = await h.port().findManualHolders(PASTE);
        expect(sortedIds(rows)).toEqual([hexOf(PROGRAMME, 21)]);
      });

      it('does not read a synced programme in a brand on the host', async () => {
        await storeProgrammes(manual(22, { source: 'involve' }));
        await expect(h.port().findManualHolders(PASTE)).resolves.toEqual([]);
      });

      it('does not read a manual programme in no brand: missing or null', async () => {
        await storeProgrammes(
          manual(23, { brand_id: undefined }),
          manual(24, { brand_id: null }),
        );
        await expect(h.port().findManualHolders(PASTE)).resolves.toEqual([]);
      });

      it('does not read a manual programme on another host, or on a longer host', async () => {
        await storeProgrammes(
          manual(25, { tracking_link: 'https://other.example.invalid/x' }),
          manual(26, {
            tracking_link: 'https://shop.example.invalid.other.invalid/x',
          }),
        );
        await expect(h.port().findManualHolders(PASTE)).resolves.toEqual([]);
      });

      it('reads the manual programmes on the host among the rest', async () => {
        await storeProgrammes(
          manual(27, { tracking_link: 'https://other.example.invalid/x' }),
          manual(28),
          manual(29, { source: 'optimise' }),
          manual(30, { brand_id: idOf(BRAND, 2) }),
        );
        const rows = await h.port().findManualHolders(PASTE);
        expect(sortedIds(rows)).toEqual([
          hexOf(PROGRAMME, 28),
          hexOf(PROGRAMME, 30),
        ]);
      });

      it('answers the holder fields and the link, the ids as text, and nothing else', async () => {
        await storeProgrammes(
          manual(31, {
            offer_name_display: 'Synthetic Shown Name',
            countries: 'Thailand',
            countries_iso: ['TH'],
            is_global: false,
            // Never asked for.
            commissions: [{ Commission: '5%' }],
            partner_display_name: 'Synthetic Partner Name',
          }),
        );
        const [row] = await h.port().findManualHolders(PASTE);
        expectExactPortRow(row, [
          '_id',
          'brand_id',
          'offer_name',
          'offer_name_display',
          'countries',
          'countries_iso',
          'is_global',
          'tracking_link',
        ]);
        expect(row).toStrictEqual({
          _id: hexOf(PROGRAMME, 31),
          brand_id: hexOf(BRAND, 1),
          offer_name: 'Synthetic Find 31',
          offer_name_display: 'Synthetic Shown Name',
          countries: 'Thailand',
          countries_iso: ['TH'],
          is_global: false,
          tracking_link: 'https://shop.example.invalid/manual/31',
        });
      });

      it('reads nothing for a paste with no host', async () => {
        await expect(
          h.brokenPort().findManualHolders('not a link'),
        ).resolves.toEqual([]);
      });

      it('rejects on a store that is down, never answers no holders', async () => {
        await expect(
          h.brokenPort().findManualHolders(PASTE),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findBrand', () => {
      it('reads the brand with the id: its name and switch fields, the id as text, and nothing else', async () => {
        await storeBrands(
          brand(2),
          brand(1, {
            disabled: true,
            switched_off: { at: SEEDED_AT, by: 'synthetic-admin' },
            // Never asked for.
            logo: 'https://media.example.invalid/1.png',
            is_global: true,
          }),
        );
        const row = await h.port().findBrand(hexOf(BRAND, 1));
        expectExactPortRow(row, [
          '_id',
          'brand_name',
          'disabled',
          'switched_off',
        ]);
        expect(row).toStrictEqual({
          _id: hexOf(BRAND, 1),
          brand_name: 'Synthetic Brand 1',
          disabled: true,
          switched_off: { at: SEEDED_AT, by: 'synthetic-admin' },
        });
      });

      it('answers null for an id no brand has', async () => {
        await storeBrands(brand(2));
        await expect(h.port().findBrand(hexOf(BRAND, 3))).resolves.toBeNull();
      });

      it('reads the id as the stored id: a brand whose id is stored as text is not found', async () => {
        await storeBrands(brand(4, { _id: hexOf(BRAND, 4) }));
        await expect(h.port().findBrand(hexOf(BRAND, 4))).resolves.toBeNull();
      });

      it('rejects for an id the store cannot read as an id', async () => {
        await storeBrands(brand(5));
        await expect(
          h.port().findBrand('synthetic-not-an-id'),
        ).rejects.toBeInstanceOf(Error);
      });

      it('rejects on a store that is down, never answers null', async () => {
        await expect(
          h.brokenPort().findBrand(hexOf(BRAND, 1)),
        ).rejects.toBeInstanceOf(Error);
      });
    });
  });
}
