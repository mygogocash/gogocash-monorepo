import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

import { PROGRAMME_RULES_ALERT_ENABLED_ENV } from './programme-rules-alert';
import { MongoProgrammeRulesAdapter } from './programme-rules.mongo.adapter';
import { ProgrammeRulesService } from './programme-rules.service';
import { partnerTermsHash } from './programme-rules.terms';

type Row = Record<string, unknown>;

const TH_ONLY = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
} as unknown as AdminGeoAccess;
const EMPTY = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
} as unknown as AdminGeoAccess;

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const NOW = new Date('2026-10-21T05:00:00Z');

const PROHIBITING_TEXT = [
  'Allowed Promotion Methods:',
  'Social Media',
  'Prohibited Promotion Methods:',
  'Cashback',
  'Incentivised traffic / Loyalty',
].join('\n');
const NEUTRAL_TEXT = 'Allowed promotion methods: Social Media, Email';

function compare(a: unknown, b: unknown): number {
  const value = (v: unknown) =>
    v instanceof Date
      ? v.getTime()
      : v instanceof Types.ObjectId
        ? String(v)
        : v;
  const x = value(a) as number | string;
  const y = value(b) as number | string;
  if (x === y) return 0;
  if (x === undefined || x === null) return -1;
  if (y === undefined || y === null) return 1;
  return x < y ? -1 : 1;
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (
      expected &&
      typeof expected === 'object' &&
      '$in' in (expected as Row)
    ) {
      return ((expected as { $in: unknown[] }).$in ?? []).includes(row[key]);
    }
    return row[key] === expected;
  });
}

/** Enough of a Mongoose query for the calls the service makes. */
function query(rows: Row[], single = false) {
  let out = [...rows];
  let selected: Set<string> | undefined;
  const q = {
    sort(spec: Record<string, 1 | -1>) {
      out.sort((a, b) => {
        for (const [key, direction] of Object.entries(spec)) {
          const result = compare(a[key], b[key]) * direction;
          if (result !== 0) return result;
        }
        return 0;
      });
      return q;
    },
    limit(n: number) {
      out = out.slice(0, n);
      return q;
    },
    select(fields: string) {
      selected = new Set(fields.split(' '));
      return q;
    },
    lean: () => q,
    exec: async () => {
      const result = out.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !selected || selected.has(key)),
        ),
      );
      return single ? (result[0] ?? null) : result;
    },
  };
  return q;
}

function fakeRecords() {
  const rows: Row[] = [];
  const model = {
    rows,
    findOne: jest.fn((filter: Row) =>
      query(
        rows.filter((row) => matches(row, filter)),
        true,
      ),
    ),
    find: jest.fn((filter: Row) =>
      query(rows.filter((row) => matches(row, filter))),
    ),
    create: jest.fn(async (doc: Row) => {
      const clash = rows.some(
        (row) =>
          row.source === doc.source &&
          row.programme_id === doc.programme_id &&
          row.kind === doc.kind &&
          row.sequence === doc.sequence,
      );
      if (clash) throw Object.assign(new Error('E11000'), { code: 11000 });
      const saved = { _id: new Types.ObjectId(), ...doc };
      rows.push(saved);
      return saved;
    }),
    // Any of these being called would be a write the records must never get.
    updateOne: jest.fn(),
    updateMany: jest.fn(),
    findOneAndUpdate: jest.fn(),
    deleteOne: jest.fn(),
    deleteMany: jest.fn(),
  };
  return model;
}

function fakeOffers(rows: Row[]) {
  return {
    findById: jest.fn((id: string) =>
      query(
        rows.filter((row) => String(row._id) === String(id)),
        true,
      ),
    ),
    find: jest.fn(() => query(rows)),
    // Writes: the rules must never touch an offer row.
    updateOne: jest.fn(),
    updateMany: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };
}

