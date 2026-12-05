import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { probeInvolveTrackingHop } from 'src/involve/involve-tracking-hop';
import { probeOptimiseTrackingHop } from 'src/optimise/optimise-tracking-hop';
import {
  programmeRulesAutoReturnGate,
  programmeRulesConflict,
  programmeRulesGoLiveBlock,
  type OperatorRules,
  type PartnerTermsReading,
  type ProgrammeRulesState,
} from 'src/programme-rules/programme-rules.policy';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import {
  AUTO_RETURN_MAX_PER_RUN,
  CatalogueAutoReturnService,
  isCatalogueAutoReturnEnabled,
} from './catalogue-auto-return.service';

jest.mock('src/involve/involve-tracking-hop', () => ({
  ...jest.requireActual('src/involve/involve-tracking-hop'),
  probeInvolveTrackingHop: jest.fn(),
}));
jest.mock('src/optimise/optimise-tracking-hop', () => ({
  ...jest.requireActual('src/optimise/optimise-tracking-hop'),
  probeOptimiseTrackingHop: jest.fn(),
}));
const probe = probeInvolveTrackingHop as jest.Mock;
const optimiseProbe = probeOptimiseTrackingHop as jest.Mock;

const merchantHop = {
  class: 'merchant',
  status: 302,
  host: 'www.shop.example',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};
const pausedHop = { ...merchantHop, class: 'paused_interstitial', status: 200 };

const now = new Date('2026-10-21T22:00:00.000Z');

type Row = Record<string, unknown>;

function hiddenRow(overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    source: 'involve',
    offer_id: 3317,
    offer_name: 'Double A Thailand',
    tracking_link: 'https://invl.me/aff_m?offer_id=102163',
    commission_store: '2.8%',
    partner_hidden_reason: 'partner_dropped',
    ...overrides,
  };
}

/** A rules record that allows cashback: the state a live programme usually has. */
const OPERATOR_ALLOWS: OperatorRules = {
  sequence: 1,
  cashback: 'allowed',
  allowed_methods: ['cashback'],
  prohibited_methods: [],
  source_url: 'https://app.involve.asia/publisher/offers/3317',
  checked_on: new Date('2026-10-20T00:00:00Z'),
  recorded_at: new Date('2026-10-20T03:00:00Z'),
  recorded_by_label: 'ops',
  note: null,
  against_terms_hash: null,
};
const ALLOWED: ProgrammeRulesState = {
  operator: OPERATOR_ALLOWS,
  partnerTerms: null,
};
const NO_RULES: ProgrammeRulesState = { operator: null, partnerTerms: null };
const PROHIBITING_TERMS: PartnerTermsReading = {
  from: 'sync',
  terms_hash: 'a'.repeat(64),
  cashback: 'prohibited',
  allowed_methods: [],
  prohibited_methods: ['cashback'],
  parse_status: 'parsed',
  seen_at: now,
  sequence: 1,
};

/** Enough of a Mongoose query for the one re-read the auto-return makes. */
function chainOf(doc: Row | null) {
  const q = {
    select: jest.fn(() => q),
    lean: jest.fn(() => q),
    exec: jest.fn().mockResolvedValue(doc),
  };
  return q;
}

/**
 * `rules` is the programme-rules state both gates read. The strict gate is the
 * one the auto-return used before #4108 N1; the was-live gate applies the
 * tolerance from the policy, as the real service does.
 */
