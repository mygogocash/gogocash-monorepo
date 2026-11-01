import {
  TERMS_COPY_CANDIDATE_FILTER,
  assertApplyTarget,
  parseTermsCopyCleanupArgs,
  planTermsCopyCleanup,
  runTermsCopyCleanup,
  termsCopyClearUpdate,
  type TermsCategoryRow,
  type TermsCopyCleanupCollections,
  type TermsCopyDecision,
  type TermsCopyRow,
  type TermsPolicyRow,
} from '../../scripts/clear-category-terms-copies';

/**
 * #4968 (founder decision, 1 Nov 2026): unedited copies of a category's terms
 * are cleared once, after a dry run and the founder's go, so those brands
 * follow the category. Each fixture states one fact, so a failing test names
 * its cause.
 */
const TRAVEL = '6946b2abe1e210338c1d2b36';
const SHOPPING = '6946b2abe1e210338c1d2b35';
const RETIRED = '6946b2abe1e210338c1d2b99';
const ID_1 = '6720f0c1a1b2c3d4e5f60711';
const ID_2 = '6720f0c1a1b2c3d4e5f60712';
const ID_3 = '6720f0c1a1b2c3d4e5f60713';

const CATEGORIES: TermsCategoryRow[] = [
  { _id: TRAVEL, name: 'Travel', sort_order: 1 },
  { _id: SHOPPING, name: 'Shopping', sort_order: 0 },
];

const POLICIES: TermsPolicyRow[] = [
  {
    category_id: TRAVEL,
    terms: {
      translations: { th: 'ข้อกำหนดท่องเที่ยว', en: 'Travel terms' },
      additional_terms: { en: 'Travel extra' },
    },
  },
  { category_id: SHOPPING, terms: { translations: { th: '   ' } } },
];

function row(overrides: Partial<TermsCopyRow> = {}): TermsCopyRow {
  return {
    _id: ID_1,
    offer_id: 101,
    source: 'involve',
    offer_name: 'Agoda (TH)',
    offer_name_display: 'Agoda',
    policy_category_id: TRAVEL,
    custom_terms: 'Travel terms',
    categories: 'Marketplace',
    offer_display_tags: { brand_category_label: '' },
    ...overrides,
  };
}

function plan(input: TermsCopyRow): TermsCopyDecision {
  return planTermsCopyCleanup([input], CATEGORIES, POLICIES)[0];
}

function thrownMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

