import { ObjectId } from 'mongodb';
import {
  TERMS_COPY_BACKUP_COLLECTION,
  TERMS_COPY_CANDIDATE_FILTER,
  assertApplyTarget,
  parseTermsCopyCleanupArgs,
  planTermsCopyCleanup,
  runTermsCopyCleanup,
  runTermsCopyRestore,
  termsCopyActivityRow,
  termsCopyClearUpdate,
  termsCopyPlanDigest,
  termsCopyRunId,
  type TermsCategoryRow,
  type TermsCopyBackupRow,
  type TermsCopyCleanupCollections,
  type TermsCopyDecision,
  type TermsCopyRow,
  type TermsCopyTransaction,
  type TermsPolicyRow,
} from '../../scripts/clear-category-terms-copies';

/**
 * #4968 (founder decision, 1 Nov 2026): unedited copies of a category's terms
 * are cleared once, after a dry run and the founder's go, so those brands
 * follow the category. A copy is cleared only when members then read the
 * same words (H1), each clear is saved with a backup and an activity row
 * (M2), and the apply writes only the reviewed plan (F6). Each fixture states
 * one fact, so a failing test names its cause.
 */
const TRAVEL = '6946b2abe1e210338c1d2b36';
const SHOPPING = '6946b2abe1e210338c1d2b35';
const THAI_ONLY = '6946b2abe1e210338c1d2b37';
const RETIRED = '6946b2abe1e210338c1d2b99';
const ID_1 = '6720f0c1a1b2c3d4e5f60711';
const ID_2 = '6720f0c1a1b2c3d4e5f60712';
const ID_3 = '6720f0c1a1b2c3d4e5f60713';
const NOW = new Date('2026-11-05T03:12:00.000Z');
const RUN_ID = 'tc-20261105T031200000Z';

const CATEGORIES: TermsCategoryRow[] = [
  { _id: TRAVEL, name: 'Travel', sort_order: 1 },
  { _id: SHOPPING, name: 'Shopping', sort_order: 0 },
  { _id: THAI_ONLY, name: 'Thai Only', sort_order: 2 },
];

// Travel: Thai and English, with English extra terms. The app shows its
// English text, never the extra terms.
const POLICIES: TermsPolicyRow[] = [
  {
    category_id: TRAVEL,
    terms: {
      translations: { th: 'ข้อกำหนดท่องเที่ยว', en: 'Travel terms' },
      additional_terms: { en: 'Travel extra' },
    },
  },
  { category_id: SHOPPING, terms: { translations: { th: '   ' } } },
  {
    category_id: THAI_ONLY,
    terms: { translations: { th: 'ข้อกำหนดไทย', ja: 'Japanese terms' } },
  },
];

function row(overrides: Partial<TermsCopyRow> = {}): TermsCopyRow {
  return {
    _id: ID_1,
    offer_id: 101,
    source: 'involve',
    offer_name: 'Agoda (TH)',
    offer_name_display: 'Agoda',
    brand_id: 'brand-1',
    countries: 'Thailand',
    countries_iso: ['TH'],
    policy_category_id: TRAVEL,
    custom_terms: 'Travel terms',
    categories: 'Marketplace',
    offer_display_tags: { brand_category_label: '' },
    ...overrides,
  };
}

const PICKED_COPY = row({ _id: ID_1 });
const OWN_COPY = row({
  _id: ID_2,
  offer_id: 102,
  policy_category_id: '',
  categories: 'Travel',
});
const EDITED = row({ _id: ID_3, offer_id: 103, custom_terms: 'Mine' });

function plan(input: TermsCopyRow, policies = POLICIES): TermsCopyDecision {
  return planTermsCopyCleanup([input], CATEGORIES, policies)[0];
}

/** The digest of the plan the fakes below read: the plan a dry run prints. */
function defaultPlan(): string {
  return termsCopyPlanDigest(
    planTermsCopyCleanup([PICKED_COPY, OWN_COPY, EDITED], CATEGORIES, POLICIES),
  );
}

function thrownMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

type Saved = {
  backups: TermsCopyBackupRow[];
  activity: Record<string, unknown>[];
};

/**
 * Fake collections with a fake transaction: rows inserted inside a
 * transaction land only when the work finishes; a throw drops them.
 */
function fakeStore(
  options: {
    rows?: TermsCopyRow[];
    backupRows?: TermsCopyBackupRow[];
    updateResults?: { modifiedCount: number }[];
    freshPolicies?: (TermsPolicyRow | null)[];
  } = {},
) {
  const committed: Saved = { backups: [], activity: [] };
  let pending: Saved | null = null;
  const updateResults = [...(options.updateResults ?? [])];
  const freshPolicies = [...(options.freshPolicies ?? [])];
  type FindArgs = [
    filter: Record<string, unknown>,
    options: { projection: Record<string, 1> },
  ];
  const offerFind = jest.fn((..._args: FindArgs) => ({
    toArray: async () => options.rows ?? [PICKED_COPY, OWN_COPY, EDITED],
  }));
  const categoryFind = jest.fn((..._args: FindArgs) => ({
    toArray: async () => CATEGORIES,
  }));
  const policyFind = jest.fn((..._args: FindArgs) => ({
    toArray: async () => POLICIES,
  }));
  const policyFindOne = jest.fn(
    async (filter: Record<string, unknown>, _options: unknown) =>
      freshPolicies.length > 0
        ? (freshPolicies.shift() ?? null)
        : (POLICIES.find(
            (policy) =>
              String(policy.category_id) === String(filter.category_id),
          ) ?? null),
  );
  const updateOne = jest.fn(
    async (..._args: unknown[]) =>
      updateResults.shift() ?? { modifiedCount: 1 },
  );
  const backupFind = jest.fn((..._args: [Record<string, unknown>]) => ({
    toArray: async () => options.backupRows ?? [],
  }));
  const backupInsert = jest.fn(
    async (doc: TermsCopyBackupRow, ..._rest: unknown[]) => {
      (pending ?? committed).backups.push(doc);
      return {};
    },
  );
  const backupUpdate = jest.fn(async (..._args: unknown[]) => ({
    modifiedCount: 1,
  }));
  const activityInsert = jest.fn(
    async (doc: Record<string, unknown>, ..._rest: unknown[]) => {
      (pending ?? committed).activity.push(doc);
      return {};
    },
  );
  const runInTransaction = jest.fn(
    async (work: Parameters<TermsCopyTransaction>[0]) => {
      const tx: Saved = { backups: [], activity: [] };
      pending = tx;
      try {
        await work(undefined);
        committed.backups.push(...tx.backups);
        committed.activity.push(...tx.activity);
      } finally {
        pending = null;
      }
    },
  );
  const collections: TermsCopyCleanupCollections = {
    offers: { find: offerFind, updateOne },
    categories: { find: categoryFind },
    policies: { find: policyFind, findOne: policyFindOne },
    backups: {
      find: backupFind,
      insertOne: backupInsert,
      updateOne: backupUpdate,
    },
    activity: { insertOne: activityInsert },
  };
  return {
    collections,
    committed,
    runInTransaction,
    offerFind,
    categoryFind,
    policyFindOne,
    updateOne,
    backupFind,
    backupInsert,
    backupUpdate,
    activityInsert,
  };
}

