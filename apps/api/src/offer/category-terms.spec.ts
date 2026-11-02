import { ObjectId } from 'mongodb';
import {
  CUSTOM_TERMS_CATEGORY_ID,
  categoryTermsCopyMatch,
  memberShownCategoryTerms,
  ownTermsCategoryName,
  pickedTermsCategoryId,
  sameCategoryNameFilter,
  sameTermsAsShown,
} from './category-terms';
import { termsBrandsOfCategoryFilter } from './offer-category-filters';

/**
 * #4968 (founder decision, 1 Nov 2026): a brand on a category's terms follows
 * the category. These pin the one rule the customer detail read and the
 * one-off cleanup share.
 */
describe('category terms rule (#4968)', () => {
  describe('pickedTermsCategoryId', () => {
    it('returns the picked category id, trimmed', () => {
      expect(
        pickedTermsCategoryId({
          policy_category_id: ' 6720f0c1a1b2c3d4e5f60711 ',
        }),
      ).toBe('6720f0c1a1b2c3d4e5f60711');
    });

    it('returns "custom" for a brand that writes its own terms', () => {
      expect(
        pickedTermsCategoryId({ policy_category_id: CUSTOM_TERMS_CATEGORY_ID }),
      ).toBe('custom');
    });

    it.each([undefined, null, '', '   ', 42])(
      'returns "" when the brand picked no category (%p)',
      (value) => {
        expect(pickedTermsCategoryId({ policy_category_id: value })).toBe('');
      },
    );

    // #4968 F7: older rows store the pick as an ObjectId; the admin and the
    // app read it as that category, so the shop page and the cleanup must too.
    it('reads a pick stored as an ObjectId as that category id', () => {
      expect(
        pickedTermsCategoryId({
          policy_category_id: new ObjectId('6720f0c1a1b2c3d4e5f60711'),
        }),
      ).toBe('6720f0c1a1b2c3d4e5f60711');
    });
  });

  describe('ownTermsCategoryName', () => {
    it('uses the brand-category label when it has text, shown or not', () => {
      expect(
        ownTermsCategoryName({
          categories: 'Marketplace',
          offer_display_tags: { brand_category_label: '  Shopping Platform ' },
        }),
      ).toBe('Shopping Platform');
    });

    it('falls back to the partner feed category when the label is blank', () => {
      expect(
        ownTermsCategoryName({
          categories: ' Travel ',
          offer_display_tags: { brand_category_label: '   ' },
        }),
      ).toBe('Travel');
      expect(ownTermsCategoryName({ categories: 'Travel' })).toBe('Travel');
    });

    it('returns "" when the brand has neither', () => {
      expect(ownTermsCategoryName({})).toBe('');
      expect(
        ownTermsCategoryName({
          categories: ['Travel'],
          offer_display_tags: null,
        }),
      ).toBe('');
    });
  });

  describe('sameCategoryNameFilter', () => {
    it('matches the whole trimmed name, ignoring case, with the name escaped', () => {
      const filter = sameCategoryNameFilter(' Food & Drink (TH) ');
      expect(filter).toEqual({
        $regex: '^\\s*Food & Drink \\(TH\\)\\s*$',
        $options: 'i',
      });
      const pattern = new RegExp(filter.$regex, filter.$options);
      expect(pattern.test('  food & drink (th) ')).toBe(true);
      expect(pattern.test('Food & Drink (TH) extra')).toBe(false);
      expect(pattern.test('Food & Drink XTHX')).toBe(false);
    });

    it('is the name rule the page 38 brand count uses (#4361)', () => {
      const count = termsBrandsOfCategoryFilter({ id: 'c1', name: ' Travel ' });
      expect(JSON.stringify(count)).toContain(
        JSON.stringify(sameCategoryNameFilter('Travel')),
      );
    });
  });

  describe('categoryTermsCopyMatch', () => {
    const terms = {
      primary_locale: 'th',
      translations: {
        th: 'ข้อกำหนดหมวด',
        en: 'Category terms line 1\nline 2',
        ja: '',
      },
      additional_terms: { en: 'Extra line' },
    };

    it('matches a copy of any language of the category terms', () => {
      expect(categoryTermsCopyMatch('ข้อกำหนดหมวด', terms)).toEqual({
        locale: 'th',
        form: 'base',
      });
      expect(
        categoryTermsCopyMatch('Category terms line 1\nline 2', terms),
      ).toEqual({ locale: 'en', form: 'base' });
    });

    it('matches the admin copy that adds the extra terms after a blank line', () => {
      expect(
        categoryTermsCopyMatch(
          'Category terms line 1\nline 2\n\nExtra line',
          terms,
        ),
      ).toEqual({ locale: 'en', form: 'base_and_additional' });
    });

    it('ignores surrounding space and Windows line ends', () => {
      expect(
        categoryTermsCopyMatch('  Category terms line 1\r\nline 2 \n', terms),
      ).toEqual({ locale: 'en', form: 'base' });
    });

    it('does not match edited text: the brand keeps its own terms', () => {
      expect(
        categoryTermsCopyMatch('Category terms line 1\nline 2 edited', terms),
      ).toBeNull();
      expect(
        categoryTermsCopyMatch('category terms line 1\nline 2', terms),
      ).toBeNull();
      expect(categoryTermsCopyMatch('Category terms line 1', terms)).toBeNull();
    });

    it('does not match blank text or a category with no terms', () => {
      expect(categoryTermsCopyMatch('', terms)).toBeNull();
      expect(categoryTermsCopyMatch('   ', terms)).toBeNull();
      expect(categoryTermsCopyMatch(null, terms)).toBeNull();
      expect(categoryTermsCopyMatch('ข้อกำหนดหมวด', null)).toBeNull();
      expect(
        categoryTermsCopyMatch('anything', { translations: { th: '  ' } }),
      ).toBeNull();
      expect(
        categoryTermsCopyMatch('', { translations: { ja: '' } }),
      ).toBeNull();
    });
  });

  // #4968 H1: what the member app shows once a brand stores no text
  // (apps/app/src/account/policyResource.ts, called with no language, so
  // "en"). The admin's twin is pinned by the same cases in
  // apps/admin/src/lib/offerPolicyTerms.test.ts.
  describe('memberShownCategoryTerms', () => {
    it('shows the English text first, trimmed, whatever the primary language', () => {
      expect(
        memberShownCategoryTerms({
          primary_locale: 'th',
          translations: { th: 'ไทย', en: '  English terms  ' },
        }),
      ).toEqual({ locale: 'en', text: 'English terms' });
    });

    it('else the first language with text, in stored order', () => {
      expect(
        memberShownCategoryTerms({
          translations: { th: '   ', ja: '日本', zh: '中文' },
        }),
      ).toEqual({ locale: 'ja', text: '日本' });
    });

    it('never adds the extra terms', () => {
      expect(
        memberShownCategoryTerms({
          translations: { en: 'Base' },
          additional_terms: { en: 'Extra' },
        }),
      ).toEqual({ locale: 'en', text: 'Base' });
    });

    it.each([
      null,
      undefined,
      'legacy text',
      {},
      { translations: null },
      { translations: {} },
      { translations: { en: '  ' } },
      { translations: ['x'] },
    ])('is null when the app shows no category text (%p)', (terms) => {
      expect(memberShownCategoryTerms(terms)).toBeNull();
    });

    it('is null when the app would fail on a value that is not text', () => {
      expect(memberShownCategoryTerms({ translations: { en: 5 } })).toBeNull();
      expect(
        memberShownCategoryTerms({ translations: { th: null, ja: 'J' } }),
      ).toBeNull();
    });
  });

  describe('sameTermsAsShown', () => {
    const shown = { locale: 'en', text: 'Line 1\nLine 2' };

    it('is true for exactly the shown text, apart from outer space and Windows line ends', () => {
      expect(sameTermsAsShown('Line 1\nLine 2', shown)).toBe(true);
      expect(sameTermsAsShown('  Line 1\r\nLine 2 \n', shown)).toBe(true);
    });

    it('is false for any other text, for blank text, or when the app shows none', () => {
      expect(sameTermsAsShown('Line 1\n\nLine 2', shown)).toBe(false);
      expect(sameTermsAsShown('line 1\nLine 2', shown)).toBe(false);
      expect(sameTermsAsShown('   ', shown)).toBe(false);
      expect(sameTermsAsShown(null, shown)).toBe(false);
      expect(sameTermsAsShown('Line 1\nLine 2', null)).toBe(false);
    });
  });
});