describe('category terms copies cleanup (#4968)', () => {
  describe('parseTermsCopyCleanupArgs', () => {
    it('given no flags > then it is a dry run with no target', () => {
      expect(parseTermsCopyCleanupArgs([])).toEqual({
        apply: false,
        confirmTarget: null,
      });
    });

    it('given --apply with a target > then it applies to that target', () => {
      expect(
        parseTermsCopyCleanupArgs(['--apply', '--confirm-target=h:27017/db']),
      ).toEqual({ apply: true, confirmTarget: 'h:27017/db' });
    });

    it('given --apply and --dry-run together > then the dry run wins', () => {
      expect(parseTermsCopyCleanupArgs(['--apply', '--dry-run'])).toEqual({
        apply: false,
        confirmTarget: null,
      });
    });
  });

  describe('TERMS_COPY_CANDIDATE_FILTER', () => {
    it('selects brands with stored terms that are not on custom terms', () => {
      expect(TERMS_COPY_CANDIDATE_FILTER).toEqual({
        policy_category_id: { $ne: 'custom' },
        custom_terms: { $regex: '\\S' },
      });
    });
  });

  describe('planTermsCopyCleanup', () => {
    it('given a picked category and a copy of its terms > then it clears the copy', () => {
      expect(plan(row())).toEqual({
        kind: 'clear',
        row: row(),
        categoryId: TRAVEL,
        categoryName: 'Travel',
        via: 'picked',
        match: { locale: 'en', form: 'base' },
      });
    });

    it('given the admin copy with the extra terms > then it clears it too', () => {
      const input = row({ custom_terms: 'Travel terms\n\nTravel extra' });
      expect(plan(input)).toEqual(
        expect.objectContaining({
          kind: 'clear',
          match: { locale: 'en', form: 'base_and_additional' },
        }),
      );
    });

    it('given no pick and a copy of its own category terms > then it clears the copy', () => {
      const input = row({
        policy_category_id: '',
        custom_terms: 'ข้อกำหนดท่องเที่ยว',
        offer_display_tags: { brand_category_label: ' travel ' },
      });
      expect(plan(input)).toEqual(
        expect.objectContaining({
          kind: 'clear',
          categoryId: TRAVEL,
          via: 'own_category',
          match: { locale: 'th', form: 'base' },
        }),
      );
    });

    it('given no pick and a blank label > then the partner feed category decides', () => {
      const input = row({
        policy_category_id: null,
        categories: 'Travel',
        offer_display_tags: null,
      });
      expect(plan(input)).toEqual(
        expect.objectContaining({
          kind: 'clear',
          categoryId: TRAVEL,
          via: 'own_category',
        }),
      );
    });

    it('given text that differs from the category terms > then it keeps the brand text', () => {
      expect(plan(row({ custom_terms: 'Travel terms, edited' }))).toEqual({
        kind: 'keep',
        row: row({ custom_terms: 'Travel terms, edited' }),
        why: 'own_text',
        categoryId: TRAVEL,
      });
    });

    it('given custom terms > then it keeps them', () => {
      expect(plan(row({ policy_category_id: 'custom' }))).toEqual(
        expect.objectContaining({ kind: 'keep', why: 'custom' }),
      );
    });

    it('given a picked category that is not active > then it keeps the text', () => {
      expect(plan(row({ policy_category_id: RETIRED }))).toEqual(
        expect.objectContaining({
          kind: 'keep',
          why: 'category_not_active',
          categoryId: RETIRED,
        }),
      );
    });

    it('given no pick and no matching category > then it keeps the text', () => {
      expect(
        plan(row({ policy_category_id: '', categories: 'Unknown' })),
      ).toEqual(
        expect.objectContaining({
          kind: 'keep',
          why: 'no_category',
          categoryId: null,
        }),
      );
      expect(plan(row({ policy_category_id: '', categories: '' }))).toEqual(
        expect.objectContaining({ kind: 'keep', why: 'no_category' }),
      );
    });

    it('given a category with no terms text > then it keeps the brand text', () => {
      expect(
        plan(row({ policy_category_id: SHOPPING, custom_terms: 'Shop' })),
      ).toEqual(
        expect.objectContaining({
          kind: 'keep',
          why: 'no_category_terms',
          categoryId: SHOPPING,
        }),
      );
    });

    it('given two active categories of the same name > then the first in display order decides', () => {
      const decisions = planTermsCopyCleanup(
        [row({ policy_category_id: '', categories: 'Travel' })],
        [{ _id: 'later-travel', name: 'travel', sort_order: 5 }, ...CATEGORIES],
        POLICIES,
      );
      expect(decisions[0]).toEqual(
        expect.objectContaining({ kind: 'clear', categoryId: TRAVEL }),
      );
    });
  });

  describe('termsCopyClearUpdate', () => {
    it('given a picked clear > then it guards the same text and pick, and blanks the text', () => {
      const decision = plan(row());
      if (decision.kind !== 'clear') throw new Error('expected a clear');
      expect(termsCopyClearUpdate(decision)).toEqual({
        filter: {
          _id: ID_1,
          policy_category_id: TRAVEL,
          custom_terms: 'Travel terms',
        },
        update: { $set: { custom_terms: '' } },
      });
    });

    it('given an own-category clear > then it also guards the category the brand had', () => {
      const decision = plan(
        row({
          policy_category_id: undefined,
          categories: 'Travel',
          offer_display_tags: { brand_category_label: '' },
        }),
      );
      if (decision.kind !== 'clear') throw new Error('expected a clear');
      expect(termsCopyClearUpdate(decision)).toEqual({
        filter: {
          _id: ID_1,
          policy_category_id: null,
          custom_terms: 'Travel terms',
          categories: 'Travel',
          'offer_display_tags.brand_category_label': '',
        },
        update: { $set: { custom_terms: '' } },
      });
    });
  });

  describe('assertApplyTarget', () => {
    it('given a URI with no database > then it refuses to apply', () => {
      expect(() =>
        assertApplyTarget('mongodb://user:s3cret@host-a:27017', null),
      ).toThrow(/name its database/);
    });

    it('given a different confirm target > then it refuses and names the expected one, never the password', () => {
      const message = thrownMessage(() =>
        assertApplyTarget(
          'mongodb://user:s3cret@host-a:27017/gogocash',
          'host-a:27017/other',
        ),
      );
      expect(message).toContain('--confirm-target=host-a:27017/gogocash');
      expect(message).not.toContain('s3cret');
    });

    it('given the exact target > then it returns the label', () => {
      expect(
        assertApplyTarget(
          'mongodb://user:s3cret@host-a:27017/gogocash',
          'host-a:27017/gogocash',
        ),
      ).toBe('host-a:27017/gogocash');
    });
  });

  describe('runTermsCopyCleanup', () => {
    const PICKED_COPY = row({ _id: ID_1 });
    const OWN_COPY = row({
      _id: ID_2,
      offer_id: 102,
      policy_category_id: '',
      categories: 'Travel',
    });
    const EDITED = row({ _id: ID_3, offer_id: 103, custom_terms: 'Mine' });

    function fakeCollections(updateResults: { modifiedCount: number }[] = []) {
      type FindArgs = [
        filter: Record<string, unknown>,
        options: { projection: Record<string, 1> },
      ];
      const offerFind = jest.fn((..._args: FindArgs) => ({
        toArray: async () => [PICKED_COPY, OWN_COPY, EDITED],
      }));
      const categoryFind = jest.fn((..._args: FindArgs) => ({
        toArray: async () => CATEGORIES,
      }));
      const policyFind = jest.fn((..._args: FindArgs) => ({
        toArray: async () => POLICIES,
      }));
      const updateOne = jest.fn(
        async () => updateResults.shift() ?? { modifiedCount: 1 },
      );
      const collections: TermsCopyCleanupCollections = {
        offers: { find: offerFind, updateOne },
        categories: { find: categoryFind },
        policies: { find: policyFind },
      };
      return { collections, offerFind, categoryFind, policyFind, updateOne };
    }

    it('given a dry run > then it reports what it would clear and writes nothing', async () => {
      const fake = fakeCollections();
      const lines: string[] = [];

      const report = await runTermsCopyCleanup({
        collections: fake.collections,
        apply: false,
        log: (line) => lines.push(line),
      });

      expect(fake.updateOne).not.toHaveBeenCalled();
      expect(report).toEqual({
        selected: 3,
        clearPicked: 1,
        clearOwnCategory: 1,
        kept: {
          custom: 0,
          no_category: 0,
          category_not_active: 0,
          no_category_terms: 0,
          own_text: 1,
        },
        changedSinceRead: 0,
        applied: false,
      });
      expect(fake.offerFind.mock.calls[0][0]).toEqual(
        TERMS_COPY_CANDIDATE_FILTER,
      );
      expect(fake.categoryFind.mock.calls[0][0]).toEqual({
        $or: [
          { lifecycle_status: 'active' },
          { lifecycle_status: { $exists: false } },
        ],
      });
      const output = lines.join('\n');
      expect(output).toContain(`CLEAR ${ID_1}`);
      expect(output).toContain(`CLEAR ${ID_2}`);
      expect(output).toContain(`KEEP own_text ${ID_3}`);
      expect(output).toContain(
        'dry run: would clear 2 (picked 1, own category 1); keep 1',
      );
      // The dry run never prints a brand's stored text.
      expect(output).not.toContain('Travel terms');
    });

    it('given apply > then each clear is one guarded write, with the text needed to undo it', async () => {
      const fake = fakeCollections();
      const lines: string[] = [];

      const report = await runTermsCopyCleanup({
        collections: fake.collections,
        apply: true,
        log: (line) => lines.push(line),
      });

      expect(fake.updateOne).toHaveBeenCalledTimes(2);
      expect(fake.updateOne).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ _id: ID_1, custom_terms: 'Travel terms' }),
        { $set: { custom_terms: '' } },
      );
      expect(report).toEqual(
        expect.objectContaining({
          clearPicked: 1,
          clearOwnCategory: 1,
          changedSinceRead: 0,
          applied: true,
        }),
      );
      const output = lines.join('\n');
      expect(output).toContain(
        `APPLIED ${ID_1} restore_custom_terms=${JSON.stringify('Travel terms')}`,
      );
      expect(output).toContain('applied: cleared 2 (picked 1, own category 1)');
    });

    it('given a brand changed since the read > then that write lands nowhere and is counted', async () => {
      const fake = fakeCollections([{ modifiedCount: 0 }]);
      const lines: string[] = [];

      const report = await runTermsCopyCleanup({
        collections: fake.collections,
        apply: true,
        log: (line) => lines.push(line),
      });

      expect(report.changedSinceRead).toBe(1);
      expect(report.clearPicked + report.clearOwnCategory).toBe(1);
      expect(lines.join('\n')).toContain(
        `UNCHANGED ${ID_1}: it changed since the read; left as it is`,
      );
    });

    it('given no candidates > then it reads no categories and writes nothing', async () => {
      const fake = fakeCollections();
      fake.offerFind.mockImplementationOnce(() => ({
        toArray: async () => [],
      }));

      const report = await runTermsCopyCleanup({
        collections: fake.collections,
        apply: true,
        log: () => undefined,
      });

      expect(report.selected).toBe(0);
      expect(fake.categoryFind).not.toHaveBeenCalled();
      expect(fake.updateOne).not.toHaveBeenCalled();
    });
  });
});
