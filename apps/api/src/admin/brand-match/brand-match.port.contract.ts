import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import { brandNameKey } from './brand-match.rule';
import type { BrandMatchPort } from './brand-match.port';

/**
 * The contract every `BrandMatchPort` adapter keeps (#6402 Part 41). The
 * in-memory models run it in CI (`brand-match.port.contract.fake.spec.ts`); a
 * real replica set runs it with `npm run test:mongo`
 * (`brand-match.port.contract.mongo.spec.ts`), which also pins the
 * collection names. Data is synthetic.
 *
 * Each filter clause has a decoy that differs from a wanted row in that
 * clause alone, and each branch of a `$in` or `$or` has a row that matches
 * through it alone: the campaign's partner (`involve`, a legacy row with no
 * source, one whose source is null, another partner) and campaign id; the
 * brand's name (same, close, neither, a programme-text tail in capitals), its
 * live and switched-off branches and each clause of the latter; the
 * programmes' brands. Each sort key and each cap has rows that the store's
 * natural order would get wrong (the campaign read's cap of two cannot be
 * exceeded under the unique `{ source, offer_id }` index, so the adapter's
 * call-shape spec pins it). Every read pins the exact keys of its rows, and
 * every method rejects on a store that is down.
 */
type Row = Record<string, unknown>;

export interface BrandMatchContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): BrandMatchPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes programmes exactly as given, outside the port. */
  storeProgrammes(...rows: Row[]): Promise<void>;
  /** Writes brands exactly as given, outside the port. */
  storeBrands(...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): BrandMatchPort;
}

const PROGRAMME = 1;
const BRAND = 2;

/** A fixed 24-hex id: `640241`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640241${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');

/** A synced Involve programme of campaign `offerId`, in no brand. */
const campaign = (n: number, offerId: number, over: Row = {}): Row => ({
  _id: idOf(PROGRAMME, n),
  source: 'involve',
  offer_id: offerId,
  merchant_id: offerId,
  offer_name: `Synthetic Campaign ${n}`,
  status: 'approved',
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
  ...over,
});

/** A live brand named `name`. */
const brand = (n: number, name: string, over: Row = {}): Row => ({
  _id: idOf(BRAND, n),
  brand_name: name,
  disabled: false,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
  ...over,
});

/** A programme of brand `brandN`. */
const programme = (n: number, brandN: number, over: Row = {}): Row => ({
  _id: idOf(PROGRAMME, n),
  brand_id: idOf(BRAND, brandN),
  source: 'involve',
  offer_id: 9000 + n,
  merchant_id: 9000 + n,
  offer_name: `Synthetic Programme ${n}`,
  countries_iso: ['TH'],
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
  ...over,
});

/** A stored row without its `undefined` fields: "no such field" stores none. */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const SWITCHED_OFF = {
  at: new Date('2026-11-02T05:00:00.000Z'),
  by: 'synthetic-admin',
  reason: 'Synthetic pause',
};

const ALPHA = brandNameKey('Synthetic Alpha');

const ids = (rows: Row[]) => rows.map((row) => row._id);
const names = (lists: Row[][]) =>
  lists.map((list) => list.map((row) => row.brand_name));

