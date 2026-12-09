import { BadRequestException, Logger } from '@nestjs/common';

import { MongoReferralProgrammeAdapter } from './referral-programme.mongo.adapter';
import { ReferralProgrammeService } from './referral-programme.service';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';

/**
 * The service behind the admin Referral programme page and the app's read of
 * it. Two jobs, and the second is the one with teeth:
 *
 *  - hand the app the percentage and the operator's sentences together, so the
 *    card cannot render a number from one moment and words from another
 *  - refuse a save that would put a wrong promise in front of members, with a
 *    reason an operator can act on
 */

const feeRateModel = (percent?: unknown) => ({
  findOne: jest.fn(() => ({
    select: () => ({
      lean: async () =>
        percent === undefined ? null : { referral_bonus_percent: percent },
    }),
    lean: async () =>
      percent === undefined ? null : { referral_bonus_percent: percent },
  })),
});

type Update = {
  $set?: Record<string, unknown>;
  $unset?: Record<string, unknown>;
};

const programmeModel = (stored: Record<string, unknown> | null = null) => {
  const updateOne: jest.Mock<
    Promise<{ acknowledged: boolean }>,
    [Record<string, unknown>, Update, Record<string, unknown>]
  > = jest.fn(
    async (
      _filter: Record<string, unknown>,
      _update: Update,
      _options: Record<string, unknown>,
    ) => ({ acknowledged: true }),
  );
  return {
    findOne: jest.fn(() => ({ lean: async () => stored })),
    updateOne,
    __updateOne: updateOne,
  };
};

/**
 * The service over two fake collections. Both are `unknown` because the start
 * line tests further down hand in a collection that behaves like Mongo rather
 * than one that records calls, and the two fakes have nothing in common but
 * the methods this service happens to use.
 */
const build = (fee: unknown, prog: unknown) =>
  new ReferralProgrammeService(
    new MongoReferralProgrammeAdapter(fee as never, prog as never),
  );

describe('ReferralProgrammeService > what the app is served', () => {
  it('serves the live percentage with the sentences in one read', async () => {
    const service = build(feeRateModel(15), programmeModel(null));
    const out = await service.getForApp();
    expect(out.referral_bonus_percent).toBe(15);
    expect(out.copy).toEqual({ en: {}, th: {} });
  });

  it('falls back to the engine default when no fee row exists yet', async () => {
    const service = build(feeRateModel(undefined), programmeModel(null));
    const out = await service.getForApp();
    expect(out.referral_bonus_percent).toBe(REFERRAL_BONUS_DEFAULT_PERCENT);
  });

  it('passes the operator sentences through, grouped by language', async () => {
    const service = build(
      feeRateModel(15),
      programmeModel({
        cash_lead_en: 'of the cashback your friend receives',
        cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
      }),
    );
    const out = await service.getForApp();
    expect(out.copy.en.lead).toBe('of the cashback your friend receives');
    expect(out.copy.th.lead).toBe('ของเงินคืนที่เพื่อนได้รับ');
  });

  it('serves the purchase ceiling and window the engine runs on, shipped defaults when nothing is stored (#2598)', async () => {
    const service = build(feeRateModel(15), programmeModel(null));
    const out = await service.getForApp();
    expect(out.inviter_max_conversions).toBe(10);
    expect(out.friend_purchase_window_days).toBe(90);
  });

  it('serves the operator-set ceiling and window, so the card quotes what is paid (#2598)', async () => {
    const service = build(
      feeRateModel(15),
      programmeModel({
        inviter_max_conversions: 6,
        friend_purchase_window_days: 45,
      }),
    );
    const out = await service.getForApp();
    expect(out.inviter_max_conversions).toBe(6);
    expect(out.friend_purchase_window_days).toBe(45);
  });

  it('tells the app whether a friend signing up now earns their inviter a bonus (#3101)', async () => {
    // Off with nothing stored, so a fresh environment never promises a bonus.
    expect(
      (await build(feeRateModel(15), programmeModel(null)).getForApp())
        .referral_bonus_enabled,
    ).toBe(false);
    expect(
      (
        await build(
          feeRateModel(15),
          programmeModel({ referral_bonus_enabled: true }),
        ).getForApp()
      ).referral_bonus_enabled,
    ).toBe(true);
  });

  it('withholds a stored sentence that would fail the rule today', async () => {
    const service = build(
      feeRateModel(15),
      programmeModel({
        cash_lead_en: 'of what your friend spends',
        cash_lead_th: 'ของยอดที่เพื่อนจ่าย',
      }),
    );
    const out = await service.getForApp();
    expect(out.copy).toEqual({ en: {}, th: {} });
  });
});

