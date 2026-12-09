import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { MongoBrandOpsAdapter } from 'src/brand/brand-ops.mongo.adapter';
import { MongoBrandRoutesAdapter } from 'src/brand/brand-routes.mongo.adapter';
import { BrandService } from 'src/brand/brand.service';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import {
  ProgrammeAutoLiveService,
  programmeAutoLiveMode,
} from './programme-auto-live.service';

/**
 * #6398 Part 7c: the catalogue adapter over these stand-in models. Nest sets
 * the Brand model as a property; this spec builds the adapter itself.
 */
function catalogueOver(
  offers: unknown,
  brands: unknown,
): MongoAffiliateCatalogueAdapter {
  const adapter = new MongoAffiliateCatalogueAdapter(
    offers as never,
    {} as never,
  );
  Object.assign(adapter, { brands });
  return adapter;
}

/**
 * #3884 slice 2, dry-run: which waiting Involve programmes the step would take
 * live. Every case builds its own mocks; nothing reaches a database, a partner
 * or the rules record. The fixtures are the ones the slice spec names.
 */

type Row = Record<string, unknown>;

const BRAND_ID = new Types.ObjectId('64b000000000000000000001');
const ENV_KEYS = [
  'PROGRAMME_AUTO_LIVE_ENABLED',
  'R2_PUBLIC_BASE_URL',
  'R2_TRUSTED_EXTRA_ORIGINS',
] as const;

/** A partner feed row, as the Involve list carries it. */
function feedRow(offerId: number, overrides: Row = {}): Row {
  return {
    offer_id: offerId,
    merchant_id: 1,
    description: 'Allowed Promotion Methods: Cashback, Social Media',
    ...overrides,
  };
}

/** A waiting Involve row as the sync leaves it, with every check passing. */
function waitingRow(offerId: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    source: 'involve',
    offer_id: offerId,
    brand_id: BRAND_ID,
    cashback_allowed: true,
    partner_availability: 'available',
    tracking_link: `https://invl.me/aff_m?offer_id=${offerId}`,
    commission_store: 2.8,
    product_type: [],
    ...overrides,
  };
}

function brandRow(overrides: Row = {}): Row {
  return {
    _id: BRAND_ID,
    disabled: false,
    logo: 'https://media.gogocash.co/brands/shop.png',
    ...overrides,
  };
}

function settle<T>(value: T | Error): Promise<T> {
  return value instanceof Error
    ? Promise.reject(value)
    : Promise.resolve(value);
}

/** A Mongoose query stand-in: the builders return it, and exec settles with `result`. */
function queryOf(result: Row[] | Error) {
  const query: {
    select: jest.Mock;
    sort: jest.Mock;
    lean: jest.Mock;
    exec: jest.Mock;
  } = {
    select: jest.fn(),
    sort: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn(() => settle(result)),
  };
  query.select.mockReturnValue(query);
  query.sort.mockReturnValue(query);
  query.lean.mockReturnValue(query);
  return query;
}

type Scenario = {
  rows?: Row[] | Error;
  brands?: Row[];
  history?: unknown;
  rules?: unknown;
};

function setup(scenario: Scenario = {}) {
  const candidates = queryOf(scenario.rows ?? []);
  const brandQuery = queryOf(scenario.brands ?? [brandRow()]);
  const offerModel = {
    find: jest.fn(() => candidates),
    updateOne: jest.fn(),
    updateMany: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    bulkWrite: jest.fn(),
  };
  const brandModel = {
    find: jest.fn(() => brandQuery),
    updateOne: jest.fn(),
  };
  const programmeRules = {
    assertAutoLiveAllowed: jest.fn(() =>
      settle<unknown>(scenario.rules ?? { viaPartnerTerms: true }),
    ),
  };
  const adminActivity = {
    listEntityHistory: jest.fn(() =>
      settle<unknown>(
        scenario.history ?? { rows: [], total: 0, page: 1, limit: 1 },
      ),
    ),
    append: jest.fn(),
    appendRequired: jest.fn(),
  };
  const service = new ProgrammeAutoLiveService(
    catalogueOver(offerModel, brandModel),
    programmeRules as never,
    adminActivity as never,
  );
  return {
    service,
    offerModel,
    brandModel,
    candidates,
    programmeRules,
    adminActivity,
    logSpy: jest
      .spyOn(service['logger'], 'log')
      .mockImplementation(() => undefined),
    errorSpy: jest
      .spyOn(service['logger'], 'error')
      .mockImplementation(() => undefined),
  };
}