function offer(overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    source: 'involve',
    offer_id: 4648,
    offer_name: 'Lazada TH',
    countries_iso: ['TH'],
    cashback_allowed: true,
    ...overrides,
  };
}

function setup(offers: Row[] = []) {
  const records = fakeRecords();
  const offerModel = fakeOffers(offers);
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const service = new ProgrammeRulesService(
    new MongoProgrammeRulesAdapter(records as never, offerModel as never),
    opsAlerts as never,
    adminActivity as never,
  );
  return { service, records, offerModel, opsAlerts, adminActivity };
}

const RULES_OK = {
  allowed_methods: ['cashback', 'social_media'] as const,
  prohibited_methods: ['sub_network'] as const,
  cashback: 'allowed' as const,
  source_url: 'https://app.involve.asia/publisher/offers/4648',
  checked_on: '2026-10-20',
};

function operatorRow(overrides: Row = {}): Row {
  return {
    source: 'involve',
    programme_id: '4648',
    kind: 'operator',
    sequence: 1,
    allowed_methods: ['cashback'],
    prohibited_methods: [],
    cashback: 'allowed',
    recorded_at: new Date('2026-10-20T03:00:00Z'),
    checked_on: new Date('2026-10-20T00:00:00Z'),
    source_url: 'https://app.involve.asia/publisher/offers/4648',
    against_terms_hash: null,
    ...overrides,
  };
}

function termsRow(text: string, overrides: Row = {}): Row {
  return {
    source: 'involve',
    programme_id: '4648',
    kind: 'partner_terms',
    sequence: 1,
    allowed_methods: [],
    prohibited_methods: ['cashback'],
    cashback: 'prohibited',
    recorded_at: new Date('2026-10-01T05:00:00Z'),
    terms_hash: partnerTermsHash(text),
    terms_text: text,
    parse_status: 'parsed',
    ...overrides,
  };
}

const priorFlag = process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV];
afterEach(() => {
  if (priorFlag === undefined)
    delete process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV];
  else process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV] = priorFlag;
});