function setup(
  rows: Row[],
  options: {
    rulesError?: unknown;
    rules?: ProgrammeRulesState;
    /** What the re-read after a write that threw finds (#4108 N4). */
    landed?: Row | null;
  } = {},
) {
  const query = {
    select: jest.fn(() => query),
    sort: jest.fn(() => query),
    limit: jest.fn(() => query),
    lean: jest.fn(() => query),
    exec: jest.fn().mockResolvedValue(rows),
  };
  const offerModel = {
    find: jest.fn(() => query),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    findOne: jest.fn(() => chainOf(options.landed ?? null)),
  };
  const state = options.rules ?? ALLOWED;
  const programmeRules = {
    assertGoLiveAllowed: jest.fn(() => {
      if (options.rulesError) return Promise.reject(options.rulesError);
      const block = programmeRulesGoLiveBlock(state);
      return block
        ? Promise.reject(programmeRulesConflict(block))
        : Promise.resolve();
    }),
    assertAutoReturnGoLiveAllowed: jest.fn((_id: unknown, wasLive: boolean) => {
      if (options.rulesError) return Promise.reject(options.rulesError);
      const gate = programmeRulesAutoReturnGate(state, wasLive);
      return gate.block
        ? Promise.reject(programmeRulesConflict(gate.block))
        : Promise.resolve({ unreviewed: gate.toleratedMissing });
    }),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const opsAlerts = { dispatch: jest.fn().mockResolvedValue({}) };
  const service = new CatalogueAutoReturnService(
    new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
    programmeRules as never,
    adminActivity as never,
    opsAlerts as never,
  );
  return {
    service,
    offerModel,
    query,
    programmeRules,
    adminActivity,
    opsAlerts,
  };
}

const feed = [{ offer_id: 3317 }, { offer_id: 'bad' }];

/** The write that shows a programme again, if any. */
function returnWrites(offerModel: { updateOne: jest.Mock }) {
  return offerModel.updateOne.mock.calls.filter(
    (call: unknown[]) =>
      (call[1] as { $set?: { partner_availability?: string } })?.$set
        ?.partner_availability === 'available',
  );
}

describe('#3112 S2 CatalogueAutoReturnService', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    probe.mockReset();
    probe.mockResolvedValue(merchantHop);
    optimiseProbe.mockReset();
    optimiseProbe.mockResolvedValue(merchantHop);
    delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
    delete process.env.CATALOGUE_AUTO_RETURN_ENABLED;
    delete process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED;
  });
  afterEach(() => {
    process.env = { ...OLD };
    jest.clearAllMocks();
  });

  it('is off unless the switch is exactly 1', () => {
    expect(isCatalogueAutoReturnEnabled(undefined)).toBe(false);
    expect(isCatalogueAutoReturnEnabled('true')).toBe(false);
    expect(isCatalogueAutoReturnEnabled(' 1 ')).toBe(false);
    expect(isCatalogueAutoReturnEnabled('1')).toBe(true);
  });

  // The mint circuit's hide (#4108) comes back only while its circuit is not
  // open: 0 failures (a half-open mint succeeded) and a missing count are closed;
  // 10+ failures are half-open once the last failure is 6 h or more before `now`
  // (the cutoff is inclusive), so a 10+ failure row under 6 h old matches no clause.
  it('only looks at live, hidden programmes listed in this feed, with a saved reason the auto-return can answer and a mint circuit that is not open', async () => {
    const { service, offerModel, query } = setup([]);

    await service.returnRelistedInvolve(feed, now);

    expect(offerModel.find).toHaveBeenCalledWith({
      source: { $in: ['involve', null] },
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      cashback_allowed: { $ne: false },
      partner_availability: 'unavailable',
      tracking_link: { $type: 'string' },
      $and: [
        {
          $or: [
            { offer_id: { $in: [3317] } },
            { provider_offer_id: { $in: [3317] } },
          ],
        },
        {
          partner_hidden_reason: {
            $in: ['partner_dropped', 'link_paused', 'mint_failures'],
          },
        },
        {
          $or: [
            { consecutive_mint_failures: { $lt: 10 } },
            { consecutive_mint_failures: null },
            {
              mint_circuit_last_failure_at: {
                $lte: new Date('2026-10-21T16:00:00.000Z'),
              },
            },
          ],
        },
      ],
    });
    expect(query.limit).toHaveBeenCalledWith(AUTO_RETURN_MAX_PER_RUN);
  });

  // #4108: the candidates are read oldest hop probe first, before the limit, so
  // rows kept every run cannot starve the rest. Missing values sort first.
  it('sorts the candidates on the last hop probe, oldest and missing first, before the limit (#4108)', async () => {
    const { service, query } = setup([]);

    await service.returnRelistedInvolve(feed, now);

    expect(query.sort).toHaveBeenCalledWith({
      tracking_hop_probed_at: 1,
      _id: 1,
    });
    expect(query.sort.mock.invocationCallOrder[0]).toBeLessThan(
      query.limit.mock.invocationCallOrder[0],
    );
  });

  it.each([
    [
      '0 failures (a half-open mint succeeded)',
      { consecutive_mint_failures: 0 },
    ],
    [
      '10 failures, the last 6 h before now',
      {
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date('2026-10-21T16:00:00.000Z'),
      },
    ],
  ])(
    'brings back a mint_failures programme with %s when its link opens the shop, and audits it under its reason (#4108)',
    async (_label, overrides) => {
      process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
      const row = hiddenRow({
        partner_hidden_reason: 'mint_failures',
        ...overrides,
      });
      const { service, offerModel, adminActivity } = setup([row]);

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.returned).toEqual([String(row._id)]);
      expect(returnWrites(offerModel)).toHaveLength(1);
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'catalogue.brand_returned',
          entity_id: String(row._id),
          metadata: expect.objectContaining({ reason: 'mint_failures' }),
        }),
      );
    },
  );

  // The write re-checks the circuit: a failure during the probe re-opens it, and
  // the row must stay hidden rather than come back with an open circuit.
  it('writes a mint_failures return only while its circuit is still not open (#4108)', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow({
      partner_hidden_reason: 'mint_failures',
      consecutive_mint_failures: 10,
      mint_circuit_last_failure_at: new Date('2026-10-21T16:00:00.000Z'),
    });
    const { service, offerModel } = setup([row]);

    await service.returnRelistedInvolve(feed, now);

    const writes = returnWrites(offerModel);
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toEqual(
      expect.objectContaining({
        partner_hidden_reason: 'mint_failures',
        $and: [
          {
            $or: [
              { consecutive_mint_failures: { $lt: 10 } },
              { consecutive_mint_failures: null },
              {
                mint_circuit_last_failure_at: {
                  $lte: new Date('2026-10-21T16:00:00.000Z'),
                },
              },
            ],
          },
        ],
      }),
    );
  });

  // #4108 L10: every saved reason waits for its mint circuit, at selection and at
  // write, not only the mint_failures reason.
  it.each(['partner_dropped', 'link_paused'])(
    'writes a %s return only while its mint circuit is still not open (#4108)',
    async (reason) => {
      process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
      const row = hiddenRow({ partner_hidden_reason: reason });
      const { service, offerModel } = setup([row]);

      await service.returnRelistedInvolve(feed, now);

      const writes = returnWrites(offerModel);
      expect(writes).toHaveLength(1);
      expect(writes[0][0]).toEqual(
        expect.objectContaining({
          partner_hidden_reason: reason,
          $and: [
            {
              $or: [
                { consecutive_mint_failures: { $lt: 10 } },
                { consecutive_mint_failures: null },
                {
                  mint_circuit_last_failure_at: {
                    $lte: new Date('2026-10-21T16:00:00.000Z'),
                  },
                },
              ],
            },
          ],
        }),
      );
    },
  );

  // #4108 L6 and L10: the circuit is checked again in memory after selection, so
  // an open circuit is kept whatever the saved reason. Nothing is probed or written.
  it.each(['mint_failures', 'partner_dropped', 'link_paused'])(
    'keeps a %s programme whose mint circuit is open as circuit_open, without probing or writing it (#4108)',
    async (reason) => {
      process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
      const row = hiddenRow({
        partner_hidden_reason: reason,
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date('2026-10-21T21:00:00.000Z'),
      });
      const { service, offerModel, adminActivity, opsAlerts } = setup([row]);

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.kept).toEqual([
        { offerId: String(row._id), why: 'circuit_open' },
      ]);
      expect(report.returned).toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(adminActivity.append).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    },
  );

  it('reads nothing when the feed has no usable ids', async () => {
    const { service, offerModel } = setup([hiddenRow()]);

    await service.returnRelistedInvolve([{ offer_id: 0 }], now);

    expect(offerModel.find).not.toHaveBeenCalled();
  });

  it('is report-only while the switch is off: it checks and writes nothing', async () => {
    const row = hiddenRow();
    const { service, offerModel, adminActivity, opsAlerts } = setup([row]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report).toEqual(
      expect.objectContaining({
        enabled: false,
        candidates: 1,
        returned: [],
        wouldReturn: [String(row._id)],
      }),
    );
    expect(probe).toHaveBeenCalledWith(row.tracking_link);
    expect(offerModel.updateOne).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  // The runbook says "when off: nothing is written". The go-live stamp is the one
  // write a kept row gets, so this row must get no write at all while off.
  it('keeps a row that fails a go-live check without writing anything while the switch is off', async () => {
    const row = hiddenRow({ cashback_allowed: null });
    const { service, offerModel } = setup([row]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept).toEqual([
      { offerId: String(row._id), why: 'CASHBACK_ALLOWED_UNANSWERED' },
    ]);
    expect(offerModel.updateOne).not.toHaveBeenCalled();
  });

  it('brings a listed programme back when its link opens the shop, clears the reason and audits it', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow();
    const { service, offerModel, adminActivity, opsAlerts } = setup([row]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.returned).toEqual([String(row._id)]);
    const writes = returnWrites(offerModel);
    expect(writes).toHaveLength(1);
    // Guarded: only a row still hidden for the same reason, still on and
    // approved, is changed.
    expect(writes[0][0]).toEqual(
      expect.objectContaining({
        _id: row._id,
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: 'unavailable',
        partner_hidden_reason: 'partner_dropped',
      }),
    );
    expect(writes[0][1].$set).toEqual(
      expect.objectContaining({
        partner_availability: 'available',
        partner_hidden_reason: null,
        partner_hidden_at: null,
        partner_hidden_by_type: null,
        tracking_hop_class: 'merchant',
        tracking_liveness_applied_by_type: 'system',
        tracking_liveness_applied_by_id: 'catalogue-auto-return:involve',
      }),
    );
    // Rates, payouts and the admin's switches are never written.
    for (const field of [
      'disabled',
      'status',
      'commissions',
      'commission_store',
      'max_cap',
    ]) {
      expect(writes[0][1].$set).not.toHaveProperty(field);
    }
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'system',
        action: 'catalogue.brand_returned',
        entity_id: String(row._id),
        metadata: expect.objectContaining({ reason: 'partner_dropped' }),
      }),
    );
    // The returned email is behind its own switch.
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('sends the returned email when the email switch is on', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const { service, opsAlerts } = setup([
      hiddenRow({ offer_name_display: 'Double A' }),
    ]);

    await service.returnRelistedInvolve(feed, now);

    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_brands_returned',
        batchSize: 1,
        vars: expect.objectContaining({ count: '1', items: 'Double A' }),
      }),
    );
  });

  it('keeps it hidden when its link still does not reach the shop', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    probe.mockResolvedValue(pausedHop);
    const row = hiddenRow({ partner_hidden_reason: 'link_paused' });
    const { service, offerModel } = setup([row]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept).toEqual([
      { offerId: String(row._id), why: 'link_not_shop' },
    ]);
    expect(returnWrites(offerModel)).toHaveLength(0);
    // The probe result is still saved, as every probe's is.
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      { _id: row._id },
      {
        $set: expect.objectContaining({
          tracking_hop_class: 'paused_interstitial',
        }),
      },
    );
  });

  it('never returns anything while link checks are switched off', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
    const { service, offerModel } = setup([hiddenRow()]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept[0].why).toBe('link_check_off');
    expect(probe).not.toHaveBeenCalled();
    expect(offerModel.updateOne).not.toHaveBeenCalled();
  });

  it.each([
    [
      'an unanswered "Partner allows cashback" (#3737)',
      { cashback_allowed: null },
      'CASHBACK_ALLOWED_UNANSWERED',
    ],
    [
      'no member rate (#3810)',
      { commission_store: '0' },
      'MEMBER_RATE_MISSING',
    ],
  ])('keeps it hidden with %s', async (_label, overrides, code) => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow(overrides);
    const { service, offerModel } = setup([row]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept[0].why).toBe(code);
    expect(returnWrites(offerModel)).toHaveLength(0);
    // The probe ran, so its result and time are saved: a row the go-live
    // checks keep every run moves behind the rest of the sorted list (#4108).
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      { _id: row._id },
      { $set: expect.objectContaining({ tracking_hop_probed_at: now }) },
    );
  });

  it('keeps it hidden when the programme rules gate refuses (#3829)', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const { service, offerModel } = setup([hiddenRow()], {
      rulesError: new ConflictException({
        statusCode: 409,
        code: 'PROGRAMME_RULES_MISSING',
      }),
    });

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept[0].why).toBe('PROGRAMME_RULES_MISSING');
    expect(returnWrites(offerModel)).toHaveLength(0);
  });

  it('keeps it hidden when the rules cannot be read', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const { service, offerModel } = setup([hiddenRow()], {
      rulesError: new Error('mongo down'),
    });

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept[0].why).toBe('PROGRAMME_RULES_UNREADABLE');
    expect(returnWrites(offerModel)).toHaveLength(0);
  });

  it('a legacy row with no cashback answer at all counts as allowed, as it does for serving', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow();
    delete row.cashback_allowed;
    const { service } = setup([row]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.returned).toEqual([String(row._id)]);
  });

  it('reports a row that changed meanwhile and does not audit it', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const { service, offerModel, adminActivity } = setup([hiddenRow()]);
    offerModel.updateOne.mockResolvedValue({ matchedCount: 0 });

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.returned).toEqual([]);
    expect(report.kept[0].why).toBe('changed_meanwhile');
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  // #4108 L4: one failed write must not abort the run. The row is kept as
  // write_failed, and the returns already written are still audited and emailed.
  it('given one return write fails > then that row is kept as write_failed and the other return is still audited and emailed', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const failing = hiddenRow({ offer_id: 3317, offer_name: 'Failing Shop' });
    const passing = hiddenRow({ offer_id: 3318, offer_name: 'Passing Shop' });
    const { service, offerModel, adminActivity, opsAlerts } = setup([
      failing,
      passing,
    ]);
    offerModel.updateOne.mockImplementation((filter: { _id: unknown }) =>
      String(filter._id) === String(failing._id)
        ? Promise.reject(new Error('write timed out'))
        : Promise.resolve({ matchedCount: 1 }),
    );

    const report = await service.returnRelistedInvolve(
      [{ offer_id: 3317 }, { offer_id: 3318 }],
      now,
    );

    expect(report.kept).toEqual([
      { offerId: String(failing._id), why: 'write_failed' },
    ]);
    expect(report.returned).toEqual([String(passing._id)]);
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'catalogue.brand_returned',
        entity_id: String(passing._id),
      }),
    );
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_brands_returned',
        batchSize: 1,
      }),
    );
  });

  it('given a link-check save fails > then that row is kept as write_failed, not under its link reason, and the rest of the run goes on', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    probe.mockImplementation(async (url: string) =>
      url.includes('paused') ? pausedHop : merchantHop,
    );
    const paused = hiddenRow({
      offer_id: 3317,
      tracking_link: 'https://invl.me/paused',
      partner_hidden_reason: 'link_paused',
    });
    const shop = hiddenRow({
      offer_id: 3318,
      tracking_link: 'https://invl.me/shop',
    });
    const { service, offerModel } = setup([paused, shop]);
    offerModel.updateOne.mockImplementation((filter: { _id: unknown }) =>
      String(filter._id) === String(paused._id)
        ? Promise.reject(new Error('write timed out'))
        : Promise.resolve({ matchedCount: 1 }),
    );

    const report = await service.returnRelistedInvolve(
      [{ offer_id: 3317 }, { offer_id: 3318 }],
      now,
    );

    expect(report.kept).toEqual([
      { offerId: String(paused._id), why: 'write_failed' },
    ]);
    expect(report.returned).toEqual([String(shop._id)]);
  });

  // #3808: a row that is not an AccessTrade programme cannot carry the member tag,
  // so an AccessTrade link it stores keeps it hidden, and nothing is written.
  it('keeps a non-AccessTrade row that stores an AccessTrade link hidden, with that reason, without probing or writing it (#3808)', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow({ tracking_link: 'https://atth.me/x' });
    const { service, offerModel, programmeRules } = setup([row]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept).toEqual([
      { offerId: String(row._id), why: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE' },
    ]);
    expect(report.returned).toEqual([]);
    expect(offerModel.updateOne).not.toHaveBeenCalled();
    expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  it('does not keep an AccessTrade programme for that reason (#3808)', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow({
      source: 'accesstrade',
      tracking_link: 'https://atth.me/x',
    });
    const { service, offerModel } = setup([row]);

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept).toEqual([]);
    expect(report.returned).toEqual([String(row._id)]);
    expect(returnWrites(offerModel)).toHaveLength(1);
  });

  // #4108 N1 (founder decision, 27 Oct): a programme that was customer-live before
  // its automatic hide skips only the missing rules record and the unanswered
  // cashback question. Any refusal the data gives still keeps it hidden, and a
  // programme that was not live keeps every check.
  describe('#4108 N1 was-live tolerance', () => {
    beforeEach(() => {
      process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    });

    it('returns a was-live programme with no rules record and no cashback answer, audited unreviewed', async () => {
      const row = hiddenRow({
        partner_hidden_was_live: true,
        cashback_allowed: null,
      });
      const { service, offerModel, adminActivity } = setup([row], {
        rules: NO_RULES,
      });

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.kept).toEqual([]);
      expect(report.returned).toEqual([String(row._id)]);
      expect(returnWrites(offerModel)).toHaveLength(1);
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'catalogue.brand_returned',
          entity_id: String(row._id),
          metadata: expect.objectContaining({
            reason: 'partner_dropped',
            unreviewed: true,
          }),
        }),
      );
    });

    it('returns a was-live programme with no rules record when its cashback answer is in, audited unreviewed', async () => {
      const row = hiddenRow({ partner_hidden_was_live: true });
      const { service, offerModel, adminActivity } = setup([row], {
        rules: NO_RULES,
      });

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.returned).toEqual([String(row._id)]);
      expect(returnWrites(offerModel)).toHaveLength(1);
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ unreviewed: true }),
        }),
      );
    });

    it('audits a return that needed no tolerance as not unreviewed', async () => {
      const row = hiddenRow({ partner_hidden_was_live: true });
      const { service, adminActivity } = setup([row]);

      await service.returnRelistedInvolve(feed, now);

      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ unreviewed: false }),
        }),
      );
    });

    it('keeps a was-live programme whose partner terms prohibit cashback, even with no rules record', async () => {
      const row = hiddenRow({
        partner_hidden_was_live: true,
        cashback_allowed: null,
      });
      const { service, offerModel, adminActivity } = setup([row], {
        rules: { operator: null, partnerTerms: PROHIBITING_TERMS },
      });

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.kept).toEqual([
        {
          offerId: String(row._id),
          why: 'PROGRAMME_RULES_PROHIBIT_CASHBACK',
        },
      ]);
      expect(returnWrites(offerModel)).toHaveLength(0);
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it('keeps a was-live programme whose own rules record prohibits cashback', async () => {
      const row = hiddenRow({ partner_hidden_was_live: true });
      const { service, offerModel } = setup([row], {
        rules: {
          operator: {
            ...OPERATOR_ALLOWS,
            cashback: 'prohibited',
            allowed_methods: [],
            prohibited_methods: ['cashback'],
          },
          partnerTerms: null,
        },
      });

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.kept[0].why).toBe('PROGRAMME_RULES_PROHIBIT_CASHBACK');
      expect(returnWrites(offerModel)).toHaveLength(0);
    });

    it('keeps a was-live programme with no member rate, before any rules check', async () => {
      const row = hiddenRow({
        partner_hidden_was_live: true,
        cashback_allowed: null,
        commission_store: '0',
      });
      const { service, offerModel } = setup([row], { rules: NO_RULES });

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.kept[0].why).toBe('MEMBER_RATE_MISSING');
      expect(returnWrites(offerModel)).toHaveLength(0);
    });

    it('keeps a was-live programme whose rules state cannot be read', async () => {
      const row = hiddenRow({ partner_hidden_was_live: true });
      const { service, offerModel } = setup([row], {
        rulesError: new Error('mongo down'),
      });

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.kept[0].why).toBe('PROGRAMME_RULES_UNREADABLE');
      expect(returnWrites(offerModel)).toHaveLength(0);
    });

    it('keeps a programme that was not live before its hide with no rules record (strict)', async () => {
      const row = hiddenRow({ cashback_allowed: true });
      const { service, offerModel, adminActivity } = setup([row], {
        rules: NO_RULES,
      });

      const report = await service.returnRelistedInvolve(feed, now);

      expect(report.kept).toEqual([
        { offerId: String(row._id), why: 'PROGRAMME_RULES_MISSING' },
      ]);
      expect(returnWrites(offerModel)).toHaveLength(0);
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it('counts the returns that used the tolerance in the run log', async () => {
      const row = hiddenRow({ partner_hidden_was_live: true });
      const { service } = setup([row], { rules: NO_RULES });
      const log = jest.spyOn(service['logger'], 'log');

      await service.returnRelistedInvolve(feed, now);

      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('returned=1 returned_unreviewed=1'),
      );
    });
  });

  // #4108 N4: a compare-and-set write that threw may still have landed. The
  // re-read decides whether the row was returned or failed.
  it('counts a return whose write threw but landed as returned, audited and emailed', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const row = hiddenRow();
    const { service, offerModel, adminActivity, opsAlerts } = setup([row], {
      landed: {
        partner_availability: 'available',
        tracking_liveness_applied_by_id: 'catalogue-auto-return:involve',
        tracking_liveness_applied_at: now,
      },
    });
    offerModel.updateOne.mockRejectedValueOnce(new Error('reply lost'));

    const report = await service.returnRelistedInvolve(feed, now);

    expect(offerModel.findOne).toHaveBeenCalledWith({ _id: row._id });
    expect(report.kept).toEqual([]);
    expect(report.returned).toEqual([String(row._id)]);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'catalogue.brand_returned',
        entity_id: String(row._id),
      }),
    );
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_brands_returned',
        batchSize: 1,
      }),
    );
  });

  // #4108 L2: an earlier run's stamp is not this run's return. The re-read counts
  // only a row that carries this run's applied time.
  it('keeps a write that threw as write_failed when the re-read carries an earlier run stamp', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow();
    const { service, offerModel, adminActivity } = setup([row], {
      landed: {
        partner_availability: 'available',
        tracking_liveness_applied_by_id: 'catalogue-auto-return:involve',
        tracking_liveness_applied_at: new Date('2026-10-20T22:00:00.000Z'),
      },
    });
    offerModel.updateOne.mockRejectedValueOnce(new Error('write timed out'));

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept).toEqual([
      { offerId: String(row._id), why: 'write_failed' },
    ]);
    expect(report.returned).toEqual([]);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('keeps a write that threw and did not land as write_failed', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow();
    const { service, offerModel, adminActivity } = setup([row], {
      landed: { partner_availability: 'unavailable' },
    });
    offerModel.updateOne.mockRejectedValueOnce(new Error('write timed out'));

    const report = await service.returnRelistedInvolve(feed, now);

    expect(report.kept).toEqual([
      { offerId: String(row._id), why: 'write_failed' },
    ]);
    expect(report.returned).toEqual([]);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('logs the run summary at error level when a row ends write_failed', async () => {
    process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
    const row = hiddenRow();
    const { service, offerModel } = setup([row], {
      landed: { partner_availability: 'unavailable' },
    });
    offerModel.updateOne.mockRejectedValueOnce(new Error('write timed out'));
    const error = jest.spyOn(service['logger'], 'error');
    const log = jest.spyOn(service['logger'], 'log');

    await service.returnRelistedInvolve(feed, now);

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('write_failed=1'),
    );
    expect(log).not.toHaveBeenCalledWith(
      expect.stringContaining('Catalogue auto-return'),
    );
  });

  it('never throws', async () => {
    const { service, offerModel } = setup([]);
    offerModel.find.mockImplementation(() => {
      throw new Error('mongo down');
    });

    await expect(service.returnRelistedInvolve(feed, now)).resolves.toEqual(
      expect.objectContaining({ returned: [] }),
    );
  });

  describe('Optimise auto-return (#3112)', () => {
    it('only looks at live, hidden Optimise programmes with a partner-list reason (no mint circuit)', async () => {
      const { service, offerModel, query } = setup([]);

      await service.returnRelistedOptimise(feed, now);

      expect(offerModel.find).toHaveBeenCalledWith({
        source: 'optimise',
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        cashback_allowed: { $ne: false },
        partner_availability: 'unavailable',
        tracking_link: { $type: 'string' },
        $and: [
          {
            $or: [
              { offer_id: { $in: [3317] } },
              { provider_offer_id: { $in: [3317] } },
            ],
          },
          {
            partner_hidden_reason: {
              $in: ['partner_dropped', 'link_paused'],
            },
          },
        ],
      });
      expect(query.limit).toHaveBeenCalledWith(AUTO_RETURN_MAX_PER_RUN);
    });

    it('probes with the Optimise hop checker, not Involve', async () => {
      const row = hiddenRow({
        source: 'optimise',
        tracking_link: 'https://clk.omgt1.com/c/3317',
      });
      const { service } = setup([row]);
      process.env.TRACKING_LIVENESS_PROBES_ENABLED = '1';

      await service.returnRelistedOptimise(feed, now);

      expect(optimiseProbe).toHaveBeenCalledWith(
        'https://clk.omgt1.com/c/3317',
      );
      expect(probe).not.toHaveBeenCalled();
    });

    it('is report-only while the switch is off: wouldReturn, no write', async () => {
      const row = hiddenRow({
        source: 'optimise',
        tracking_link: 'https://clk.omgt1.com/c/3317',
      });
      const { service, offerModel } = setup([row]);
      process.env.TRACKING_LIVENESS_PROBES_ENABLED = '1';

      const report = await service.returnRelistedOptimise(feed, now);

      expect(report).toEqual(
        expect.objectContaining({
          enabled: false,
          wouldReturn: [String(row._id)],
          returned: [],
        }),
      );
      expect(returnWrites(offerModel)).toHaveLength(0);
    });

    it('with the switch on, returns a listed Optimise programme whose link opens the shop', async () => {
      const row = hiddenRow({
        source: 'optimise',
        tracking_link: 'https://clk.omgt1.com/c/3317',
      });
      const { service, offerModel } = setup([row]);
      process.env.TRACKING_LIVENESS_PROBES_ENABLED = '1';
      process.env.CATALOGUE_AUTO_RETURN_ENABLED = '1';
      offerModel.updateOne.mockResolvedValue({ matchedCount: 1 });

      const report = await service.returnRelistedOptimise(feed, now);

      expect(report.returned).toEqual([String(row._id)]);
      expect(returnWrites(offerModel)).toEqual([
        [
          expect.objectContaining({
            _id: row._id,
            source: 'optimise',
            partner_availability: 'unavailable',
            partner_hidden_reason: 'partner_dropped',
          }),
          expect.objectContaining({
            $set: expect.objectContaining({
              partner_availability: 'available',
              tracking_liveness_applied_by_id: 'catalogue-auto-return:optimise',
            }),
          }),
        ],
      ]);
    });
  });
});