describe('category terms copies cleanup (#4968)', () => {
  describe('parseTermsCopyCleanupArgs', () => {
    it('given no flags > then it is a dry run with no target', () => {
      expect(parseTermsCopyCleanupArgs([])).toEqual({
        apply: false,
        confirmTarget: null,
        expectPlan: null,
        restoreRunId: null,
      });
    });

    it('given --apply with a target and a plan > then it applies that plan to that target', () => {
      expect(
        parseTermsCopyCleanupArgs([
          '--apply',
          '--confirm-target=h:27017/db',
          '--expect-plan=abc123',
        ]),
      ).toEqual({
        apply: true,
        confirmTarget: 'h:27017/db',
        expectPlan: 'abc123',
        restoreRunId: null,
      });
    });

    it('given --apply and --dry-run together > then the dry run wins', () => {
      expect(parseTermsCopyCleanupArgs(['--apply', '--dry-run'])).toEqual({
        apply: false,
        confirmTarget: null,
        expectPlan: null,
        restoreRunId: null,
      });
    });

    it('given --restore > then it names the run to undo', () => {
      expect(
        parseTermsCopyCleanupArgs([`--restore=${RUN_ID}`]).restoreRunId,
      ).toBe(RUN_ID);
      expect(parseTermsCopyCleanupArgs(['--restore=']).restoreRunId).toBeNull();
    });
  });

  describe('run ids and the backup collection', () => {
    it('names a run by its UTC start time, safe to paste into a shell', () => {
      expect(termsCopyRunId(NOW)).toBe(RUN_ID);
    });

    it('keeps the backups in their own collection', () => {
      expect(TERMS_COPY_BACKUP_COLLECTION).toBe(
        'offer_terms_copy_backups_4968',
      );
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
    it('given a picked category and a copy of the text the app shows > then it clears the copy', () => {
      expect(plan(row())).toEqual({
        kind: 'clear',
        row: row(),
        categoryId: TRAVEL,
        categoryKey: TRAVEL,
        categoryName: 'Travel',
        via: 'picked',
        match: { locale: 'en', form: 'base' },
        shownText: 'Travel terms',
      });
    });

    it('given the admin copy with the extra terms > then it keeps it: the app would show the category without them (H1)', () => {
      const input = row({ custom_terms: 'Travel terms\n\nTravel extra' });
      expect(plan(input)).toEqual({
        kind: 'keep',
        row: input,
        why: 'renders_differently',
        categoryId: TRAVEL,
        match: { locale: 'en', form: 'base_and_additional' },
        appShows: 'en',
      });
    });

    it('given no pick and a Thai copy of a category the app shows in English > then it keeps it (H1)', () => {
      const input = row({
        policy_category_id: '',
        custom_terms: 'ข้อกำหนดท่องเที่ยว',
        offer_display_tags: { brand_category_label: ' travel ' },
      });
      expect(plan(input)).toEqual({
        kind: 'keep',
        row: input,
        why: 'renders_differently',
        categoryId: TRAVEL,
        match: { locale: 'th', form: 'base' },
        appShows: 'en',
      });
    });

    it('given no pick and an English copy of its own category terms > then it clears the copy', () => {
      const input = row({
        policy_category_id: '',
        offer_display_tags: { brand_category_label: ' travel ' },
      });
      expect(plan(input)).toEqual(
        expect.objectContaining({
          kind: 'clear',
          categoryId: TRAVEL,
          via: 'own_category',
          match: { locale: 'en', form: 'base' },
        }),
      );
    });

    it('given a category with no English text > then a copy of the first language with text is cleared', () => {
      const input = row({
        policy_category_id: THAI_ONLY,
        custom_terms: '  ข้อกำหนดไทย\r\n',
      });
      expect(plan(input)).toEqual(
        expect.objectContaining({
          kind: 'clear',
          categoryId: THAI_ONLY,
          match: { locale: 'th', form: 'base' },
          shownText: 'ข้อกำหนดไทย',
        }),
      );
    });

    it('given a copy of a language the app does not show > then it keeps it (H1)', () => {
      const input = row({
        policy_category_id: THAI_ONLY,
        custom_terms: 'Japanese terms',
      });
      expect(plan(input)).toEqual(
        expect.objectContaining({
          kind: 'keep',
          why: 'renders_differently',
          match: { locale: 'ja', form: 'base' },
          appShows: 'th',
        }),
      );
    });

    it('given a category the app cannot show > then a copy is kept, never cleared (H1)', () => {
      const broken: TermsPolicyRow[] = [
        { category_id: TRAVEL, terms: { translations: { en: 5, th: 'ก' } } },
      ];
      expect(plan(row({ custom_terms: 'ก' }), broken)).toEqual(
        expect.objectContaining({
          kind: 'keep',
          why: 'renders_differently',
          match: { locale: 'th', form: 'base' },
          appShows: null,
        }),
      );
    });

    it('given a pick stored as an ObjectId > then it is read as that category (F7)', () => {
      expect(plan(row({ policy_category_id: new ObjectId(TRAVEL) }))).toEqual(
        expect.objectContaining({
          kind: 'clear',
          categoryId: TRAVEL,
          via: 'picked',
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

  describe('termsCopyPlanDigest', () => {
    it('is a sha256 hex digest that does not depend on the order of the brands', () => {
      expect(defaultPlan()).toMatch(/^[0-9a-f]{64}$/);
      expect(
        termsCopyPlanDigest(
          planTermsCopyCleanup(
            [EDITED, OWN_COPY, PICKED_COPY],
            CATEGORIES,
            POLICIES,
          ),
        ),
      ).toBe(defaultPlan());
    });

    it('ignores kept brands, and moves when a cleared brand or its category text changes', () => {
      const keptEdited = { ...EDITED, custom_terms: 'Mine, edited' };
      expect(
        termsCopyPlanDigest(
          planTermsCopyCleanup(
            [PICKED_COPY, OWN_COPY, keptEdited],
            CATEGORIES,
            POLICIES,
          ),
        ),
      ).toBe(defaultPlan());
      expect(
        termsCopyPlanDigest(
          planTermsCopyCleanup([PICKED_COPY, EDITED], CATEGORIES, POLICIES),
        ),
      ).not.toBe(defaultPlan());
      const editedPolicies: TermsPolicyRow[] = [
        {
          category_id: TRAVEL,
          terms: { translations: { en: 'Travel terms v2' } },
        },
        ...POLICIES.slice(1),
      ];
      expect(
        termsCopyPlanDigest(
          planTermsCopyCleanup(
            [PICKED_COPY, OWN_COPY, EDITED],
            CATEGORIES,
            editedPolicies,
          ),
        ),
      ).not.toBe(defaultPlan());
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

    it('given a pick stored as an ObjectId > then the guard keeps it as stored (F7)', () => {
      const pick = new ObjectId(TRAVEL);
      const decision = plan(row({ policy_category_id: pick }));
      if (decision.kind !== 'clear') throw new Error('expected a clear');
      expect(termsCopyClearUpdate(decision).filter.policy_category_id).toBe(
        pick,
      );
    });
  });

  describe('termsCopyActivityRow', () => {
    it('is the Brand change history row of a terms save, by the script, with the market', () => {
      expect(
        termsCopyActivityRow({
          subject: PICKED_COPY,
          from: 'Travel terms',
          to: '',
          runId: RUN_ID,
          categoryId: TRAVEL,
          now: NOW,
        }),
      ).toEqual({
        occurred_at: NOW,
        actor_type: 'system',
        actor_id: 'script:clear-category-terms-copies',
        actor_label: 'Terms copy cleanup (#4968)',
        action: 'offer.updated',
        entity_type: 'offer',
        entity_id: ID_1,
        summary: 'Changed terms on Agoda: Travel terms → none',
        metadata: {
          market: 'TH',
          scope_kind: 'hq',
          changes: [{ field: 'custom_terms', from: 'Travel terms', to: '' }],
          brand_id: 'brand-1',
          subject_ids: ['brand-1'],
          run_id: RUN_ID,
          script: 'clear-category-terms-copies',
          category_id: TRAVEL,
        },
      });
    });

    it('reads the market from the country list when no ISO codes are stored', () => {
      const activity = termsCopyActivityRow({
        subject: {
          ...PICKED_COPY,
          countries_iso: null,
          countries: 'Thailand, Vietnam',
        },
        from: 'Travel terms',
        to: '',
        runId: RUN_ID,
        categoryId: TRAVEL,
        now: NOW,
      });
      expect(activity.metadata).toEqual(
        expect.objectContaining({ market: ['TH', 'VN'] }),
      );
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
    function run(
      fake: ReturnType<typeof fakeStore>,
      apply: boolean,
      expectPlan: string | null,
      lines: string[] = [],
    ) {
      return runTermsCopyCleanup({
        collections: fake.collections,
        apply,
        expectPlan,
        runId: RUN_ID,
        now: NOW,
        runInTransaction: fake.runInTransaction,
        log: (line) => lines.push(line),
      });
    }

    it('given a dry run > then it reports what it would clear, prints the plan and writes nothing', async () => {
      const fake = fakeStore();
      const lines: string[] = [];

      const report = await run(fake, false, null, lines);

      expect(fake.runInTransaction).not.toHaveBeenCalled();
      expect(fake.updateOne).not.toHaveBeenCalled();
      expect(fake.backupInsert).not.toHaveBeenCalled();
      expect(fake.activityInsert).not.toHaveBeenCalled();
      expect(report).toEqual({
        selected: 3,
        clearPicked: 1,
        clearOwnCategory: 1,
        kept: {
          custom: 0,
          no_category: 0,
          category_not_active: 0,
          no_category_terms: 0,
          renders_differently: 0,
          own_text: 1,
        },
        changedSinceRead: 0,
        applied: false,
        planDigest: defaultPlan(),
      });
      expect(fake.offerFind.mock.calls[0][0]).toEqual(
        TERMS_COPY_CANDIDATE_FILTER,
      );
      expect(fake.offerFind.mock.calls[0][1].projection).toEqual(
        expect.objectContaining({
          brand_id: 1,
          countries: 1,
          countries_iso: 1,
        }),
      );
      expect(fake.categoryFind.mock.calls[0][0]).toEqual({
        $or: [
          { lifecycle_status: 'active' },
          { lifecycle_status: { $exists: false } },
        ],
      });
      const output = lines.join('\n');
      expect(output).toContain(`CLEAR ${ID_1} via=picked`);
      expect(output).toContain(`CLEAR ${ID_2} via=own_category`);
      expect(output).toContain('members_see=same_text');
      expect(output).toContain(`KEEP own_text ${ID_3}`);
      expect(output).toContain(`plan: ${defaultPlan()}`);
      expect(output).toContain(
        'dry run: would clear 2 (picked 1, own category 1); keep 1',
      );
      // The dry run never prints a brand's stored text.
      expect(output).not.toContain('Travel terms');
    });

    it('given apply with the reviewed plan > then each clear is one transaction: backup, activity row, then the guarded write', async () => {
      const fake = fakeStore();
      const lines: string[] = [];

      const report = await run(fake, true, defaultPlan(), lines);

      expect(fake.runInTransaction).toHaveBeenCalledTimes(2);
      expect(fake.policyFindOne).toHaveBeenNthCalledWith(
        1,
        { category_id: TRAVEL },
        { projection: { terms: 1 }, session: undefined },
      );
      expect(fake.updateOne).toHaveBeenCalledTimes(2);
      expect(fake.updateOne).toHaveBeenNthCalledWith(
        1,
        { _id: ID_1, policy_category_id: TRAVEL, custom_terms: 'Travel terms' },
        { $set: { custom_terms: '' } },
        { session: undefined },
      );
      expect(fake.committed.backups).toEqual([
        {
          run_id: RUN_ID,
          offer_object_id: ID_1,
          offer_id: 101,
          offer_name: 'Agoda (TH)',
          offer_name_display: 'Agoda',
          brand_id: 'brand-1',
          countries: 'Thailand',
          countries_iso: ['TH'],
          policy_category_id: TRAVEL,
          custom_terms: 'Travel terms',
          category_id: TRAVEL,
          via: 'picked',
          cleared_at: NOW,
        },
        expect.objectContaining({
          offer_object_id: ID_2,
          policy_category_id: '',
          via: 'own_category',
        }),
      ]);
      expect(fake.committed.activity).toEqual([
        termsCopyActivityRow({
          subject: PICKED_COPY,
          from: 'Travel terms',
          to: '',
          runId: RUN_ID,
          categoryId: TRAVEL,
          now: NOW,
        }),
        expect.objectContaining({ entity_id: ID_2 }),
      ]);
      // Inside each transaction the backup and the activity row come first.
      const firstCall = (mock: jest.Mock) => mock.mock.invocationCallOrder[0];
      expect(firstCall(fake.backupInsert)).toBeLessThan(
        firstCall(fake.updateOne),
      );
      expect(firstCall(fake.activityInsert)).toBeLessThan(
        firstCall(fake.updateOne),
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
      expect(output).toContain(`APPLIED ${ID_1} run=${RUN_ID}`);
      expect(output).toContain('applied: cleared 2 (picked 1, own category 1)');
      expect(output).not.toContain('Travel terms');
    });

    it('given apply with a plan other than the reviewed one > then it refuses before any write', async () => {
      const fake = fakeStore();

      await expect(run(fake, true, 'not-the-reviewed-plan')).rejects.toThrow(
        /not the one the dry run printed/,
      );
      expect(fake.runInTransaction).not.toHaveBeenCalled();
      expect(fake.updateOne).not.toHaveBeenCalled();
    });

    it('given apply with no --expect-plan > then it refuses before any write', async () => {
      const fake = fakeStore();

      await expect(run(fake, true, null)).rejects.toThrow(/--expect-plan=none/);
      expect(fake.runInTransaction).not.toHaveBeenCalled();
    });

    it('given a brand changed since the read > then nothing of it is saved: no backup, no activity row', async () => {
      const fake = fakeStore({ updateResults: [{ modifiedCount: 0 }] });
      const lines: string[] = [];

      const report = await run(fake, true, defaultPlan(), lines);

      expect(report.changedSinceRead).toBe(1);
      expect(report.clearPicked + report.clearOwnCategory).toBe(1);
      expect(fake.committed.backups.map((b) => b.offer_object_id)).toEqual([
        ID_2,
      ]);
      expect(fake.committed.activity.map((a) => a.entity_id)).toEqual([ID_2]);
      expect(lines.join('\n')).toContain(
        `UNCHANGED ${ID_1}: it or its category changed since the read; left as it is, nothing saved`,
      );
    });

    it('given the category terms changed since the read > then that brand is not written and nothing of it is saved', async () => {
      const fake = fakeStore({
        freshPolicies: [
          {
            category_id: TRAVEL,
            terms: { translations: { en: 'Travel terms, edited' } },
          },
        ],
      });

      const report = await run(fake, true, defaultPlan());

      expect(report.changedSinceRead).toBe(1);
      expect(fake.updateOne).toHaveBeenCalledTimes(1);
      expect(fake.updateOne.mock.calls[0][0]).toEqual(
        expect.objectContaining({ _id: ID_2 }),
      );
      expect(fake.committed.backups.map((b) => b.offer_object_id)).toEqual([
        ID_2,
      ]);
    });

    it('given no candidates > then it reads no categories and writes nothing', async () => {
      const fake = fakeStore({ rows: [] });

      const report = await run(fake, true, null);

      expect(report.selected).toBe(0);
      expect(fake.categoryFind).not.toHaveBeenCalled();
      expect(fake.runInTransaction).not.toHaveBeenCalled();
    });
  });

  describe('runTermsCopyRestore', () => {
    const BACKUP: TermsCopyBackupRow = {
      _id: 'backup-1',
      run_id: RUN_ID,
      offer_object_id: ID_1,
      offer_id: 101,
      offer_name: 'Agoda (TH)',
      offer_name_display: 'Agoda',
      brand_id: 'brand-1',
      countries: 'Thailand',
      countries_iso: ['TH'],
      policy_category_id: TRAVEL,
      custom_terms: 'Travel terms',
      category_id: TRAVEL,
      via: 'picked',
      cleared_at: NOW,
    };
    const LATER = new Date('2026-11-06T00:00:00.000Z');
    const RESTORE_RUN = 'tc-20261106T000000000Z';

    function restore(
      fake: ReturnType<typeof fakeStore>,
      apply: boolean,
      lines: string[] = [],
    ) {
      return runTermsCopyRestore({
        collections: fake.collections,
        restoreRunId: RUN_ID,
        apply,
        runId: RESTORE_RUN,
        now: LATER,
        runInTransaction: fake.runInTransaction,
        log: (line) => lines.push(line),
      });
    }

    it('given a dry run > then it lists what it would restore and writes nothing', async () => {
      const fake = fakeStore({ backupRows: [BACKUP] });
      const lines: string[] = [];

      const report = await restore(fake, false, lines);

      expect(fake.backupFind).toHaveBeenCalledWith({
        run_id: RUN_ID,
        restored_at: { $exists: false },
      });
      expect(fake.runInTransaction).not.toHaveBeenCalled();
      expect(report).toEqual({
        selected: 1,
        restored: 0,
        changedSinceClear: 0,
        applied: false,
      });
      const output = lines.join('\n');
      expect(output).toContain(`RESTORE ${ID_1} offer_id=101 text_length=12`);
      expect(output).not.toContain('Travel terms');
    });

    it('given apply > then each text goes back in one transaction, guarded on no text and the same pick, with its activity row', async () => {
      const fake = fakeStore({ backupRows: [BACKUP] });
      const lines: string[] = [];

      const report = await restore(fake, true, lines);

      expect(fake.updateOne).toHaveBeenCalledWith(
        { _id: ID_1, policy_category_id: TRAVEL, custom_terms: '' },
        { $set: { custom_terms: 'Travel terms' } },
        { session: undefined },
      );
      expect(fake.backupUpdate).toHaveBeenCalledWith(
        { _id: 'backup-1', restored_at: { $exists: false } },
        { $set: { restored_at: LATER, restore_run_id: RESTORE_RUN } },
        { session: undefined },
      );
      expect(fake.committed.activity).toEqual([
        termsCopyActivityRow({
          subject: {
            _id: ID_1,
            offer_name: 'Agoda (TH)',
            offer_name_display: 'Agoda',
            brand_id: 'brand-1',
            countries: 'Thailand',
            countries_iso: ['TH'],
          },
          from: '',
          to: 'Travel terms',
          runId: RESTORE_RUN,
          categoryId: TRAVEL,
          now: LATER,
        }),
      ]);
      expect(report).toEqual({
        selected: 1,
        restored: 1,
        changedSinceClear: 0,
        applied: true,
      });
      expect(lines.join('\n')).toContain(`RESTORED ${ID_1} run=${RESTORE_RUN}`);
    });

    it('given a brand edited since the clear > then it is skipped and nothing of it is saved', async () => {
      const fake = fakeStore({
        backupRows: [BACKUP],
        updateResults: [{ modifiedCount: 0 }],
      });
      const lines: string[] = [];

      const report = await restore(fake, true, lines);

      expect(report).toEqual({
        selected: 1,
        restored: 0,
        changedSinceClear: 1,
        applied: true,
      });
      expect(fake.committed.activity).toEqual([]);
      expect(lines.join('\n')).toContain(
        `SKIPPED ${ID_1}: changed since the clear; left as it is`,
      );
    });
  });
});