function expectNoWrites(s: ReturnType<typeof setup>): void {
  expect(s.offerModel.updateOne).not.toHaveBeenCalled();
  expect(s.offerModel.updateMany).not.toHaveBeenCalled();
  expect(s.offerModel.findOneAndUpdate).not.toHaveBeenCalled();
  expect(s.offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
  expect(s.offerModel.bulkWrite).not.toHaveBeenCalled();
  expect(s.brandModel.updateOne).not.toHaveBeenCalled();
  expect(s.adminActivity.append).not.toHaveBeenCalled();
  expect(s.adminActivity.appendRequired).not.toHaveBeenCalled();
}

const priorEnv = new Map<string, string | undefined>();

beforeEach(() => {
  for (const key of ENV_KEYS) priorEnv.set(key, process.env[key]);
  process.env.PROGRAMME_AUTO_LIVE_ENABLED = 'dry-run';
  process.env.R2_PUBLIC_BASE_URL = 'https://media.gogocash.co';
  delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = priorEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  jest.restoreAllMocks();
});

describe('programmeAutoLiveMode (#3884 slice 2)', () => {
  it.each(['', '0', 'true', ' dry-run ', 'DRY-RUN', 'apply'])(
    'is off for %j',
    (raw) => {
      expect(programmeAutoLiveMode(raw)).toBe('off');
    },
  );

  it('is off when the variable is unset', () => {
    delete process.env.PROGRAMME_AUTO_LIVE_ENABLED;
    expect(programmeAutoLiveMode()).toBe('off');
  });

  it('runs dry-run only for the literal dry-run', () => {
    expect(programmeAutoLiveMode('dry-run')).toBe('dry-run');
  });

  it('runs apply only for the literal 1 (#3884 slice 2b)', () => {
    expect(programmeAutoLiveMode('1')).toBe('apply');
  });
});

describe('ProgrammeAutoLiveService.goLiveApprovedInvolve (#3884 slice 2)', () => {
  it('while the switch is off, reads, writes and logs nothing', async () => {
    delete process.env.PROGRAMME_AUTO_LIVE_ENABLED;
    const s = setup({ rows: [waitingRow(5116)] });

    await expect(
      s.service.goLiveApprovedInvolve([feedRow(5116)]),
    ).resolves.toEqual({
      mode: 'off',
      candidates: 0,
      wouldGoLive: [],
      wentLive: [],
      viaPartnerTerms: [],
      approvalUnchecked: [],
      kept: [],
    });

    expect(s.offerModel.find).not.toHaveBeenCalled();
    expect(s.brandModel.find).not.toHaveBeenCalled();
    expect(s.adminActivity.listEntityHistory).not.toHaveBeenCalled();
    expect(s.programmeRules.assertAutoLiveAllowed).not.toHaveBeenCalled();
    expect(s.logSpy).not.toHaveBeenCalled();
    expect(s.errorSpy).not.toHaveBeenCalled();
    expectNoWrites(s);
  });

  it('a clean row would go live on the partner terms alone, and nothing is written', async () => {
    const row = waitingRow(5116);
    const s = setup({ rows: [row] });

    await expect(
      s.service.goLiveApprovedInvolve([feedRow(5116)]),
    ).resolves.toEqual({
      mode: 'dry-run',
      candidates: 1,
      wouldGoLive: [5116],
      wentLive: [],
      viaPartnerTerms: [5116],
      approvalUnchecked: [5116],
      kept: [],
    });

    expect(s.programmeRules.assertAutoLiveAllowed).toHaveBeenCalledWith(
      row._id,
    );
    expect(s.adminActivity.listEntityHistory).toHaveBeenCalledWith({
      entity_type: 'affiliate_integration',
      entity_id: String(row._id),
      actions: ['brand.integration.attached', 'brand.integration.updated'],
      limit: 1,
    });
    expectNoWrites(s);
  });

  it('does not list a would-go-live row as approval-unchecked when the feed carries Approved and Active', async () => {
    const s = setup({ rows: [waitingRow(5116)] });

    const report = await s.service.goLiveApprovedInvolve([
      feedRow(5116, { application_status: 'Approved', offer_status: 'Active' }),
    ]);

    expect(report.wouldGoLive).toEqual([5116]);
    expect(report.approvalUnchecked).toEqual([]);
  });

  it.each([[{ application_status: 'Approved' }], [{ offer_status: 'Active' }]])(
    'lists a would-go-live row as approval-unchecked when the feed carries only %j',
    async (statuses) => {
      const s = setup({ rows: [waitingRow(5116)] });

      const report = await s.service.goLiveApprovedInvolve([
        feedRow(5116, statuses),
      ]);

      expect(report.wouldGoLive).toEqual([5116]);
      expect(report.approvalUnchecked).toEqual([5116]);
    },
  );

  it('reads only the waiting Involve rows for the feed ids, in _id order', async () => {
    const s = setup({ rows: [] });

    await s.service.goLiveApprovedInvolve([
      feedRow(5116),
      feedRow(5117),
      feedRow(5116),
      { offer_id: 'x' },
      { offer_id: -1 },
    ]);

    expect(s.offerModel.find).toHaveBeenCalledWith({
      source: 'involve',
      sync_mode: 'managed',
      status: 'pending_review',
      disabled: true,
      reviewed_at: null,
      offer_id: { $in: [5116, 5117] },
    });
    expect(s.candidates.sort).toHaveBeenCalledWith({ _id: 1 });
  });

  it('loads each brand once for the candidates', async () => {
    const s = setup({ rows: [waitingRow(5116), waitingRow(5117)] });

    await s.service.goLiveApprovedInvolve([feedRow(5116), feedRow(5117)]);

    expect(s.brandModel.find).toHaveBeenCalledTimes(1);
    expect(s.brandModel.find).toHaveBeenCalledWith({
      _id: { $in: [String(BRAND_ID)] },
    });
  });

  const CONFLICT = (code: string) =>
    new ConflictException({ statusCode: 409, code, message: 'refused' });

  const CASES: Array<[string, Scenario & { feed?: Row; row?: Row }, string]> = [
    [
      'a feed whose application is not Approved',
      { feed: feedRow(5116, { application_status: 'Pending' }) },
      'partner_not_approved',
    ],
    [
      'a feed whose offer is not Active',
      { feed: feedRow(5116, { offer_status: 'Paused' }) },
      'partner_not_approved',
    ],
    [
      'an empty cashback answer',
      { row: waitingRow(5116, { cashback_allowed: null }) },
      'cashback_not_yes',
    ],
    [
      'a cashback answer of No',
      { row: waitingRow(5116, { cashback_allowed: false }) },
      'cashback_not_yes',
    ],
    [
      'terms that do not name cashback',
      { feed: feedRow(5116, { description: 'Earn on every order.' }) },
      'terms_not_clean',
    ],
    [
      'terms that prohibit cashback',
      {
        feed: feedRow(5116, {
          description: 'Prohibited Promotion Methods: Cashback',
        }),
      },
      'terms_not_clean',
    ],
    [
      'a row the partner hides',
      { row: waitingRow(5116, { partner_availability: 'unavailable' }) },
      'partner_hidden',
    ],
    ['no brand', { row: waitingRow(5116, { brand_id: null }) }, 'no_brand'],
    [
      'an unsafe tracking link',
      { row: waitingRow(5116, { tracking_link: 'javascript:alert(1)' }) },
      'link_unsafe',
    ],
    [
      'an AccessTrade link on an Involve row',
      { row: waitingRow(5116, { tracking_link: 'https://atth.me/abc123' }) },
      'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
    ],
    [
      'no member rate',
      { row: waitingRow(5116, { commission_store: 0 }) },
      'MEMBER_RATE_MISSING',
    ],
    ['no brand row found', { brands: [] }, 'brand_missing'],
    [
      'a disabled brand',
      { brands: [brandRow({ disabled: true })] },
      'brand_missing',
    ],
    [
      'a brand with no logo',
      { brands: [brandRow({ logo: '' })] },
      'brand_no_logo',
    ],
    [
      'a brand logo that is not on a GoGo origin',
      { brands: [brandRow({ logo: 'https://img.involve.asia/x.png' })] },
      'brand_no_logo',
    ],
    [
      'a person decision on the row',
      { history: { rows: [{}], total: 1, page: 1, limit: 1 } },
      'person_decided',
    ],
    [
      'a history read that fails',
      { history: new Error('db down') },
      'person_check_failed',
    ],
    [
      'a rules record that is missing',
      { rules: CONFLICT('PROGRAMME_RULES_MISSING') },
      'PROGRAMME_RULES_MISSING',
    ],
    [
      'a rules record that prohibits cashback',
      { rules: CONFLICT('PROGRAMME_RULES_PROHIBIT_CASHBACK') },
      'PROGRAMME_RULES_PROHIBIT_CASHBACK',
    ],
    [
      'a rules read that fails',
      { rules: new Error('db down') },
      'PROGRAMME_RULES_UNREADABLE',
    ],
  ];

  it.each(CASES)('keeps the row for %s', async (_label, scenario, why) => {
    const s = setup({
      rows: [scenario.row ?? waitingRow(5116)],
      brands: scenario.brands,
      history: scenario.history,
      rules: scenario.rules,
    });

    const report = await s.service.goLiveApprovedInvolve([
      scenario.feed ?? feedRow(5116),
    ]);

    expect(report.wouldGoLive).toEqual([]);
    expect(report.kept).toEqual([{ offerId: 5116, why }]);
    expectNoWrites(s);
  });

  it('calls neither history nor rules for a row that fails an earlier check', async () => {
    const s = setup({ rows: [waitingRow(5116, { cashback_allowed: false })] });

    await s.service.goLiveApprovedInvolve([feedRow(5116)]);

    expect(s.adminActivity.listEntityHistory).not.toHaveBeenCalled();
    expect(s.programmeRules.assertAutoLiveAllowed).not.toHaveBeenCalled();
  });

  it('does not ask the rules gate about a row with a person decision', async () => {
    const s = setup({
      rows: [waitingRow(5116)],
      history: { rows: [{}], total: 1, page: 1, limit: 1 },
    });

    await s.service.goLiveApprovedInvolve([feedRow(5116)]);

    expect(s.programmeRules.assertAutoLiveAllowed).not.toHaveBeenCalled();
  });

  it('keeps a row the feed does not list as not approved', async () => {
    const s = setup({ rows: [waitingRow(5116)] });

    const report = await s.service.goLiveApprovedInvolve([feedRow(5117)]);

    expect(report.kept).toEqual([
      { offerId: 5116, why: 'partner_not_approved' },
    ]);
  });

  it('takes at most 20 live in one run and keeps the rest as run_cap', async () => {
    const ids = Array.from({ length: 22 }, (_, index) => 6001 + index);
    const s = setup({ rows: ids.map((id) => waitingRow(id)) });

    const report = await s.service.goLiveApprovedInvolve(
      ids.map((id) => feedRow(id)),
    );

    expect(report.wouldGoLive).toEqual(ids.slice(0, 20));
    expect(report.viaPartnerTerms).toEqual(ids.slice(0, 20));
    expect(report.kept).toEqual([
      { offerId: 6021, why: 'run_cap' },
      { offerId: 6022, why: 'run_cap' },
    ]);
  });

  it('does not count an operator record as a pass on the partner terms', async () => {
    const s = setup({
      rows: [waitingRow(5116)],
      rules: { viaPartnerTerms: false },
    });

    const report = await s.service.goLiveApprovedInvolve([feedRow(5116)]);

    expect(report.wouldGoLive).toEqual([5116]);
    expect(report.viaPartnerTerms).toEqual([]);
  });

  it('logs counts and offer ids only, as one summary and one id line', async () => {
    const s = setup({
      rows: [
        waitingRow(5116),
        waitingRow(5117, { brand_id: null }),
        waitingRow(5118, { commission_store: 0 }),
      ],
    });

    await s.service.goLiveApprovedInvolve([
      feedRow(5116),
      feedRow(5117),
      feedRow(5118),
    ]);

    expect(s.logSpy).toHaveBeenCalledTimes(2);
    expect(s.logSpy).toHaveBeenNthCalledWith(
      1,
      'Programme auto-live (involve, dry-run): candidates=3 would_go_live=1 via_partner_terms=1 approval_unchecked=1 kept=2 (no_brand=1 MEMBER_RATE_MISSING=1)',
    );
    expect(s.logSpy).toHaveBeenNthCalledWith(
      2,
      'Programme auto-live (involve, dry-run) offer ids: would_go_live=[5116] via_partner_terms=[5116] no_brand=[5117] MEMBER_RATE_MISSING=[5118]',
    );
    expect(s.errorSpy).not.toHaveBeenCalled();
  });

  it('when the read fails, resolves with no candidates, logs the error, and logs no summary', async () => {
    const s = setup({ rows: new Error('db down') });

    await expect(
      s.service.goLiveApprovedInvolve([feedRow(5116)]),
    ).resolves.toMatchObject({ candidates: 0, wouldGoLive: [], wentLive: [] });

    expect(s.errorSpy).toHaveBeenCalledWith(
      'Programme auto-live failed: db down',
    );
    expect(s.logSpy).not.toHaveBeenCalled();
  });
});

describe('ProgrammeAutoLiveService.apply (#3884 slice 2b)', () => {
  it('with PROGRAMME_AUTO_LIVE_ENABLED=1, takes a clean waiting row live and audits it', async () => {
    process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
    const row = waitingRow(5116);
    const s = setup({ rows: [row] });
    s.offerModel.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });

    await expect(
      s.service.goLiveApprovedInvolve([
        feedRow(5116, {
          application_status: 'Approved',
          offer_status: 'Active',
        }),
      ]),
    ).resolves.toEqual({
      mode: 'apply',
      candidates: 1,
      wouldGoLive: [],
      wentLive: [5116],
      viaPartnerTerms: [5116],
      approvalUnchecked: [],
      kept: [],
    });

    expect(s.offerModel.updateOne).toHaveBeenCalledWith(
      {
        _id: row._id,
        source: 'involve',
        sync_mode: 'managed',
        status: 'pending_review',
        disabled: true,
        reviewed_at: null,
      },
      { $set: { status: 'approved', disabled: false } },
    );
    expect(s.adminActivity.append).toHaveBeenCalledWith({
      actor_type: 'system',
      actor_id: 'programme-auto-live:involve',
      actor_label: 'Programme auto-live',
      action: 'programme.auto_live.applied',
      entity_type: 'offer',
      entity_id: String(row._id),
      summary: 'Took waiting programme live after partner approval',
      metadata: {
        offer_id: 5116,
        via_partner_terms: true,
        approval_unchecked: false,
      },
    });
    expect(s.logSpy).toHaveBeenCalledWith(
      expect.stringContaining('Programme auto-live (involve, apply):'),
    );
  });

  it('keeps a row that changed meanwhile and does not audit it', async () => {
    process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
    const row = waitingRow(5116);
    const s = setup({ rows: [row] });
    s.offerModel.updateOne.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
    });

    const report = await s.service.goLiveApprovedInvolve([
      feedRow(5116, {
        application_status: 'Approved',
        offer_status: 'Active',
      }),
    ]);

    expect(report.wentLive).toEqual([]);
    expect(report.kept).toEqual([{ offerId: 5116, why: 'changed_meanwhile' }]);
    expect(s.adminActivity.append).not.toHaveBeenCalled();
  });

  it('keeps a row whose write throws as write_failed', async () => {
    process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
    const row = waitingRow(5116);
    const s = setup({ rows: [row] });
    s.offerModel.updateOne.mockRejectedValue(new Error('mongo down'));

    const report = await s.service.goLiveApprovedInvolve([
      feedRow(5116, {
        application_status: 'Approved',
        offer_status: 'Active',
      }),
    ]);

    expect(report.wentLive).toEqual([]);
    expect(report.kept).toEqual([{ offerId: 5116, why: 'write_failed' }]);
    expect(s.adminActivity.append).not.toHaveBeenCalled();
  });

  it('still writes nothing in dry-run even when updateOne would succeed', async () => {
    process.env.PROGRAMME_AUTO_LIVE_ENABLED = 'dry-run';
    const s = setup({ rows: [waitingRow(5116)] });
    s.offerModel.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });

    const report = await s.service.goLiveApprovedInvolve([feedRow(5116)]);

    expect(report.mode).toBe('dry-run');
    expect(report.wouldGoLive).toEqual([5116]);
    expect(report.wentLive).toEqual([]);
    expectNoWrites(s);
  });
});

