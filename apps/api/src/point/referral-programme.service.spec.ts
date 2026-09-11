import { BadRequestException } from '@nestjs/common';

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

const build = (
  fee: ReturnType<typeof feeRateModel>,
  prog: ReturnType<typeof programmeModel>,
) => new ReferralProgrammeService(fee as never, prog as never);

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