export function describeBrandMatchPortContract(
  name: string,
  harness: () => BrandMatchContractHarness,
): void {
  describe(`BrandMatchPort contract: ${name}`, () => {
    let h: BrandMatchContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const storeProgrammes = (...rows: Row[]) =>
      h.storeProgrammes(...rows.map(clean));
    const storeBrands = (...rows: Row[]) => h.storeBrands(...rows.map(clean));

    describe('findCampaignRows', () => {
      it('finds the Involve campaign by its synced row, not another campaign of Involve', async () => {
        await storeProgrammes(campaign(2, 7209), campaign(1, 7208));
        const rows = await h.port().findCampaignRows('involve', 7208);
        expect(ids(rows)).toEqual([hexOf(PROGRAMME, 1)]);
      });

      it('finds an Involve legacy row that has no source, through the null branch alone', async () => {
        await storeProgrammes(campaign(3, 7301, { source: undefined }));
        const rows = await h.port().findCampaignRows('involve', 7301);
        expect(ids(rows)).toEqual([hexOf(PROGRAMME, 3)]);
      });

      it('finds an Involve row whose source is null, through the null branch alone', async () => {
        await storeProgrammes(campaign(4, 7302, { source: null }));
        const rows = await h.port().findCampaignRows('involve', 7302);
        expect(ids(rows)).toEqual([hexOf(PROGRAMME, 4)]);
      });

      it('does not find another partner row of the campaign for Involve', async () => {
        await storeProgrammes(campaign(5, 7303, { source: 'optimise' }));
        await expect(
          h.port().findCampaignRows('involve', 7303),
        ).resolves.toEqual([]);
      });

      it('reads another partner by its own source alone: no Involve row and no legacy row', async () => {
        await storeProgrammes(
          campaign(6, 7400),
          campaign(7, 7400, { source: undefined }),
          campaign(9, 7400, { source: 'accesstrade' }),
          campaign(10, 7401, { source: 'optimise' }),
          campaign(11, 7400, { source: 'optimise' }),
        );
        const rows = await h.port().findCampaignRows('optimise', 7400);
        expect(ids(rows)).toEqual([hexOf(PROGRAMME, 11)]);
      });

      it('does not read a row whose source is null for another partner', async () => {
        // A missing and a null source share one key of the unique
        // `{ source, offer_id }` index, so this decoy has its own campaign.
        await storeProgrammes(
          campaign(8, 7402, { source: null }),
          campaign(14, 7402, { source: 'optimise' }),
        );
        const rows = await h.port().findCampaignRows('optimise', 7402);
        expect(ids(rows)).toEqual([hexOf(PROGRAMME, 14)]);
      });

      it('does not find a row whose campaign id is stored as text', async () => {
        await storeProgrammes(campaign(12, 7501, { offer_id: '7501' }));
        await expect(
          h.port().findCampaignRows('involve', 7501),
        ).resolves.toEqual([]);
      });

      it('reads both rows of an Involve campaign: the synced one and the legacy one', async () => {
        // The unique `{ source, offer_id }` index allows no third row, so the
        // read's cap of two is pinned by the adapter's call-shape spec.
        await storeProgrammes(
          campaign(13, 7600),
          campaign(15, 7600, { source: undefined }),
        );
        const rows = await h.port().findCampaignRows('involve', 7600);
        expect(ids(rows).sort()).toEqual([
          hexOf(PROGRAMME, 13),
          hexOf(PROGRAMME, 15),
        ]);
      });

      it('answers the campaign fields, the ids as text, and nothing else', async () => {
        await storeProgrammes(
          campaign(16, 7700, {
            brand_id: idOf(BRAND, 16),
            partner_display_name: 'Synthetic Partner Name',
            countries: 'Thailand,Singapore',
            countries_iso: ['TH', 'SG'],
            is_global: false,
            merchant_domains: ['synthetic.example.invalid'],
            preview_url: 'https://synthetic.example.invalid',
            // Never asked for.
            commissions: [{ Commission: '5%' }],
            tracking_link: 'https://involve.example.invalid/16',
          }),
        );
        const [row] = await h.port().findCampaignRows('involve', 7700);
        expectExactPortRow(row, [
          '_id',
          'source',
          'offer_id',
          'brand_id',
          'offer_name',
          'partner_display_name',
          'countries',
          'countries_iso',
          'is_global',
          'merchant_domains',
          'preview_url',
        ]);
        expect(row).toStrictEqual({
          _id: hexOf(PROGRAMME, 16),
          source: 'involve',
          offer_id: 7700,
          brand_id: hexOf(BRAND, 16),
          offer_name: 'Synthetic Campaign 16',
          partner_display_name: 'Synthetic Partner Name',
          countries: 'Thailand,Singapore',
          countries_iso: ['TH', 'SG'],
          is_global: false,
          merchant_domains: ['synthetic.example.invalid'],
          preview_url: 'https://synthetic.example.invalid',
        });
      });

      it('leaves out a field the stored row lacks and fills in no default', async () => {
        await storeProgrammes({
          _id: idOf(PROGRAMME, 17),
          source: 'involve',
          offer_id: 7800,
        });
        const [row] = await h.port().findCampaignRows('involve', 7800);
        expect(row).toStrictEqual({
          _id: hexOf(PROGRAMME, 17),
          source: 'involve',
          offer_id: 7800,
        });
      });

      it('rejects on a store that is down, never answers no rows', async () => {
        await expect(
          h.brokenPort().findCampaignRows('involve', 7208),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findBrandsByName', () => {
      it('reads the same name and the close names, each sorted by name', async () => {
        // The ids, and the order the rows are stored in, run against the
        // names, so neither an id sort nor the natural order gives the answer.
        await storeBrands(
          brand(1, 'Unrelated Gamma'),
          brand(2, 'Synthetic Beta'),
          brand(3, 'Synthetic Alphabet'),
          brand(4, 'Synthetic Alpha TH'),
          brand(5, 'Synthetic Alpha'),
          brand(6, 'SYNTHETIC ALPHA'),
          brand(7, '@Synthetic Alpha'),
        );
        const lists = await h.port().findBrandsByName(ALPHA);
        expect(names(lists)).toEqual([
          [
            '@Synthetic Alpha',
            'SYNTHETIC ALPHA',
            'Synthetic Alpha',
            'Synthetic Alpha TH',
          ],
          [
            '@Synthetic Alpha',
            'SYNTHETIC ALPHA',
            'Synthetic Alpha',
            'Synthetic Alpha TH',
            'Synthetic Alphabet',
            'Synthetic Beta',
          ],
        ]);
      });

      it('reads a programme-text tail in capitals as the same name', async () => {
        await storeBrands(brand(8, 'Synthetic Alpha TH'));
        const [same] = await h.port().findBrandsByName(ALPHA);
        expect(ids(same)).toEqual([hexOf(BRAND, 8)]);
      });

      it('breaks a tie on the name by id', async () => {
        await storeBrands(
          brand(21, 'Synthetic Alpha'),
          brand(20, 'Synthetic Alpha'),
        );
        const [same, close] = await h.port().findBrandsByName(ALPHA);
        expect(ids(same)).toEqual([hexOf(BRAND, 20), hexOf(BRAND, 21)]);
        expect(ids(close)).toEqual([hexOf(BRAND, 20), hexOf(BRAND, 21)]);
      });

      it('reads a live brand through its own branch alone', async () => {
        await storeBrands(brand(22, 'Synthetic Alpha'));
        const [same] = await h.port().findBrandsByName(ALPHA);
        expect(ids(same)).toEqual([hexOf(BRAND, 22)]);
      });

      it('reads a switched-off brand through its own branch alone', async () => {
        await storeBrands(
          brand(23, 'Synthetic Alpha', {
            disabled: true,
            switched_off: SWITCHED_OFF,
          }),
        );
        const [same] = await h.port().findBrandsByName(ALPHA);
        expect(ids(same)).toEqual([hexOf(BRAND, 23)]);
      });

      it('does not read a deleted brand: switched off with no record, a null record or a text one', async () => {
        await storeBrands(
          brand(24, 'Synthetic Alpha', { disabled: true }),
          brand(25, 'Synthetic Alpha', { disabled: true, switched_off: null }),
          brand(26, 'Synthetic Alpha', {
            disabled: true,
            switched_off: 'synthetic text',
          }),
        );
        await expect(h.port().findBrandsByName(ALPHA)).resolves.toEqual([
          [],
          [],
        ]);
      });

      it('does not read a brand with no switch flag, with or without a switch-off record', async () => {
        await storeBrands(
          brand(27, 'Synthetic Alpha', { disabled: undefined }),
          brand(28, 'Synthetic Alpha', {
            disabled: undefined,
            switched_off: SWITCHED_OFF,
          }),
        );
        await expect(h.port().findBrandsByName(ALPHA)).resolves.toEqual([
          [],
          [],
        ]);
      });

      it('answers at most 50 same-name and 100 close-name brands, the first by name then id', async () => {
        const same = Array.from({ length: 51 }, (_, i) =>
          brand(300 - i, 'Synthetic Alpha'),
        );
        const close = Array.from({ length: 50 }, (_, i) =>
          brand(500 - i, 'Synthetic Beta'),
        );
        await storeBrands(...close, ...same);
        const lists = await h.port().findBrandsByName(ALPHA);
        const wantedSame = Array.from({ length: 50 }, (_, i) =>
          hexOf(BRAND, 250 + i),
        );
        expect(ids(lists[0])).toEqual(wantedSame);
        expect(ids(lists[1])).toEqual([
          ...wantedSame,
          hexOf(BRAND, 300),
          ...Array.from({ length: 49 }, (_, i) => hexOf(BRAND, 451 + i)),
        ]);
      });

      it('answers the brand fields, the id as text, and nothing else', async () => {
        await storeBrands(
          brand(30, 'Synthetic Alpha', {
            logo: 'https://media.example.invalid/alpha.png',
            is_global: true,
            default_country: 'TH',
            disabled: true,
            switched_off: SWITCHED_OFF,
            // Never asked for.
            countries: ['TH'],
            slug: 'synthetic-alpha',
          }),
        );
        const [[row]] = await h.port().findBrandsByName(ALPHA);
        expectExactPortRow(row, [
          '_id',
          'brand_name',
          'logo',
          'is_global',
          'default_country',
          'disabled',
          'switched_off',
        ]);
        expect(row).toStrictEqual({
          _id: hexOf(BRAND, 30),
          brand_name: 'Synthetic Alpha',
          logo: 'https://media.example.invalid/alpha.png',
          is_global: true,
          default_country: 'TH',
          disabled: true,
          switched_off: SWITCHED_OFF,
        });
      });

      it('answers no list for a key with no name, and reads nothing', async () => {
        await expect(h.brokenPort().findBrandsByName('')).resolves.toEqual([]);
      });

      it('rejects on a store that is down, never answers no brands', async () => {
        await expect(
          h.brokenPort().findBrandsByName(ALPHA),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findProgrammesOfBrands', () => {
      it('finds the programmes of each brand asked for, and of no other brand', async () => {
        await storeProgrammes(
          programme(31, 3),
          programme(32, 1),
          programme(33, 2),
          programme(34, 1),
          programme(35, 1, { brand_id: undefined }),
          programme(36, 1, { brand_id: null }),
        );
        const rows = await h
          .port()
          .findProgrammesOfBrands([
            hexOf(BRAND, 1),
            hexOf(BRAND, 2),
            hexOf(BRAND, 4),
          ]);
        expect(ids(rows).sort()).toEqual(
          [32, 33, 34].map((n) => hexOf(PROGRAMME, n)),
        );
      });

      it('reads a brand id as the stored id: a programme whose brand id is stored as text is not found', async () => {
        await storeProgrammes(
          programme(37, 5, { brand_id: hexOf(BRAND, 5) }),
          programme(38, 5),
        );
        const rows = await h.port().findProgrammesOfBrands([hexOf(BRAND, 5)]);
        expect(ids(rows)).toEqual([hexOf(PROGRAMME, 38)]);
      });

      it('answers the programme fields, the ids as text, and nothing else', async () => {
        await storeProgrammes(
          programme(39, 6, {
            source: 'accesstrade',
            countries: 'Thailand',
            countries_iso: ['TH'],
            is_global: false,
            merchant_domains: ['synthetic.example.invalid'],
            preview_url: 'https://synthetic.example.invalid/39',
            // Never asked for.
            tracking_link: 'https://accesstrade.example.invalid/39',
            commissions: [{ Commission: '4%' }],
          }),
        );
        const [row] = await h.port().findProgrammesOfBrands([hexOf(BRAND, 6)]);
        expectExactPortRow(row, [
          '_id',
          'brand_id',
          'source',
          'countries',
          'countries_iso',
          'is_global',
          'merchant_domains',
          'preview_url',
        ]);
        expect(row).toStrictEqual({
          _id: hexOf(PROGRAMME, 39),
          brand_id: hexOf(BRAND, 6),
          source: 'accesstrade',
          countries: 'Thailand',
          countries_iso: ['TH'],
          is_global: false,
          merchant_domains: ['synthetic.example.invalid'],
          preview_url: 'https://synthetic.example.invalid/39',
        });
      });

      it('answers no programmes for no brands', async () => {
        await storeProgrammes(programme(40, 7));
        await expect(h.port().findProgrammesOfBrands([])).resolves.toEqual([]);
      });

      it('rejects on a store that is down, never answers no programmes', async () => {
        await expect(
          h.brokenPort().findProgrammesOfBrands([hexOf(BRAND, 1)]),
        ).rejects.toBeInstanceOf(Error);
      });
    });
  });
}