describe('person_decided on the audit rows a person writes (#3884 slice 2, review r1)', () => {
  /** Mongo-style matching for the filters listEntityHistory sends. */
  function matches(row: Row, filter: Row): boolean {
    return Object.entries(filter).every(([key, want]) => {
      const have = row[key];
      if (want && typeof want === 'object' && !Array.isArray(want)) {
        const op = want as Row;
        if ('$in' in op) return (op.$in as unknown[]).includes(have);
        if ('$ne' in op) return have !== op.$ne;
      }
      return have === want;
    });
  }

  /** An activity collection: create keeps the row, and the reads filter what was kept. */
  function activityCollection() {
    const rows: Row[] = [];
    const cursor = (result: Row[]) => {
      const chain = {
        sort: () => chain,
        skip: () => chain,
        limit: () => chain,
        lean: () => chain,
        exec: async () => result,
      };
      return chain;
    };
    return {
      create: jest.fn(async (doc: Row) => {
        rows.push(doc);
        return doc;
      }),
      find: jest.fn((filter: Row) =>
        cursor(rows.filter((row) => matches(row, filter))),
      ),
      countDocuments: jest.fn((filter: Row) => ({
        exec: async () => rows.filter((row) => matches(row, filter)).length,
      })),
    };
  }

  it('keeps a row a person took down through the real integration PATCH, read through the real audit trail', async () => {
    const activity = activityCollection();
    const adminActivity = new AdminActivityService(
      new MongoAdminActivityAdapter(activity as never),
    );
    const id = new Types.ObjectId();
    const live = {
      _id: id,
      source: 'involve',
      sync_mode: 'managed',
      offer_id: 5116,
      brand_id: BRAND_ID,
      status: 'approved',
      disabled: false,
      cashback_allowed: true,
      partner_availability: 'available',
      tracking_link: 'https://invl.me/aff_m?offer_id=5116',
      commission_store: 2.8,
      product_type: [],
    };
    const takenDown = { ...live, status: 'pending_review', disabled: true };
    const brand = brandRow({ brand_name: 'Shop' });
    const lean = <T>(value: T) => {
      const q = { select: () => q, lean: () => Promise.resolve(value) };
      return q;
    };
    const offerModel = {
      findOne: jest.fn(() => lean(live)),
      findOneAndUpdate: jest.fn(async () => takenDown),
    };
    // The real BrandService.updateIntegration on a stub instance. Its go-live
    // read goes through the routes port (#6464 Part 11), and its brand read
    // and save too (#6464 Part 13), here the real Mongo adapter over the
    // same brand and offer model stubs the PATCH used before the move.
    const brandModel = { findById: jest.fn(() => lean(brand)) };
    const brands = Object.assign(Object.create(BrandService.prototype), {
      brandModel,
      offerModel,
      brandRoutes: new MongoBrandRoutesAdapter(
        {} as never,
        brandModel as never,
        offerModel as never,
      ),
      brandOps: new MongoBrandOpsAdapter(
        brandModel as never,
        offerModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
      adminActivity,
      programmeRules: { assertGoLiveAllowed: jest.fn() },
    }) as BrandService;
    await brands.updateIntegration(
      String(BRAND_ID),
      String(id),
      { approved: false, enabled: false } as never,
      { id: 'admin-1', label: 'Admin One' },
    );
    // The go-live state was read for this brand's own program, by both keys.
    expect(offerModel.findOne).toHaveBeenCalledWith({
      _id: id,
      brand_id: BRAND_ID,
    });
    expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(activity.create).toHaveBeenCalledTimes(1);

    const service = new ProgrammeAutoLiveService(
      catalogueOver(
        { find: jest.fn(() => queryOf([takenDown])) },
        { find: jest.fn(() => queryOf([brand])) },
      ),
      {
        assertAutoLiveAllowed: jest.fn(() => settle({ viaPartnerTerms: true })),
      } as never,
      adminActivity,
    );
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);

    const report = await service.goLiveApprovedInvolve([feedRow(5116)]);

    expect(report.kept).toEqual([{ offerId: 5116, why: 'person_decided' }]);
    expect(report.wouldGoLive).toEqual([]);
  });
});