describe('ProgrammeRulesService.assertGoLiveAllowed (#3130 slice D)', () => {
  const codeOf = (error: unknown) =>
    (error as ConflictException).getResponse() as { code?: string };

  it('refuses with 409 PROGRAMME_RULES_MISSING when no operator has recorded rules', async () => {
    const row = offer();
    const { service } = setup([row]);

    const failure = await service
      .assertGoLiveAllowed(String(row._id))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_MISSING');
  });

  it('allows a programme whose recorded rules allow cashback', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(operatorRow());

    await expect(service.assertGoLiveAllowed(row._id)).resolves.toBeUndefined();
  });

  it('uses the Optimise rules when Involve allows cashback for the same programme id', async () => {
    const row = offer({ source: 'optimise' });
    const { service, records } = setup([row]);
    records.rows.push(
      operatorRow(),
      operatorRow({
        source: 'optimise',
        cashback: 'prohibited',
        allowed_methods: [],
        prohibited_methods: ['cashback'],
      }),
    );

    const failure = await service
      .assertGoLiveAllowed(String(row._id))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_PROHIBIT_CASHBACK');
  });

  it('refuses with 409 PROGRAMME_RULES_PROHIBIT_CASHBACK when the latest record prohibits cashback', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(
      operatorRow(),
      operatorRow({
        sequence: 2,
        cashback: 'prohibited',
        allowed_methods: [],
        prohibited_methods: ['cashback'],
      }),
    );

    const failure = await service
      .assertGoLiveAllowed(String(row._id))
      .catch((error: unknown) => error);

    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_PROHIBIT_CASHBACK');
  });

  it('refuses when the partner terms changed after the record and now read as prohibiting cashback', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(
      operatorRow({ against_terms_hash: partnerTermsHash(NEUTRAL_TEXT) }),
      termsRow(PROHIBITING_TEXT, { sequence: 2 }),
    );

    const failure = await service
      .assertGoLiveAllowed(String(row._id))
      .catch((error: unknown) => error);

    expect(codeOf(failure)).toMatchObject({
      code: 'PROGRAMME_RULES_PROHIBIT_CASHBACK',
      message: expect.stringContaining('terms changed'),
    });
  });

  it('allows a record made against the current terms, and keeps allowing it after the sync records that same stored text', async () => {
    // A legacy row whose stored description is the prohibiting text, read by
    // an operator who recorded Allowed with the evidence.
    const row = offer({ description: PROHIBITING_TEXT });
    const { service, records } = setup([row]);
    await service.recordOperatorRules(
      String(row._id),
      {
        ...RULES_OK,
        note: 'Involve account manager allowed it in writing, 3 Oct',
      },
      HQ_ACCESS,
      ACTOR,
      NOW,
    );
    await expect(service.assertGoLiveAllowed(row._id)).resolves.toBeUndefined();

    // The first sync then baselines the same text (markup aside).
    await service.recordPartnerTerms(
      'involve',
      [{ programme_id: '4648', text: `<p>${PROHIBITING_TEXT}</p>` }],
      NOW,
    );
    expect(records.rows.filter((r) => r.kind === 'partner_terms')).toHaveLength(
      1,
    );
    await expect(service.assertGoLiveAllowed(row._id)).resolves.toBeUndefined();
  });

  it('does nothing for an unknown or invalid offer id (the caller answers 404)', async () => {
    const { service } = setup([]);
    await expect(
      service.assertGoLiveAllowed(new Types.ObjectId()),
    ).resolves.toBeUndefined();
    await expect(service.assertGoLiveAllowed('nope')).resolves.toBeUndefined();
  });

  it('fails closed when the records cannot be read', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.findOne.mockImplementation(() => {
      throw new Error('db down');
    });

    await expect(service.assertGoLiveAllowed(row._id)).rejects.toThrow(
      'db down',
    );
  });
});

// #4108 N1: the auto-return's gate reads the same state as the admin report and
// skips only the missing rules record, and only for a programme that was live.
describe('ProgrammeRulesService.assertAutoReturnGoLiveAllowed (#4108 N1)', () => {
  const codeOf = (error: unknown) =>
    (error as ConflictException).getResponse() as { code?: string };

  it('lets a was-live programme with no rules record through, and reports it unreviewed', async () => {
    const row = offer();
    const { service } = setup([row]);

    await expect(
      service.assertAutoReturnGoLiveAllowed(String(row._id), true),
    ).resolves.toEqual({ unreviewed: true });
  });

  it('keeps every check for a programme that was not live before its hide', async () => {
    const row = offer();
    const { service } = setup([row]);

    const failure = await service
      .assertAutoReturnGoLiveAllowed(String(row._id), false)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_MISSING');
  });

  it('refuses a was-live programme whose sync-recorded partner terms prohibit cashback, with no rules record', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(termsRow(PROHIBITING_TEXT));

    const failure = await service
      .assertAutoReturnGoLiveAllowed(String(row._id), true)
      .catch((error: unknown) => error);

    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_PROHIBIT_CASHBACK');
  });

  it('refuses a was-live programme whose stored partner text prohibits cashback, with no rules record', async () => {
    const row = offer({ description: PROHIBITING_TEXT });
    const { service } = setup([row]);

    const failure = await service
      .assertAutoReturnGoLiveAllowed(String(row._id), true)
      .catch((error: unknown) => error);

    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_PROHIBIT_CASHBACK');
  });

  it('refuses a was-live programme whose rules record prohibits cashback', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(
      operatorRow({
        cashback: 'prohibited',
        allowed_methods: [],
        prohibited_methods: ['cashback'],
      }),
    );

    const failure = await service
      .assertAutoReturnGoLiveAllowed(String(row._id), true)
      .catch((error: unknown) => error);

    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_PROHIBIT_CASHBACK');
  });

  it('passes a was-live programme whose recorded rules allow cashback, not reported unreviewed', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(operatorRow());

    await expect(
      service.assertAutoReturnGoLiveAllowed(row._id, true),
    ).resolves.toEqual({ unreviewed: false });
  });

  it('fails closed when the records cannot be read, even for a was-live programme', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.findOne.mockImplementation(() => {
      throw new Error('db down');
    });

    await expect(
      service.assertAutoReturnGoLiveAllowed(row._id, true),
    ).rejects.toThrow('db down');
  });
});

