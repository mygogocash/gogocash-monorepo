import { ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES } from '@gogocash/contracts';

import {
  brandNameKey,
  brandNameReadPatterns,
  matchReason,
  nameRelation,
  programWebsites,
  rankCountryCandidates,
  siteName,
  typedWebsiteHosts,
  websiteHost,
  type CountryCandidateInput,
} from './brand-match.rule';

const key = (raw: string) => brandNameKey(raw);

describe('brand match rule (#5486 slice B)', () => {
  describe('brandNameKey', () => {
    it("removes the partner's programme text as the customer list does (#2839)", () => {
      expect(key('Shopee TH - CPS')).toBe('shopee');
      expect(key('Shopee TH (KOL) - CPS')).toBe('shopee');
      expect(key('Adidas MY')).toBe('adidas');
      expect(key('Lightinthebox Global')).toBe('lightinthebox');
    });

    it('lower-cases, folds accents and reads every other character as a word break', () => {
      expect(key('Shopee Mall')).toBe('shopee mall');
      expect(key('  Café   Amazon ')).toBe('cafe amazon');
      expect(key('H&M')).toBe('h m');
      expect(key('Bangkok-Airways')).toBe('bangkok airways');
    });

    it('keeps a Thai name, marks included, instead of emptying it', () => {
      expect(key('ช้อปปี้')).toBe('ช้อปปี้');
    });

    it('is empty for no name', () => {
      expect(key('')).toBe('');
      expect(key('  - ')).toBe('');
      expect(brandNameKey(undefined)).toBe('');
      expect(brandNameKey(42)).toBe('');
    });
  });

  describe('nameRelation', () => {
    it('same: equal keys', () => {
      expect(nameRelation(key('Shopee - CPS'), key('Shopee'))).toBe('same');
    });

    it('similar: the same letters and digits with other spacing or punctuation', () => {
      expect(nameRelation(key('ShopeeFood'), key('Shopee Food'))).toBe(
        'similar',
      );
      expect(nameRelation(key('Bangkok Airways'), key('BangkokAirways'))).toBe(
        'similar',
      );
    });

    it("similar: one name's words start the other's, either way round", () => {
      expect(nameRelation(key('Shopee'), key('Shopee Mall'))).toBe('similar');
      expect(nameRelation(key('Shopee Mall'), key('Shopee'))).toBe('similar');
    });

    it('not similar: a shared first word only, or a longer word', () => {
      expect(nameRelation(key('Bangkok Airways'), key('Bangkok Bank'))).toBe(
        null,
      );
      expect(nameRelation(key('Shopee'), key('ShopeeFood'))).toBe(null);
      expect(nameRelation(key('Shopee'), key('My Shopee'))).toBe(null);
      expect(nameRelation(key('Lazada'), key('Shopee'))).toBe(null);
    });

    it('a word prefix needs at least 3 letters or digits', () => {
      expect(nameRelation(key('Go'), key('Go Pro'))).toBe(null);
      expect(nameRelation(key('Go'), key('Go'))).toBe('same');
      expect(nameRelation(key('Gap'), key('Gap Kids'))).toBe('similar');
    });

    it('never matches an empty name', () => {
      expect(nameRelation('', '')).toBe(null);
      expect(nameRelation('', 'shopee')).toBe(null);
    });
  });

  describe('brandNameReadPatterns', () => {
    // As Mongo runs them: case-insensitive, Unicode (\p classes).
    const reads = (name: string) => brandNameReadPatterns(key(name))!;
    const same = (name: string, stored: string) =>
      new RegExp(reads(name).same, 'iu').test(stored);
    const close = (name: string, stored: string) =>
      new RegExp(reads(name).close, 'iu').test(stored);

    it('same: the whole name, case and punctuation aside', () => {
      expect(same('Shopee TH - CPS', 'Shopee')).toBe(true);
      expect(same('Shopee', 'shopee')).toBe(true);
      expect(same('Shopee', ' SHOPEE ')).toBe(true);
      expect(same('Bangkok Airways', 'Bangkok-Airways')).toBe(true);
      expect(same('Shopee', 'Shopee Mall')).toBe(false);
      expect(same('Shopee', 'Shopeeland')).toBe(false);
      expect(same('Shopee', 'My Shopee')).toBe(false);
    });

    /**
     * #5549: a brand stored with the partner's market or programme text
     * ("The Body Shop TH") is the same name by the rule, so the same-name
     * read must find it too, never only the capped close-name read.
     */
    it('same: also a stored name followed by market or programme words the rule removes', () => {
      for (const stored of [
        'The Body Shop TH',
        'The Body Shop (Thailand) - CPS',
        'The Body Shop TH (KOL) - CPS',
        'The Body Shop Bonus ID',
        'The Body Shop Global',
        'The Body Shop (Hong Kong)',
        'The Body Shop (Non-Deeplinkable)',
        'The Body Shop - CPA + CPS',
      ]) {
        expect(key(stored)).toBe('the body shop');
        expect(same('The Body Shop', stored)).toBe(true);
      }
      // Any other trailing word is not programme text.
      expect(same('The Body Shop', 'The Body Shop Cafe')).toBe(false);
      expect(same('The Body Shop', 'The Body Shop THX')).toBe(false);
      expect(same('Shopee', 'Shopee Thai')).toBe(false);
    });

    it('same: the trailing words stay linear on a hostile name', () => {
      const { same: s } = brandNameReadPatterns(key('Shopee'))!;
      const started = Date.now();
      expect(new RegExp(s, 'iu').test(`Shopee${' TH -'.repeat(5000)}x`)).toBe(
        false,
      );
      expect(new RegExp(s, 'iu').test(`Shopee${'!'.repeat(5000)}x`)).toBe(
        false,
      );
      expect(Date.now() - started).toBeLessThan(500);
    });

    it('close: the same first word, or the same letters and digits, ending at a word break', () => {
      expect(close('Shopee', 'Shopee')).toBe(true);
      expect(close('Shopee', 'SHOPEE Mall')).toBe(true);
      expect(close('Shopee Mall', 'Shopee')).toBe(true);
      expect(close('ShopeeFood', 'Shopee Food')).toBe(true);
      expect(close('ShopeeFood', 'Shopee-Food')).toBe(true);
      expect(close('Shopee Food', 'ShopeeFood')).toBe(true);
      expect(close('Shopee Food', 'ShopeeFood TH')).toBe(true);
      // Never read: another first word, or a longer one.
      expect(close('Shopee', 'Shopeeland')).toBe(false);
      expect(close('Shopee', 'Shopee123')).toBe(false);
      expect(close('Shopee', 'My Shopee')).toBe(false);
      expect(close('Shopee', 'Lazada')).toBe(false);
    });

    it('reads a stored name with accents, typed with or without them (Latin letters folded)', () => {
      const pairs = [
        ['Cafe Amazon', 'Café Amazon'],
        ['Café Amazon', 'Café Amazon'],
        ['Café Amazon', 'Cafe Amazon'],
        ['Estee Lauder', 'Estée Lauder'],
        ['Lancome', 'LANCÔME'],
        ['The Gioi Di Đong', 'Thế Giới Di Động'],
        ['Thế Giới Di Động', 'thế giới di động'],
      ];
      // Every pair is read by both patterns: nothing is left over.
      expect(pairs.filter(([typed, stored]) => !same(typed, stored))).toEqual(
        [],
      );
      expect(pairs.filter(([typed, stored]) => !close(typed, stored))).toEqual(
        [],
      );
      // A stored name in decomposed form (e + a combining accent).
      expect(same('Cafe Amazon', 'Cafe\u0301 Amazon')).toBe(true);
      // A letter with no decomposition stays itself, as the rule reads it.
      expect(same('Dong', 'Động')).toBe(false);
    });

    it('reads a stored name that starts with or holds other punctuation and symbols', () => {
      expect(same('Home', '@Home')).toBe(true);
      expect(same('Brand', '[Brand]')).toBe(true);
      expect(same('Quoted', '"Quoted"')).toBe(true);
      expect(same('Brand X', 'Brand™ X')).toBe(true);
      expect(close('ShopeeFood', 'Shopee–Food')).toBe(true);
      expect(close('Shopee', '«Shopee» Mall')).toBe(true);
    });

    it('a Thai name is read as written, marks included', () => {
      expect(same('ช้อปปี้', 'ช้อปปี้')).toBe(true);
      expect(close('ช้อปปี้', 'ช้อปปี้ มอลล์')).toBe(true);
      expect(same('ช้อปปี้', 'ชอปปี')).toBe(false);
    });

    it('holds only letters, marks and digits from the key, and escapes anything else', () => {
      expect(key('A+')).toBe('a');
      const { same: raw } = brandNameReadPatterns('a+')!;
      expect(new RegExp(raw, 'iu').test('A+')).toBe(true);
      expect(new RegExp(raw, 'iu').test('AAA')).toBe(false);
    });

    it('stays linear on a long hostile name, and uses at most the first 32 letters', () => {
      const long = `${'a'.repeat(120)}`;
      const { same: s, close: c } = brandNameReadPatterns(long)!;
      const hostile = `${'a'.repeat(5000)}!`;
      const started = Date.now();
      expect(new RegExp(s, 'iu').test(hostile)).toBe(true);
      expect(new RegExp(c, 'iu').test(hostile)).toBe(true);
      expect(new RegExp(c, 'iu').test(`${'a-'.repeat(5000)}b`)).toBe(true);
      expect(Date.now() - started).toBeLessThan(500);
      // 32 letters, each its class, then no end anchor: a superset, still bounded.
      expect(s.length).toBeLessThan(20_000);
      expect(new RegExp(s, 'iu').test('a'.repeat(32))).toBe(true);
      expect(new RegExp(s, 'iu').test('a'.repeat(31))).toBe(false);
    });

    it('is null for an empty key', () => {
      expect(brandNameReadPatterns('')).toBe(null);
    });
  });

  describe('websites', () => {
    it('websiteHost: lower case, no www., a link gives its host', () => {
      expect(websiteHost('https://www.Shopee.co.th/path?x=1')).toBe(
        'shopee.co.th',
      );
      expect(websiteHost('shopee.sg')).toBe('shopee.sg');
      expect(websiteHost(' seller.shopee.co.th. ')).toBe('seller.shopee.co.th');
    });

    it('websiteHost: refuses what is not a website name', () => {
      expect(websiteHost('')).toBe(null);
      expect(websiteHost('shopee')).toBe(null);
      expect(websiteHost('localhost')).toBe(null);
      expect(websiteHost('192.168.1.1')).toBe(null);
      expect(websiteHost('not a host')).toBe(null);
      expect(websiteHost(undefined)).toBe(null);
      expect(websiteHost(7)).toBe(null);
    });

    it('siteName: the domain without its public ending, private endings included', () => {
      expect(siteName('shopee.co.th')).toBe('shopee');
      expect(siteName('seller.shopee.co.th')).toBe('shopee');
      expect(siteName('shopee.com.my')).toBe('shopee');
      expect(siteName('myshop.myshopify.com')).toBe('myshop');
    });

    it("programWebsites: reviewed shop domains first, else the partner's website", () => {
      expect(
        programWebsites({
          merchant_domains: ['shopee.co.th', 'www.shopee.co.th', 'shp.ee'],
          preview_url: 'https://other.example.com',
        }),
      ).toEqual(['shopee.co.th', 'shp.ee']);
      expect(
        programWebsites({ preview_url: 'https://www.lazada.co.th/' }),
      ).toEqual(['lazada.co.th']);
      expect(
        programWebsites({ merchant_domains: [], preview_url: 'lazada.sg' }),
      ).toEqual(['lazada.sg']);
    });

    it("programWebsites: a partner's tracking host never counts as a website", () => {
      // A manual program stores its tracking link as preview_url.
      expect(
        programWebsites({ preview_url: 'https://invl.me/clnew123' }),
      ).toEqual([]);
      expect(
        programWebsites({ merchant_domains: ['atth.me', 'go.omgt1.com'] }),
      ).toEqual([]);
      expect(programWebsites({ merchant_domains: 'shopee.co.th' })).toEqual([]);
      expect(programWebsites({})).toEqual([]);
    });

    it('typedWebsiteHosts: each once, or null when one is not a shop website', () => {
      expect(
        typedWebsiteHosts([
          'shopee.co.th',
          'https://www.shopee.co.th/',
          'seller.shopee.co.th',
        ]),
      ).toEqual(['shopee.co.th', 'seller.shopee.co.th']);
      expect(typedWebsiteHosts([])).toEqual([]);
      expect(typedWebsiteHosts(['shopee.co.th', 'shopee'])).toBe(null);
      expect(typedWebsiteHosts(['invl.me'])).toBe(null);
    });
  });

  describe('matchReason', () => {
    it('same name and a shared site name: same_name_and_website', () => {
      expect(matchReason('same', ['shopee.co.th'], ['shopee.sg'])).toBe(
        'same_name_and_website',
      );
    });

    it('same name without a shared website: similar_name', () => {
      expect(matchReason('same', ['shopee.co.th'], ['lazada.co.th'])).toBe(
        'similar_name',
      );
      expect(matchReason('same', [], ['shopee.co.th'])).toBe('similar_name');
      expect(matchReason('same', ['shopee.co.th'], [])).toBe('similar_name');
    });

    it('a similar name stays similar, even with the same website', () => {
      expect(matchReason('similar', ['shopee.co.th'], ['shopee.co.th'])).toBe(
        'similar_name',
      );
    });

    it('no name relation: no match, whatever the website', () => {
      expect(matchReason(null, ['shopee.co.th'], ['shopee.co.th'])).toBe(null);
    });
  });

  describe('rankCountryCandidates', () => {
    const candidate = (
      brand_id: string,
      more: Partial<CountryCandidateInput> = {},
    ): CountryCandidateInput => ({
      brand_id,
      name: `Brand ${brand_id}`,
      logo: '',
      reason: 'same_name_and_website',
      programs_in_country: 1,
      partners_in_country: ['Involve Asia'],
      switched_off: false,
      joinable: true,
      ...more,
    });
    const picked = (list: ReturnType<typeof rankCountryCandidates>) =>
      list.filter((c) => c.recommended).map((c) => c.brand_id);

    it('recommends the one same name and website candidate and lists it first, the country on each', () => {
      const list = rankCountryCandidates('TH', [
        candidate('b2', { reason: 'similar_name', name: 'Shopee Mall' }),
        candidate('b1', { name: 'Shopee' }),
      ]);
      expect(list.map((c) => [c.brand_id, c.recommended, c.country])).toEqual([
        ['b1', true, 'TH'],
        ['b2', false, 'TH'],
      ]);
    });

    it('never recommends a similar name, even alone', () => {
      expect(
        picked(
          rankCountryCandidates('TH', [
            candidate('b1', { reason: 'similar_name' }),
          ]),
        ),
      ).toEqual([]);
    });

    it('a brand already in the country beats one the country is new for', () => {
      const list = rankCountryCandidates('MY', [
        candidate('b1', { programs_in_country: 0 }),
        candidate('b2', { programs_in_country: 2 }),
      ]);
      expect(picked(list)).toEqual(['b2']);
      expect(list.map((c) => c.brand_id)).toEqual(['b2', 'b1']);
    });

    it('then the most programs there, then the lower id (the older brand)', () => {
      expect(
        picked(
          rankCountryCandidates('TH', [
            candidate('b1', { programs_in_country: 2 }),
            candidate('b2', { programs_in_country: 5 }),
          ]),
        ),
      ).toEqual(['b2']);
      const tied = [
        candidate('665f0000000000000000000b', { name: 'Shopee' }),
        candidate('665f0000000000000000000a', { name: 'Shopee' }),
      ];
      expect(picked(rankCountryCandidates('TH', tied))).toEqual([
        '665f0000000000000000000a',
      ]);
      expect(picked(rankCountryCandidates('TH', [...tied].reverse()))).toEqual([
        '665f0000000000000000000a',
      ]);
    });

    it('a new country for the brand can still be recommended (Add to Shopee)', () => {
      expect(
        picked(
          rankCountryCandidates('MY', [
            candidate('b1', { programs_in_country: 0 }),
          ]),
        ),
      ).toEqual(['b1']);
    });

    it('a switched-off brand is never recommended; the next one is', () => {
      const list = rankCountryCandidates('TH', [
        candidate('b1', { switched_off: true, programs_in_country: 9 }),
        candidate('b2', { programs_in_country: 1 }),
      ]);
      expect(picked(list)).toEqual(['b2']);
      expect(list.find((c) => c.brand_id === 'b1')).toMatchObject({
        switched_off: true,
        recommended: false,
      });
      expect(
        picked(
          rankCountryCandidates('TH', [
            candidate('b1', { switched_off: true }),
          ]),
        ),
      ).toEqual([]);
    });

    it('a brand the admin cannot join is never recommended; the next one is (#5549)', () => {
      const list = rankCountryCandidates('TH', [
        candidate('b1', { joinable: false, programs_in_country: 9 }),
        candidate('b2', { programs_in_country: 1 }),
      ]);
      expect(picked(list)).toEqual(['b2']);
      expect(list.find((c) => c.brand_id === 'b1')).toMatchObject({
        joinable: false,
        recommended: false,
      });
      expect(
        picked(
          rankCountryCandidates('TH', [candidate('b1', { joinable: false })]),
        ),
      ).toEqual([]);
    });

    it('orders the rest: same name and website, in the country, most programs, A to Z, id', () => {
      const list = rankCountryCandidates('TH', [
        candidate('b5', {
          reason: 'similar_name',
          name: 'Zeta',
          programs_in_country: 0,
        }),
        candidate('b4', {
          reason: 'similar_name',
          name: 'beta',
          programs_in_country: 3,
        }),
        candidate('b3', {
          reason: 'similar_name',
          name: 'Alpha',
          programs_in_country: 3,
        }),
        candidate('b2', {
          reason: 'same_name_and_website',
          switched_off: true,
        }),
        candidate('b1', {
          reason: 'same_name_and_website',
          programs_in_country: 4,
        }),
      ]);
      expect(list.map((c) => c.brand_id)).toEqual([
        'b1',
        'b2',
        'b3',
        'b4',
        'b5',
      ]);
    });

    it(`lists at most ${ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES}, Recommended kept`, () => {
      const many = Array.from({ length: 14 }, (_, i) =>
        candidate(`b${String(i).padStart(2, '0')}`, {
          reason: 'similar_name',
          name: `Shopee ${String(i).padStart(2, '0')}`,
        }),
      );
      const list = rankCountryCandidates('TH', [
        ...many,
        candidate('zz', { name: 'Shopee' }),
      ]);
      expect(list).toHaveLength(ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES);
      expect(list[0]).toMatchObject({ brand_id: 'zz', recommended: true });
    });

    it('is empty with no candidates', () => {
      expect(rankCountryCandidates('TH', [])).toEqual([]);
    });
  });
});