describe('ReferralProgrammeService > what an operator may save', () => {
  it('saves a valid pair and records who did it', async () => {
    const prog = programmeModel(null);
    const service = build(feeRateModel(15), prog);
    await service.save(
      {
        cash_lead_en: 'of the cashback your friend receives',
        cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
      },
      'admin@gogocash.co',
    );
    const [filter, update, options] = prog.__updateOne.mock.calls[0];
    expect(filter).toEqual({});
    expect(update.$set.cash_lead_en).toBe(
      'of the cashback your friend receives',
    );
    expect(update.$set.updated_by).toBe('admin@gogocash.co');
    expect(options).toMatchObject({ upsert: true });
  });

  it('trims before it stores, so the database never holds the stray space', async () => {
    const prog = programmeModel(null);
    await build(feeRateModel(15), prog).save(
      { cash_lead_en: '  of their cashback  ', cash_lead_th: '  ของเงินคืน  ' },
      'admin@gogocash.co',
    );
    expect(prog.__updateOne.mock.calls[0][1].$set.cash_lead_en).toBe(
      'of their cashback',
    );
  });

  it('clears a field the operator emptied rather than storing a blank', async () => {
    // Emptying both halves is how an operator says "put the app's own words
    // back". Storing "" would leave the card rendering an empty line instead.
    const prog = programmeModel({ cash_lead_en: 'x', cash_lead_th: 'y' });
    await build(feeRateModel(15), prog).save(
      { cash_lead_en: '', cash_lead_th: '' },
      'admin@gogocash.co',
    );
    const update = prog.__updateOne.mock.calls[0][1];
    expect(update.$unset).toMatchObject({ cash_lead_en: '', cash_lead_th: '' });
    expect(update.$set.cash_lead_en).toBeUndefined();
  });

  it('refuses wording that quotes the bonus against spend, and says why', async () => {
    const prog = programmeModel(null);
    const service = build(feeRateModel(15), prog);
    await expect(
      service.save(
        {
          cash_lead_en: 'of what your friend spends',
          cash_lead_th: 'ของยอดที่เพื่อนจ่าย',
        },
        'admin@gogocash.co',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prog.__updateOne).not.toHaveBeenCalled();
  });

  it('carries every problem back, not just the first', async () => {
    const service = build(feeRateModel(15), programmeModel(null));
    const failure = await service
      .save(
        {
          cash_lead_en: 'of what your friend spends',
          cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
          cash_fine_en: 'Counts on their first 10 purchases.',
          cash_fine_th: 'นับ 10 รายการแรก',
        },
        'admin@gogocash.co',
      )
      .catch(
        (e: BadRequestException) => e.getResponse() as { errors: unknown[] },
      );
    expect(failure.errors).toHaveLength(3);
  });

  it('refuses an English edit with no Thai beside it', async () => {
    const prog = programmeModel(null);
    await expect(
      build(feeRateModel(15), prog).save(
        { cash_lead_en: 'of the cashback your friend receives' },
        'admin@gogocash.co',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prog.__updateOne).not.toHaveBeenCalled();
  });

  it('will not save without knowing who is saving', async () => {
    // These words are quoted to members as terms of a payout. A change with no
    // name against it is the one thing nobody can review afterwards.
    const prog = programmeModel(null);
    await expect(
      build(feeRateModel(15), prog).save(
        { cash_lead_en: 'of their cashback', cash_lead_th: 'ของเงินคืน' },
        '',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prog.__updateOne).not.toHaveBeenCalled();
  });
});

describe('ReferralProgrammeService > what the admin page is served', () => {
  it('returns the raw stored text, not the resolved view', async () => {
    // The operator has to see what they typed — including a sentence the app is
    // currently refusing to serve, which is the only way they can fix it.
    const service = build(
      feeRateModel(15),
      programmeModel({
        cash_lead_en: 'of what your friend spends',
        cash_lead_th: 'ของยอด',
      }),
    );
    const out = await service.getForAdmin();
    expect(out.copy.cash_lead_en).toBe('of what your friend spends');
  });

  it('tells the page which stored sentences are currently rejected', async () => {
    const service = build(
      feeRateModel(15),
      programmeModel({
        cash_lead_en: 'of what your friend spends',
        cash_lead_th: 'ของยอด',
      }),
    );
    const out = await service.getForAdmin();
    expect(out.errors.map((e) => e.field)).toContain('cash_lead_en');
  });

  it('reports no errors for an untouched programme', async () => {
    const out = await build(
      feeRateModel(15),
      programmeModel(null),
    ).getForAdmin();
    expect(out.errors).toEqual([]);
    expect(out.copy).toEqual({});
  });
});

describe('ReferralProgrammeService > a partial save cannot strand a language', () => {
  it('refuses clearing the English half while the stored Thai stays', async () => {
    /*
     * The hole a form does not show you. A caller that sends only the fields it
     * changed — a partial PATCH, or an operator tool — can empty the English
     * and leave the Thai sitting in the database. Validating the SUBMITTED
     * fields alone sees nothing wrong: there is no English to complain about.
     * What has to be checked is the record the save would leave behind.
     */
    const prog = programmeModel({
      cash_lead_en: 'of the cashback your friend receives',
      cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
    });
    await expect(
      build(feeRateModel(15), prog).save(
        { cash_lead_en: '' },
        'admin@gogocash.co',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prog.__updateOne).not.toHaveBeenCalled();
  });

  it('allows a partial save that touches one half of an already whole pair', async () => {
    const prog = programmeModel({
      cash_lead_en: 'of the cashback your friend receives',
      cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
    });
    await build(feeRateModel(15), prog).save(
      { cash_lead_en: 'of the cashback they receive' },
      'admin@gogocash.co',
    );
    expect(prog.__updateOne).toHaveBeenCalledTimes(1);
  });

  it('judges the record the save would leave, not the boxes it was handed', async () => {
    // Adding only the Thai half to a card that already has the English one is a
    // whole pair, and must be allowed.
    const prog = programmeModel({ cash_tag_en: 'Always earning' });
    await build(feeRateModel(15), prog).save(
      { cash_tag_th: 'ได้ตลอด' },
      'admin@gogocash.co',
    );
    expect(prog.__updateOne).toHaveBeenCalledTimes(1);
  });
});

/**
 * MONEY (R0). The same endpoint takes the card's wording and the inviter's
 * three numbers, and two different admin pages call it — one of them sends only
 * sentences. A save from the wording page must not be able to move a payout.
 */
/** Exactly what the wording page sends: sentences, no numbers. */
const WORDING_ONLY = {
  cash_lead_en: 'of the cashback your friend receives',
  cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
};

describe('ReferralProgrammeService > a save that carries no numbers', () => {
  it('leaves the inviter numbers absent, so the engine keeps reading the fee row', async () => {
    const prog = programmeModel(null);
    const service = build(feeRateModel(10), prog);

    await service.save(WORDING_ONLY, 'admin@gogocash.co');

    const written = prog.__updateOne.mock.calls[0]?.[1]?.$set ?? {};
    expect(written).not.toHaveProperty('inviter_reward_percent');
    expect(written).not.toHaveProperty('inviter_max_cap');
    expect(written).not.toHaveProperty('inviter_max_conversions');
  });

  it('does not change what the engine pays', async () => {
    const prog = programmeModel(null);
    const service = build(feeRateModel(10), prog);

    await service.save(WORDING_ONLY, 'admin@gogocash.co');

    // The record it would leave behind, read back the way the engine reads it.
    const after = programmeModel(
      prog.__updateOne.mock.calls[0]?.[1]?.$set ?? {},
    );
    const engine = build(feeRateModel(10), after);
    await expect(engine.rewardSettings()).resolves.toMatchObject({
      inviter_reward_percent: 10,
    });
  });

  it('keeps a number the operator did set, while leaving the others absent', async () => {
    const prog = programmeModel(null);
    const service = build(feeRateModel(10), prog);

    await service.save({ inviter_max_cap: 50 }, 'admin@gogocash.co');

    const written = prog.__updateOne.mock.calls[0]?.[1]?.$set ?? {};
    expect(written).toMatchObject({ inviter_max_cap: 50 });
    expect(written).not.toHaveProperty('inviter_reward_percent');
  });

  it('still refuses a number the operator got wrong', async () => {
    const prog = programmeModel(null);
    const service = build(feeRateModel(10), prog);

    await expect(
      service.save({ inviter_max_conversions: 0 }, 'admin@gogocash.co'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prog.__updateOne).not.toHaveBeenCalled();
  });
});

describe('ReferralProgrammeService > a pause or resume saved alone (#5241)', () => {
  // A stored sentence that today's rule rejects, as in "tells the page which
  // stored sentences are currently rejected" above.
  const rejectedCopy = {
    cash_lead_en: 'of what your friend spends',
    cash_lead_th: 'ของยอด',
  };

  it("pauses although a stored sentence fails today's rule, and writes only the hold", async () => {
    const prog = programmeModel({
      ...rejectedCopy,
      inviter_reward_percent: 12,
    });
    const service = build(feeRateModel(10), prog);

    await service.save({ referral_bonus_paused: true }, 'admin@gogocash.co');

    expect(prog.__updateOne).toHaveBeenCalledTimes(1);
    const [, update] = prog.__updateOne.mock.calls[0];
    expect(update).toEqual({
      $set: { referral_bonus_paused: true, updated_by: 'admin@gogocash.co' },
    });
  });

  it('resumes the same way', async () => {
    const prog = programmeModel({
      ...rejectedCopy,
      referral_bonus_paused: true,
    });
    const service = build(feeRateModel(10), prog);

    await service.save({ referral_bonus_paused: false }, 'admin@gogocash.co');

    const [, update] = prog.__updateOne.mock.calls[0];
    expect(update).toEqual({
      $set: { referral_bonus_paused: false, updated_by: 'admin@gogocash.co' },
    });
  });

  it('still judges a rules save on the stored wording, so the page must say why it is refused', async () => {
    const prog = programmeModel(rejectedCopy);
    const service = build(feeRateModel(10), prog);

    await expect(
      service.save({ inviter_max_conversions: 5 }, 'admin@gogocash.co'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prog.__updateOne).not.toHaveBeenCalled();
  });
});

/**
 * MONEY (R0). `ensureStartLine` is the only database write the start-line
 * feature makes, and it runs at boot in BOTH gogocash-api and gogocash-worker
 * — worker.ts boots this same AppModule — which redeploy together against a
 * `referralprogrammes` collection that has never held a document.
 *
 * The fake below therefore reproduces the two Mongo behaviours that decide the
 * outcome: `{ field: null }` matches a field that is null OR missing, and an
 * upsert that matched nothing INSERTS. A fake that only records the call agrees
 * with every implementation, correct or not, which is exactly how a write that
 * duplicates the singleton passed review.
 */
type StoredDoc = Record<string, unknown>;

const matchesFilter = (
  doc: StoredDoc,
  filter: Record<string, unknown>,
): boolean =>
  Object.entries(filter).every(([field, expected]) =>
    // The behaviour the bug turned on: querying for null also finds documents
    // that have no such field at all.
    expected === null
      ? doc[field] === undefined || doc[field] === null
      : doc[field] === expected,
  );

/**
 * One `updateOne`, with the parts of Mongo's contract this write depends on:
 * the predicate is evaluated at write time rather than at call time, an upsert
 * that matched nothing inserts, and an insert carrying a `singleton_key` some
 * other document already holds is refused by the unique index with E11000.
 */
const mongoUpdateOne = (
  docs: StoredDoc[],
  filter: Record<string, unknown>,
  update: Update,
  options: Record<string, unknown>,
) => {
  const match = docs.find((doc) => matchesFilter(doc, filter));
  if (match) {
    Object.assign(match, update.$set ?? {});
    for (const field of Object.keys(update.$unset ?? {})) delete match[field];
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  }
  if (!options.upsert) {
    return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
  }
  const inserted: StoredDoc = { ...(update.$set ?? {}) };
  const key = inserted.singleton_key;
  if (
    typeof key === 'string' &&
    docs.some((doc) => doc.singleton_key === key)
  ) {
    throw Object.assign(
      new Error('E11000 duplicate key error collection: referralprogrammes'),
      { code: 11000 },
    );
  }
  docs.push(inserted);
  return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
};

/**
 * Two boots against ONE collection: two service instances, two fake models,
 * one shared `docs` array — which is what the two Railway services actually
 * are.
 */
const racingProgrammeModel = (
  docs: StoredDoc[],
  beforeWrite: () => Promise<void> = async () => {},
) => ({
  findOne: jest.fn(() => ({ lean: async () => docs[0] ?? null })),
  updateOne: jest.fn(
    async (
      filter: Record<string, unknown>,
      update: Update,
      options: Record<string, unknown> = {},
    ) => {
      await beforeWrite();
      return mongoUpdateOne(docs, filter, update, options);
    },
  ),
});

/**
 * Holds every arrival until `parties` of them are waiting, then releases all.
 *
 * Two boots racing is not two calls one after the other: the duplicate only
 * appears when both processes have read the collection before either has
 * written to it. Without this the test would pass on an implementation that is
 * only safe because the second caller happened to start late.
 */
const arrivalBarrier = (parties: number) => {
  let arrived = 0;
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived >= parties) open();
    await gate;
  };
};

describe('ReferralProgrammeService > drawing the programme start line', () => {
  const originalFlag = process.env.REFERRAL_BONUS_ENABLED;
  const API_BOOT = new Date('2026-09-22T03:00:00.000Z');
  const WORKER_BOOT = new Date('2026-09-22T03:00:05.000Z');
  let reportedError: jest.SpyInstance;

  beforeEach(() => {
    process.env.REFERRAL_BONUS_ENABLED = 'true';
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    reportedError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalFlag === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalFlag;
  });

  it.each([
    ['nothing is stored', []],
    ['the switch is stored off', [{ referral_bonus_enabled: false }]],
  ])(
    'given the Referral bonus switch is off because %s > draws nothing, whatever REFERRAL_BONUS_ENABLED says (#3101)',
    async (_label, initial) => {
      // A service that boots while the bonus is off must not start a clock
      // nobody launched, and must not create the record either. The retired
      // environment variable is set to `true` to prove it no longer counts.
      const docs: StoredDoc[] = (initial as StoredDoc[]).map((d) => ({ ...d }));
      const before = docs.length;
      const prog = racingProgrammeModel(docs);

      const line = await build(feeRateModel(15), prog).ensureStartLine(
        API_BOOT,
      );

      expect(line).toBeNull();
      expect(prog.updateOne).not.toHaveBeenCalled();
      expect(docs).toHaveLength(before);
    },
  );

  it('given a line already exists > leaves it alone', async () => {
    // Pausing and restarting the programme must not move the line that decides
    // which purchases were ever eligible, so this path writes nothing at all.
    const drawnAt = new Date('2026-09-15T00:00:00.000Z');
    const docs: StoredDoc[] = [
      {
        singleton_key: 'referral-programme',
        referral_bonus_enabled: true,
        inviter_bonus_started_at: drawnAt,
      },
    ];
    const prog = racingProgrammeModel(docs);

    const line = await build(feeRateModel(15), prog).ensureStartLine(API_BOOT);

    expect(line).toEqual(drawnAt);
    expect(prog.updateOne).not.toHaveBeenCalled();
    expect(docs).toHaveLength(1);
  });

  it('given an operator turns the switch on for the first time > the save draws the line at once (#3101)', async () => {
    // The switch is a database field now, so no restart follows the change;
    // the save itself is the moment the programme is switched on.
    const docs: StoredDoc[] = [];
    const prog = racingProgrammeModel(docs);
    const before = Date.now();

    await build(feeRateModel(15), prog).save(
      { referral_bonus_enabled: true },
      'ops@gogocash.co',
    );

    expect(docs).toHaveLength(1);
    expect(docs[0].referral_bonus_enabled).toBe(true);
    expect(docs[0].inviter_bonus_started_at).toBeInstanceOf(Date);
    expect(
      (docs[0].inviter_bonus_started_at as Date).getTime(),
    ).toBeGreaterThanOrEqual(before);
  });

  it('given the switch is turned on again later > the save keeps the original line (#3101)', async () => {
    const drawnAt = new Date('2026-09-22T14:27:00.000Z');
    const docs: StoredDoc[] = [
      {
        singleton_key: 'referral-programme',
        referral_bonus_enabled: false,
        inviter_bonus_started_at: drawnAt,
      },
    ];
    const prog = racingProgrammeModel(docs);

    await build(feeRateModel(15), prog).save(
      { referral_bonus_enabled: true },
      'ops@gogocash.co',
    );

    expect(docs).toHaveLength(1);
    expect(docs[0].referral_bonus_enabled).toBe(true);
    expect(docs[0].inviter_bonus_started_at).toEqual(drawnAt);
  });

  it('given a save that leaves the switch off > draws no line (#3101)', async () => {
    const docs: StoredDoc[] = [];
    const prog = racingProgrammeModel(docs);

    await build(feeRateModel(15), prog).save(
      { inviter_max_conversions: 10 },
      'ops@gogocash.co',
    );

    expect(docs[0]?.inviter_bonus_started_at).toBeUndefined();
  });

  it('given the switch is on, no line yet and two concurrent boots > leaves exactly one document and one agreed line', async () => {
    /*
     * Both services boot at once against a record whose switch an operator
     * turned on. A second document here is not cosmetic — every read in this
     * service takes the FIRST document it finds, so the inviter numbers and
     * the start line could come from different records.
     */
    const docs: StoredDoc[] = [
      { singleton_key: 'referral-programme', referral_bonus_enabled: true },
    ];
    const gate = arrivalBarrier(2);
    const api = build(feeRateModel(15), racingProgrammeModel(docs, gate));
    const worker = build(feeRateModel(15), racingProgrammeModel(docs, gate));

    const [fromApi, fromWorker] = await Promise.all([
      api.ensureStartLine(API_BOOT),
      worker.ensureStartLine(WORKER_BOOT),
    ]);

    expect(docs).toHaveLength(1);
    expect(fromApi).toEqual(fromWorker);
    expect(docs[0].inviter_bonus_started_at).toEqual(fromApi);
  });

  it('given a record that predates the singleton key > keys it in place rather than inserting a second', async () => {
    /*
     * Every environment other than production: a settings document already
     * exists because somebody saved wording, and it has no start line and no
     * key. The write has to recognise it, not step around it.
     */
    const docs: StoredDoc[] = [
      { cash_tag_en: 'Always earning', referral_bonus_enabled: true },
    ];
    const gate = arrivalBarrier(2);
    const api = build(feeRateModel(15), racingProgrammeModel(docs, gate));
    const worker = build(feeRateModel(15), racingProgrammeModel(docs, gate));

    const [fromApi, fromWorker] = await Promise.all([
      api.ensureStartLine(API_BOOT),
      worker.ensureStartLine(WORKER_BOOT),
    ]);

    expect(docs).toHaveLength(1);
    expect(docs[0].cash_tag_en).toBe('Always earning');
    expect(docs[0].singleton_key).toBe('referral-programme');
    expect(fromApi).toEqual(fromWorker);
    expect(docs[0].inviter_bonus_started_at).toEqual(fromApi);
  });

  it('given the other process won the insert > adopts its line instead of throwing', async () => {
    /*
     * The tie the unique index settles, as the database reports it. Both
     * processes read an empty collection; the other one inserted first, so this
     * insert lands on the index and comes back E11000 — by which time the
     * winner's document is readable, which is the whole answer.
     */
    const winnersLine = new Date('2026-09-22T02:59:59.000Z');
    // The switch is on; the record has no key and no line yet.
    const docs: StoredDoc[] = [{ referral_bonus_enabled: true }];
    let firstWrite = true;
    const prog = {
      findOne: jest.fn(() => ({ lean: async () => docs[0] ?? null })),
      updateOne: jest.fn(
        async (
          filter: Record<string, unknown>,
          update: Update,
          options: Record<string, unknown> = {},
        ) => {
          if (firstWrite) {
            firstWrite = false;
            Object.assign(docs[0], {
              singleton_key: 'referral-programme',
              inviter_bonus_started_at: winnersLine,
            });
            throw Object.assign(
              new Error('E11000 duplicate key error collection'),
              { code: 11000 },
            );
          }
          return mongoUpdateOne(docs, filter, update, options);
        },
      ),
    };

    const line = await build(feeRateModel(15), prog).ensureStartLine(API_BOOT);

    expect(line).toEqual(winnersLine);
    expect(docs).toHaveLength(1);
  });

  it('given the write fails > reports failure rather than throwing', async () => {
    // This runs during startup. A programme that cannot record its own start
    // line must not stop the application from serving.
    const prog = {
      findOne: jest.fn(() => ({
        lean: async () => ({ referral_bonus_enabled: true }),
      })),
      updateOne: jest.fn(async () => {
        throw new Error('no primary available');
      }),
    };

    const line = await build(feeRateModel(15), prog).ensureStartLine(API_BOOT);

    expect(line).toBeNull();
    expect(reportedError).toHaveBeenCalled();
  });
});

describe('ReferralProgrammeService > drawing the REFERRAL_V2_ENABLED start line (#2586)', () => {
  /*
   * Owner decision 5: friends who joined before the approved rules were
   * switched on stay on the old rules. The line between the two is drawn once,
   * the first time a process sees the switch on, with the same two-write idiom
   * as the bonus start line so two boots cannot leave two documents.
   */
  const originalV2 = process.env.REFERRAL_V2_ENABLED;
  const originalBonus = process.env.REFERRAL_BONUS_ENABLED;
  const API_BOOT = new Date('2026-10-01T03:00:00.000Z');
  const WORKER_BOOT = new Date('2026-10-01T03:00:05.000Z');
  let reportedError: jest.SpyInstance;

  beforeEach(() => {
    process.env.REFERRAL_V2_ENABLED = 'true';
    delete process.env.REFERRAL_BONUS_ENABLED;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    reportedError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalV2 === undefined) delete process.env.REFERRAL_V2_ENABLED;
    else process.env.REFERRAL_V2_ENABLED = originalV2;
    if (originalBonus === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
    else process.env.REFERRAL_BONUS_ENABLED = originalBonus;
  });

  it.each([undefined, 'false', 'TRUE', ' true'])(
    'given REFERRAL_V2_ENABLED=%p > draws nothing',
    async (raw) => {
      if (raw === undefined) delete process.env.REFERRAL_V2_ENABLED;
      else process.env.REFERRAL_V2_ENABLED = raw;
      const docs: StoredDoc[] = [];
      const prog = racingProgrammeModel(docs);

      const line = await build(
        feeRateModel(15),
        prog,
      ).ensureReferralV2StartLine(API_BOOT);

      expect(line).toBeNull();
      expect(prog.updateOne).not.toHaveBeenCalled();
      expect(docs).toHaveLength(0);
    },
  );

  it('given the switch is on > draws the line at the moment it was first seen', async () => {
    const docs: StoredDoc[] = [];

    const line = await build(
      feeRateModel(15),
      racingProgrammeModel(docs),
    ).ensureReferralV2StartLine(API_BOOT);

    expect(line).toEqual(API_BOOT);
    expect(docs).toEqual([
      { singleton_key: 'referral-programme', referral_v2_started_at: API_BOOT },
    ]);
  });

  it('given a line already exists > never moves it', async () => {
    const drawnAt = new Date('2026-09-30T00:00:00.000Z');
    const docs: StoredDoc[] = [
      { singleton_key: 'referral-programme', referral_v2_started_at: drawnAt },
    ];
    const prog = racingProgrammeModel(docs);

    const line = await build(feeRateModel(15), prog).ensureReferralV2StartLine(
      API_BOOT,
    );

    expect(line).toEqual(drawnAt);
    expect(prog.updateOne).not.toHaveBeenCalled();
  });

  it('given the bonus line exists > draws its own line without touching the bonus line', async () => {
    const bonusLine = new Date('2026-09-22T14:27:02.000Z');
    const docs: StoredDoc[] = [
      {
        singleton_key: 'referral-programme',
        inviter_bonus_started_at: bonusLine,
      },
    ];

    await build(
      feeRateModel(15),
      racingProgrammeModel(docs),
    ).ensureReferralV2StartLine(API_BOOT);

    expect(docs).toEqual([
      {
        singleton_key: 'referral-programme',
        inviter_bonus_started_at: bonusLine,
        referral_v2_started_at: API_BOOT,
      },
    ]);
  });

  it('given two concurrent boots on an empty collection > one document, one agreed line', async () => {
    const docs: StoredDoc[] = [];
    const gate = arrivalBarrier(2);
    const api = build(feeRateModel(15), racingProgrammeModel(docs, gate));
    const worker = build(feeRateModel(15), racingProgrammeModel(docs, gate));

    const [fromApi, fromWorker] = await Promise.all([
      api.ensureReferralV2StartLine(API_BOOT),
      worker.ensureReferralV2StartLine(WORKER_BOOT),
    ]);

    expect(docs).toHaveLength(1);
    expect(fromApi).toEqual(fromWorker);
    expect(docs[0].referral_v2_started_at).toEqual(fromApi);
  });

  it('given the write fails > reports failure rather than throwing', async () => {
    const prog = {
      findOne: jest.fn(() => ({ lean: async () => null })),
      updateOne: jest.fn(async () => {
        throw new Error('no primary available');
      }),
    };

    const line = await build(feeRateModel(15), prog).ensureReferralV2StartLine(
      API_BOOT,
    );

    expect(line).toBeNull();
    expect(reportedError).toHaveBeenCalled();
  });

  it('draws the line at boot', async () => {
    const docs: StoredDoc[] = [];
    const service = build(feeRateModel(15), racingProgrammeModel(docs));

    await service.onModuleInit();

    expect(docs[0]?.referral_v2_started_at).toBeInstanceOf(Date);
  });
});