describe('ProgrammeRulesService.recordPartnerTerms (#3130 slice D)', () => {
  it('baselines first-seen terms silently, even with the alert on', async () => {
    process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV] = '1';
    const { service, records, opsAlerts, offerModel } = setup();

    const result = await service.recordPartnerTerms(
      'involve',
      [
        {
          programme_id: '4648',
          programme_name: 'Lazada TH',
          text: PROHIBITING_TEXT,
        },
        { programme_id: '3337', programme_name: 'B2S', text: '' },
      ],
      NOW,
    );

    expect(result).toMatchObject({
      baseline: 1,
      changed: 0,
      skipped: 1,
      failed: false,
    });
    expect(records.rows).toEqual([
      expect.objectContaining({
        source: 'involve',
        programme_id: '4648',
        kind: 'partner_terms',
        sequence: 1,
        cashback: 'prohibited',
        prohibited_methods: ['cashback', 'incentivised_loyalty'],
        allowed_methods: ['social_media'],
        terms_hash: partnerTermsHash(PROHIBITING_TEXT),
        terms_text: PROHIBITING_TEXT,
        parse_status: 'parsed',
        programme_name: 'Lazada TH',
        recorded_at: NOW,
      }),
    ]);
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    // Append-only, and never an offer write.
    for (const write of [
      'updateOne',
      'updateMany',
      'findOneAndUpdate',
      'deleteOne',
      'deleteMany',
    ] as const) {
      expect(records[write]).not.toHaveBeenCalled();
    }
    for (const write of [
      'updateOne',
      'updateMany',
      'findByIdAndUpdate',
      'findOneAndUpdate',
    ] as const) {
      expect(offerModel[write]).not.toHaveBeenCalled();
    }
  });

  it('appends nothing when the text is unchanged (markup and case aside)', async () => {
    const { service, records } = setup();
    records.rows.push(termsRow(PROHIBITING_TEXT));

    const result = await service.recordPartnerTerms(
      'involve',
      [{ programme_id: '4648', text: PROHIBITING_TEXT.toUpperCase() }],
      NOW,
    );

    expect(result).toMatchObject({ unchanged: 1, changed: 0, baseline: 0 });
    expect(records.create).not.toHaveBeenCalled();
  });

  it('appends a new dated record on change and alerts once for it when enabled', async () => {
    process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV] = '1';
    const { service, records, opsAlerts } = setup();
    records.rows.push(
      termsRow(NEUTRAL_TEXT, { cashback: 'unknown', prohibited_methods: [] }),
    );

    const result = await service.recordPartnerTerms(
      'involve',
      [
        {
          programme_id: '4648',
          programme_name: 'Lazada TH',
          text: PROHIBITING_TEXT,
        },
      ],
      NOW,
    );

    expect(result).toMatchObject({ changed: 1, alerted: 1 });
    expect(records.rows).toHaveLength(2);
    expect(records.rows[0]).toMatchObject({
      sequence: 1,
      terms_text: NEUTRAL_TEXT,
    });
    expect(records.rows[1]).toMatchObject({
      sequence: 2,
      cashback: 'prohibited',
    });
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch).toHaveBeenCalledWith({
      event: 'ops.affiliate.programme_rules_changed',
      occurrenceId: 'involve:4648:partner_terms:2',
      vars: expect.objectContaining({
        reason: 'partner_terms_changed',
        shop: 'Lazada TH',
        partner: 'Involve Asia',
        offerId: '4648',
        occurredAt: '2026-10-21T05:00:00.000Z',
        cashbackRule: 'Prohibited',
        reference: '#2',
        items:
          'Prohibited: Cashback, Incentivised traffic / Loyalty | Allowed: Social media',
      }),
    });
  });

  it.each([[undefined], ['0'], ['true'], [' 1 ']])(
    'records the change but sends no alert while the flag is %p',
    async (flag) => {
      if (flag === undefined)
        delete process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV];
      else process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV] = flag;
      const { service, records, opsAlerts } = setup();
      records.rows.push(termsRow(NEUTRAL_TEXT));

      const result = await service.recordPartnerTerms(
        'involve',
        [{ programme_id: '4648', text: PROHIBITING_TEXT }],
        NOW,
      );

      expect(result).toMatchObject({ changed: 1, alerted: 0 });
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    },
  );

  it('counts a change another run already recorded as unchanged, and does not alert for it', async () => {
    process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV] = '1';
    const { service, records, opsAlerts } = setup();
    records.rows.push(termsRow(NEUTRAL_TEXT));
    records.create.mockRejectedValueOnce(
      Object.assign(new Error('E11000'), { code: 11000 }),
    );

    const result = await service.recordPartnerTerms(
      'involve',
      [{ programme_id: '4648', text: PROHIBITING_TEXT }],
      NOW,
    );

    expect(result).toMatchObject({ changed: 0, unchanged: 1, failed: false });
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('never throws when the records cannot be read or written', async () => {
    const { service, records } = setup();
    records.find.mockImplementation(() => {
      throw new Error('db down');
    });

    await expect(
      service.recordPartnerTerms(
        'involve',
        [{ programme_id: '1', text: 'x' }],
        NOW,
      ),
    ).resolves.toMatchObject({ failed: true });
  });

  it('alerts at most 25 times per run', async () => {
    process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV] = '1';
    const { service, records, opsAlerts } = setup();
    const observations = Array.from({ length: 30 }, (_, i) => {
      records.rows.push(
        termsRow(NEUTRAL_TEXT, { programme_id: String(100 + i) }),
      );
      return { programme_id: String(100 + i), text: PROHIBITING_TEXT };
    });

    const result = await service.recordPartnerTerms(
      'involve',
      observations,
      NOW,
    );

    expect(result.changed).toBe(30);
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(25);
  });
});

describe('ProgrammeRulesService.recordOperatorRules (#3130 slice D)', () => {
  it('appends a dated record with its source link, audits it, and does not alert for the first record', async () => {
    process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV] = '1';
    const row = offer({ partner_description: NEUTRAL_TEXT });
    const { service, records, adminActivity, opsAlerts, offerModel } = setup([
      row,
    ]);

    const view = await service.recordOperatorRules(
      String(row._id),
      { ...RULES_OK },
      TH_ONLY,
      ACTOR,
      NOW,
    );

    expect(records.rows).toEqual([
      expect.objectContaining({
        source: 'involve',
        programme_id: '4648',
        kind: 'operator',
        sequence: 1,
        cashback: 'allowed',
        allowed_methods: ['cashback', 'social_media'],
        prohibited_methods: ['sub_network'],
        source_url: RULES_OK.source_url,
        checked_on: new Date('2026-10-20T00:00:00Z'),
        recorded_at: NOW,
        recorded_by_id: 'admin-1',
        recorded_by_label: 'ops@gogocash.co',
        against_terms_hash: partnerTermsHash(NEUTRAL_TEXT),
        contradicts_partner_terms: false,
        offer_ref: expect.any(Types.ObjectId),
      }),
    ]);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'programme_rules.recorded',
        entity_type: 'offer',
        entity_id: String(row._id),
        actor_id: 'admin-1',
        metadata: expect.objectContaining({
          market: 'TH',
          sequence: 1,
          cashback: 'allowed',
          cashback_before: null,
          changed: false,
        }),
      }),
    );
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    expect(view.status).toMatchObject({ has_rules: true, go_live_block: null });
    expect(view.history).toHaveLength(1);
    expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(offerModel.updateOne).not.toHaveBeenCalled();
  });

  it('never overwrites: a re-check appends a new record, and only a changed rule alerts', async () => {
    process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV] = '1';
    const row = offer();
    const { service, records, opsAlerts } = setup([row]);
    await service.recordOperatorRules(
      String(row._id),
      { ...RULES_OK },
      HQ_ACCESS,
      ACTOR,
      NOW,
    );
    await service.recordOperatorRules(
      String(row._id),
      { ...RULES_OK },
      HQ_ACCESS,
      ACTOR,
      NOW,
    );
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();

    await service.recordOperatorRules(
      String(row._id),
      {
        ...RULES_OK,
        cashback: 'prohibited',
        allowed_methods: ['social_media'],
        prohibited_methods: ['cashback'],
      },
      HQ_ACCESS,
      ACTOR,
      NOW,
    );

    expect(records.rows.map((r) => [r.sequence, r.cashback])).toEqual([
      [1, 'allowed'],
      [2, 'allowed'],
      [3, 'prohibited'],
    ]);
    expect(records.updateOne).not.toHaveBeenCalled();
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        occurrenceId: 'involve:4648:operator:3',
        vars: expect.objectContaining({
          reason: 'rules_record_changed',
          cashbackRule: 'Prohibited',
        }),
      }),
    );
    await expect(service.assertGoLiveAllowed(row._id)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it.each([
    [
      'a method both allowed and prohibited',
      { allowed_methods: ['email'], prohibited_methods: ['email'] },
    ],
    [
      'cashback allowed while loyalty is prohibited',
      { allowed_methods: [], prohibited_methods: ['incentivised_loyalty'] },
    ],
    [
      'cashback prohibited while listed as allowed',
      {
        cashback: 'prohibited',
        allowed_methods: ['cashback'],
        prohibited_methods: [],
      },
    ],
    ['a check date in the future (Bangkok)', { checked_on: '2026-10-22' }],
    ['an impossible date', { checked_on: '2026-02-30' }],
    ['a date before 2020', { checked_on: '2019-12-31' }],
  ])('refuses %s with 400 and writes nothing', async (_label, patch) => {
    const row = offer();
    const { service, records, adminActivity } = setup([row]);

    const failure = await service
      .recordOperatorRules(
        String(row._id),
        { ...RULES_OK, ...(patch as object) } as never,
        HQ_ACCESS,
        ACTOR,
        NOW,
      )
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    expect(records.create).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('accepts today in Bangkok as the check date', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    // 21 Oct 2026 22:00 UTC is already 22 Oct in Bangkok.
    await service.recordOperatorRules(
      String(row._id),
      { ...RULES_OK, checked_on: '2026-10-22' },
      HQ_ACCESS,
      ACTOR,
      new Date('2026-10-21T22:00:00Z'),
    );
    expect(records.rows).toHaveLength(1);
  });

  it('needs a note to record Allowed while the partner terms read as prohibiting cashback, and flags it', async () => {
    const row = offer({ partner_description: PROHIBITING_TEXT });
    const { service, records, adminActivity } = setup([row]);

    const failure = await service
      .recordOperatorRules(
        String(row._id),
        { ...RULES_OK },
        HQ_ACCESS,
        ACTOR,
        NOW,
      )
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BadRequestException);
    expect(records.create).not.toHaveBeenCalled();

    await service.recordOperatorRules(
      String(row._id),
      {
        ...RULES_OK,
        note: 'Written OK from the Involve account manager, 3 Oct',
      },
      HQ_ACCESS,
      ACTOR,
      NOW,
    );
    expect(records.rows[0]).toMatchObject({
      contradicts_partner_terms: true,
      note: 'Written OK from the Involve account manager, 3 Oct',
    });
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ contradicts_partner_terms: true }),
      }),
    );
  });

  it('refuses an admin outside the programme market and writes nothing', async () => {
    const row = offer({ countries_iso: ['VN'] });
    const { service, records } = setup([row]);

    const failure = await service
      .recordOperatorRules(
        String(row._id),
        { ...RULES_OK },
        TH_ONLY,
        ACTOR,
        NOW,
      )
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ForbiddenException);
    expect(records.create).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown programme', async () => {
    const { service } = setup([]);
    await expect(
      service.recordOperatorRules(
        String(new Types.ObjectId()),
        { ...RULES_OK },
        HQ_ACCESS,
        ACTOR,
        NOW,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 409 when another admin saved the same record number first', async () => {
    const row = offer();
    const { service, records, adminActivity } = setup([row]);
    records.create.mockRejectedValueOnce(
      Object.assign(new Error('E11000'), { code: 11000 }),
    );

    const failure = await service
      .recordOperatorRules(
        String(row._id),
        { ...RULES_OK },
        HQ_ACCESS,
        ACTOR,
        NOW,
      )
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });
});

describe('ProgrammeRulesService.viewForOffer and report (#3130 slice D)', () => {
  it('refuses to show a programme outside the admin markets', async () => {
    const row = offer({ countries_iso: ['VN'] });
    const { service } = setup([row]);
    await expect(
      service.viewForOffer(String(row._id), TH_ONLY, NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('shows the stored partner text reading before the sync has recorded any', async () => {
    const row = offer({ description: PROHIBITING_TEXT });
    const { service } = setup([row]);

    const view = await service.viewForOffer(String(row._id), TH_ONLY, NOW);

    expect(view.status).toMatchObject({
      has_rules: false,
      go_live_block: 'PROGRAMME_RULES_MISSING',
      partner_terms_cashback: 'prohibited',
      prohibits_cashback: true,
    });
    expect(view.partner_terms).toMatchObject({
      from: 'stored_text',
      text: PROHIBITING_TEXT,
    });
    expect(view.methods.map((m) => m.key)).toContain('cashback');
  });

  it('lists live programmes read only, most urgent first, within the admin markets', async () => {
    const lazada = offer({
      _id: new Types.ObjectId(),
      description: PROHIBITING_TEXT,
    });
    const kept = offer({
      _id: new Types.ObjectId(),
      offer_id: 9001,
      offer_name: 'Agoda',
    });
    const { service, records, offerModel } = setup([kept, lazada]);
    records.rows.push(
      operatorRow({
        programme_id: '9001',
        checked_on: new Date('2026-08-01T00:00:00Z'),
      }),
    );

    const report = await service.report(TH_ONLY, NOW);

    const [filter] = offerModel.find.mock.calls[0] as unknown as [Row];
    expect(filter).toMatchObject(ACTIVE_OFFER_FILTER);
    expect(filter).toHaveProperty('$or');
    expect(report.counts).toEqual({
      live: 2,
      prohibits_cashback: 1,
      no_rules: 1,
      terms_changed: 0,
      recheck_due: 1,
    });
    expect(
      report.rows.map((r) => [r.name, r.prohibits_cashback, r.has_rules]),
    ).toEqual([
      ['Lazada TH', true, false],
      ['Agoda', false, true],
    ]);
    expect(report.rows[0]).toMatchObject({
      programme_id: '4648',
      partner_terms_from: 'stored_text',
      prohibited_methods: ['cashback', 'incentivised_loyalty'],
      go_live_block: 'PROGRAMME_RULES_MISSING',
    });
    expect(offerModel.updateOne).not.toHaveBeenCalled();
    expect(offerModel.updateMany).not.toHaveBeenCalled();
    expect(records.create).not.toHaveBeenCalled();
  });

  it('returns an empty report for an admin with no markets assigned', async () => {
    const { service, offerModel } = setup([offer()]);
    const report = await service.report(EMPTY, NOW);
    expect(report.rows).toEqual([]);
    expect(offerModel.find).not.toHaveBeenCalled();
  });
});

// #3884 slice 2: the go-live gate for a programme that goes live by itself. It
// answers the same 409 as the manual gate, and passes a programme on the sync's
// own reading of the partner terms only when no operator record is needed.
describe('ProgrammeRulesService.assertAutoLiveAllowed (#3884 slice 2)', () => {
  const codeOf = (error: unknown) =>
    (error as ConflictException).getResponse() as { code?: string };
  const ALLOWING = {
    cashback: 'allowed',
    allowed_methods: ['cashback', 'social_media'],
    prohibited_methods: [],
  };

  it('passes on the sync-recorded partner terms alone, and says so', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(
      termsRow('Allowed Promotion Methods: Cashback, Social Media', ALLOWING),
    );

    await expect(
      service.assertAutoLiveAllowed(String(row._id)),
    ).resolves.toEqual({ viaPartnerTerms: true });
  });

  it('refuses 409 PROGRAMME_RULES_MISSING with no record and no sync reading', async () => {
    const row = offer();
    const { service } = setup([row]);

    const failure = await service
      .assertAutoLiveAllowed(String(row._id))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_MISSING');
  });

  it('refuses PROGRAMME_RULES_PROHIBIT_CASHBACK when the operator record prohibits, even with an allowing sync reading', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(
      operatorRow({
        cashback: 'prohibited',
        allowed_methods: [],
        prohibited_methods: ['cashback'],
      }),
      termsRow('Allowed Promotion Methods: Cashback, Social Media', ALLOWING),
    );

    const failure = await service
      .assertAutoLiveAllowed(String(row._id))
      .catch((error: unknown) => error);

    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_PROHIBIT_CASHBACK');
  });

  it('passes an operator record, and does not say the partner terms let it pass', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.rows.push(operatorRow());

    await expect(
      service.assertAutoLiveAllowed(String(row._id)),
    ).resolves.toEqual({ viaPartnerTerms: false });
  });

  it('refuses an unknown programme with PROGRAMME_RULES_MISSING', async () => {
    const { service } = setup([]);

    const failure = await service
      .assertAutoLiveAllowed(String(new Types.ObjectId()))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect(codeOf(failure).code).toBe('PROGRAMME_RULES_MISSING');
  });

  it('fails closed when the records cannot be read', async () => {
    const row = offer();
    const { service, records } = setup([row]);
    records.findOne.mockImplementation(() => {
      throw new Error('db down');
    });

    await expect(service.assertAutoLiveAllowed(row._id)).rejects.toThrow(
      'db down',
    );
  });

  it('writes nothing: no rules record, offer row, activity row or alert', async () => {
    const row = offer();
    const { service, records, offerModel, opsAlerts, adminActivity } = setup([
      row,
    ]);
    records.rows.push(
      termsRow('Allowed Promotion Methods: Cashback, Social Media', ALLOWING),
    );

    await service.assertAutoLiveAllowed(String(row._id));

    for (const write of [
      'create',
      'updateOne',
      'updateMany',
      'findOneAndUpdate',
      'deleteOne',
      'deleteMany',
    ] as const) {
      expect(records[write]).not.toHaveBeenCalled();
    }
    for (const write of [
      'updateOne',
      'updateMany',
      'findByIdAndUpdate',
      'findOneAndUpdate',
    ] as const) {
      expect(offerModel[write]).not.toHaveBeenCalled();
    }
    expect(adminActivity.append).not.toHaveBeenCalled();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });
});
