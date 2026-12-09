import { BadRequestException } from '@nestjs/common';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoReferralProgrammeAdapter } from './referral-programme.mongo.adapter';
import { ReferralProgrammeService } from './referral-programme.service';

/**
 * #2598 — the ceiling (`inviter_max_conversions`) and the window
 * (`friend_purchase_window_days`) are operator settings, so a change to either
 * has to leave a trail an auditor can read without opening the database: who,
 * which setting, from what, to what, and when. The trail and the setting commit
 * in one transaction, so a change can never exist without its record.
 */

type Update = {
  $set?: Record<string, unknown>;
  $unset?: Record<string, unknown>;
};

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co', role: 'superadmin' };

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

/**
 * `writeBefore` is the document the hold's own write replaces (#3960 F1). It
 * defaults to the stored record; a test that races two saves gives it a
 * value other than the one `findOne` read earlier.
 */
function transactionalProgramme(
  stored: Record<string, unknown> | null,
  writeBefore: Record<string, unknown> | null = stored,
) {
  const findOneAndUpdate = jest.fn(
    (
      _filter: Record<string, unknown>,
      _update: Update,
      _options: Record<string, unknown>,
    ) => ({ lean: async () => writeBefore }),
  );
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
  const sessions: { committed: boolean; ended: boolean }[] = [];
  const prog = {
    findOne: jest.fn(() => ({ lean: async () => stored })),
    updateOne,
    findOneAndUpdate,
    db: {
      startSession: jest.fn(async () => {
        const session = {
          committed: false,
          ended: false,
          withTransaction: jest.fn(async (fn: () => Promise<unknown>) => {
            await fn();
            session.committed = true;
          }),
          endSession: jest.fn(async () => {
            session.ended = true;
          }),
        };
        sessions.push(session);
        return session;
      }),
    },
  };
  return { prog, sessions, updateOne, findOneAndUpdate };
}

const activity = () => ({
  appendRequired: jest.fn(
    async (_event: Record<string, unknown>, _session?: unknown) => undefined,
  ),
});

const build = (
  prog: unknown,
  audit: { appendRequired: jest.Mock },
  percent: unknown = 15,
) =>
  new ReferralProgrammeService(
    new MongoReferralProgrammeAdapter(
      feeRateModel(percent) as never,
      prog as never,
    ),
    new MongoTransactionAdapter((prog as { db: unknown }).db as never),
    audit as never,
  );

type AuditEvent = {
  actor_type: string;
  actor_id: string;
  actor_label: string;
  action: string;
  entity_type: string;
  summary: string;
  occurred_at: Date;
  metadata: { changes: { field: string; from: unknown; to: unknown }[] };
};

const firstEvent = (audit: { appendRequired: jest.Mock }) =>
  audit.appendRequired.mock.calls[0] as [AuditEvent, unknown];

describe('ReferralProgrammeService > audit trail (#2598)', () => {
  it('given the ceiling and window change > records who, what, from, to and when', async () => {
    const { prog, updateOne } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save(
      { inviter_max_conversions: 12, friend_purchase_window_days: 60 },
      ACTOR,
    );

    expect(audit.appendRequired).toHaveBeenCalledTimes(1);
    const [event, session] = firstEvent(audit);
    expect(event).toMatchObject({
      actor_type: 'admin',
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'referral_programme.updated',
      entity_type: 'referral_programme',
    });
    expect(event.occurred_at).toBeInstanceOf(Date);
    // From the values the engine was running on (the shipped defaults, since
    // nothing was stored) to what the operator typed.
    expect(event.metadata.changes).toEqual([
      { field: 'inviter_max_conversions', from: 10, to: 12 },
      { field: 'friend_purchase_window_days', from: 90, to: 60 },
    ]);
    // Same session as the setting write: they commit together.
    expect(session).toBeDefined();
    const [, , options] = updateOne.mock.calls[0];
    expect(options).toMatchObject({ upsert: true, session });
  });

  it('given a stored value > reports that value as the from, not the default', async () => {
    const { prog } = transactionalProgramme({ inviter_max_conversions: 8 });
    const audit = activity();

    await build(prog, audit).save({ inviter_max_conversions: 5 }, ACTOR);

    expect(firstEvent(audit)[0].metadata.changes).toEqual([
      { field: 'inviter_max_conversions', from: 8, to: 5 },
    ]);
  });

  it('given a save that changes nothing > writes no audit entry (idempotent)', async () => {
    const { prog } = transactionalProgramme({
      inviter_max_conversions: 10,
      friend_purchase_window_days: 90,
    });
    const audit = activity();

    await build(prog, audit).save(
      { inviter_max_conversions: 10, friend_purchase_window_days: 90 },
      ACTOR,
    );
    await build(prog, audit).save(
      { inviter_max_conversions: 10, friend_purchase_window_days: 90 },
      ACTOR,
    );

    expect(audit.appendRequired).not.toHaveBeenCalled();
  });

  it('given an invalid ceiling or window > refuses before writing or auditing', async () => {
    const { prog, updateOne } = transactionalProgramme(null);
    const audit = activity();

    await expect(
      build(prog, audit).save({ inviter_max_conversions: 0 }, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build(prog, audit).save({ friend_purchase_window_days: 1.5 }, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(updateOne).not.toHaveBeenCalled();
    expect(audit.appendRequired).not.toHaveBeenCalled();
  });

  it('given the audit write fails > the save fails too and nothing commits', async () => {
    const { prog, sessions } = transactionalProgramme(null);
    const audit = {
      appendRequired: jest.fn(async () => {
        throw new Error('audit collection unavailable');
      }),
    };

    await expect(
      build(prog, audit).save({ inviter_max_conversions: 12 }, ACTOR),
    ).rejects.toThrow('audit collection unavailable');
    expect(sessions[0].committed).toBe(false);
    expect(sessions[0].ended).toBe(true);
  });

  it('given the brake flips > records it as a boolean change', async () => {
    const { prog } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save({ referral_bonus_paused: true }, ACTOR);

    expect(firstEvent(audit)[0].metadata.changes).toEqual([
      { field: 'referral_bonus_paused', from: false, to: true },
    ]);
  });

  it("given stored numbers and a period that fail today's rules > a hold saved alone still saves, writes only the hold, and audits only the hold (#5241)", async () => {
    const { prog, updateOne, findOneAndUpdate } = transactionalProgramme({
      // A ceiling the rules refuse today, and a period that ends before it
      // starts: either one alone would refuse any other save.
      inviter_max_conversions: 0,
      bonus_period_starts_at: new Date('2026-11-10T00:00:00.000Z'),
      bonus_period_ends_at: new Date('2026-11-01T00:00:00.000Z'),
    });
    const audit = activity();

    await build(prog, audit).save({ referral_bonus_paused: true }, ACTOR);

    expect(updateOne).not.toHaveBeenCalled();
    const [, update] = findOneAndUpdate.mock.calls[0];
    expect(update.$set).toEqual({
      referral_bonus_paused: true,
      updated_by: ACTOR.label,
    });
    expect(firstEvent(audit)[0].metadata.changes).toEqual([
      { field: 'referral_bonus_paused', from: false, to: true },
    ]);
  });

  it('given the Referral bonus switch is turned on > records who did it, from off to on (#3101)', async () => {
    const { prog, updateOne } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save({ referral_bonus_enabled: true }, ACTOR);

    const [event] = firstEvent(audit);
    expect(event).toMatchObject({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'referral_programme.updated',
    });
    expect(event.occurred_at).toBeInstanceOf(Date);
    expect(event.metadata.changes).toEqual([
      { field: 'referral_bonus_enabled', from: false, to: true },
    ]);
    // Stored as a boolean, not run through the numeric branch.
    expect(updateOne.mock.calls[0][1].$set).toMatchObject({
      referral_bonus_enabled: true,
    });
  });

  it('given the Referral bonus switch is turned off > records it, and stores false rather than dropping it (#3101)', async () => {
    const { prog, updateOne } = transactionalProgramme({
      referral_bonus_enabled: true,
    });
    const audit = activity();

    await build(prog, audit).save({ referral_bonus_enabled: false }, ACTOR);

    expect(firstEvent(audit)[0].metadata.changes).toEqual([
      { field: 'referral_bonus_enabled', from: true, to: false },
    ]);
    expect(updateOne.mock.calls[0][1].$set).toMatchObject({
      referral_bonus_enabled: false,
    });
  });

  it('given a non-boolean switch value > stores nothing for it and audits nothing (#3101)', async () => {
    const { prog, updateOne } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save(
      { referral_bonus_enabled: 'true' as never },
      ACTOR,
    );

    expect(audit.appendRequired).not.toHaveBeenCalled();
    expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
      'referral_bonus_enabled',
    );
  });

  it('given a wording-only save > the audit names the sentence, not a number', async () => {
    const { prog } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save(
      {
        cash_lead_en: 'of the cashback your friend receives',
        cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
      },
      ACTOR,
    );

    const fields = firstEvent(audit)[0].metadata.changes.map((c) => c.field);
    expect(fields).toEqual(['cash_lead_en', 'cash_lead_th']);
  });

  it('given a legacy string actor > still saves and audits under that label', async () => {
    const { prog, updateOne } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save(
      { inviter_max_conversions: 12 },
      'ops@gogocash.co',
    );

    const [, update] = updateOne.mock.calls[0];
    expect(update.$set?.updated_by).toBe('ops@gogocash.co');
    expect(firstEvent(audit)[0].actor_label).toBe('ops@gogocash.co');
  });
});

/**
 * #3960 item 3: page 44's "Pause payouts" reason. It rides on the hold's own
 * `referral_programme.updated` row as `{ field: 'hold_reason', from, to }`,
 * the key and the `changes` path page 71's close and pause reasons use
 * (MarketAvailabilityService), so the activity page shows it with no new
 * renderer. It is never stored on the programme record, and never written
 * into the row's summary (review F3).
 *
 * Review F1: the hold's change is worked out from the document its own write
 * replaced (`findOneAndUpdate`, `returnDocument: 'before'`, in the
 * transaction), not from the read the save made before it.
 */
describe('ReferralProgrammeService > the payouts hold reason (#3960)', () => {
  const REASON_NEEDS_HOLD =
    'Nothing was saved. A reason is saved only with Pause payouts or Resume payouts.';
  const HOLD_WRITE_OPTIONS = { upsert: true, returnDocument: 'before' };

  it.each<[string, boolean, boolean]>([
    ['Pause', false, true],
    ['Resume', true, false],
  ])(
    'given %s with a reason > the reason rides on the same row as the hold',
    async (_label, before, after) => {
      const { prog, updateOne, findOneAndUpdate } = transactionalProgramme({
        referral_bonus_paused: before,
      });
      const audit = activity();

      await build(prog, audit).save(
        {
          referral_bonus_paused: after,
          hold_reason: 'Partner payout file late',
        },
        ACTOR,
      );

      expect(audit.appendRequired).toHaveBeenCalledTimes(1);
      const [event, session] = firstEvent(audit);
      expect(event.action).toBe('referral_programme.updated');
      expect(event.metadata.changes).toEqual([
        { field: 'referral_bonus_paused', from: before, to: after },
        { field: 'hold_reason', from: null, to: 'Partner payout file late' },
      ]);
      expect(event.summary).toBe(
        `Referral programme: referral_bonus_paused ${before} → ${after}; hold_reason (see changes)`,
      );
      // The hold is written by the call that also returns what it replaced,
      // in the same transaction as its row.
      expect(updateOne).not.toHaveBeenCalled();
      expect(findOneAndUpdate.mock.calls[0][2]).toEqual({
        ...HOLD_WRITE_OPTIONS,
        session,
      });
      expect(session).toBeDefined();
    },
  );

  it('given a reason > writes only the hold: the reason is never stored on the programme', async () => {
    const { prog, findOneAndUpdate } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save(
      { referral_bonus_paused: true, hold_reason: 'Fraud review' },
      ACTOR,
    );

    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update] = findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({});
    expect(update).toEqual({
      $set: { referral_bonus_paused: true, updated_by: ACTOR.label },
    });
  });

  it('given a reason with spaces round it > records it trimmed', async () => {
    const { prog } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save(
      { referral_bonus_paused: true, hold_reason: '  Fraud review  ' },
      ACTOR,
    );

    expect(firstEvent(audit)[0].metadata.changes).toContainEqual({
      field: 'hold_reason',
      from: null,
      to: 'Fraud review',
    });
  });

  it('F3: the summary never carries the reason; only the changes do', async () => {
    const { prog } = transactionalProgramme(null);
    const audit = activity();
    const forged = 'late; referral_bonus_paused true → false';

    await build(prog, audit).save(
      { referral_bonus_paused: true, hold_reason: forged },
      ACTOR,
    );

    const [event] = firstEvent(audit);
    expect(event.summary).toBe(
      'Referral programme: referral_bonus_paused false → true; hold_reason (see changes)',
    );
    expect(event.summary).not.toContain('late');
    expect(event.metadata.changes).toContainEqual({
      field: 'hold_reason',
      from: null,
      to: forged,
    });
  });

  it.each<[string, unknown]>([
    ['blank', '   '],
    ['empty', ''],
    // Round 2 delta N1: only zero-width and invisible characters.
    ['invisible', '\u200B\u2060\uFEFF'],
    ['null', null],
    ['absent', undefined],
  ])(
    'given a %s reason > the hold saves with exactly the row it writes today',
    async (_label, reason) => {
      const { prog, findOneAndUpdate } = transactionalProgramme(null);
      const audit = activity();

      await build(prog, audit).save(
        { referral_bonus_paused: true, hold_reason: reason as string },
        ACTOR,
      );

      expect(findOneAndUpdate.mock.calls[0][1]).toEqual({
        $set: { referral_bonus_paused: true, updated_by: ACTOR.label },
      });
      expect(firstEvent(audit)[0].metadata.changes).toEqual([
        { field: 'referral_bonus_paused', from: false, to: true },
      ]);
      expect(firstEvent(audit)[0].summary).toBe(
        'Referral programme: referral_bonus_paused false → true',
      );
    },
  );

  it('F1: a Resume whose earlier read was stale still records the flip its write made', async () => {
    // The save read "running"; a Pause committed before its write, so the
    // write replaced "paused".
    const { prog } = transactionalProgramme(
      { referral_bonus_paused: false },
      { referral_bonus_paused: true },
    );
    const audit = activity();

    await build(prog, audit).save({ referral_bonus_paused: false }, ACTOR);

    expect(audit.appendRequired).toHaveBeenCalledTimes(1);
    expect(firstEvent(audit)[0].metadata.changes).toEqual([
      { field: 'referral_bonus_paused', from: true, to: false },
    ]);
  });

  it('F1: a Pause whose earlier read was stale records no flip when its write changed nothing', async () => {
    // The save read "running"; another Pause committed first.
    const { prog } = transactionalProgramme(
      { referral_bonus_paused: false },
      { referral_bonus_paused: true },
    );
    const audit = activity();

    await build(prog, audit).save({ referral_bonus_paused: true }, ACTOR);

    expect(audit.appendRequired).not.toHaveBeenCalled();
  });

  it('a hold that does not move, with no reason > writes no row', async () => {
    const { prog, findOneAndUpdate } = transactionalProgramme({
      referral_bonus_paused: true,
    });
    const audit = activity();

    await build(prog, audit).save({ referral_bonus_paused: true }, ACTOR);

    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(audit.appendRequired).not.toHaveBeenCalled();
  });

  it('F2: a hold that does not move, with a reason > writes a reason-only row, as page 71 does', async () => {
    const { prog } = transactionalProgramme({ referral_bonus_paused: true });
    const audit = activity();

    await build(prog, audit).save(
      { referral_bonus_paused: true, hold_reason: 'Fraud ring found' },
      ACTOR,
    );

    expect(audit.appendRequired).toHaveBeenCalledTimes(1);
    const [event] = firstEvent(audit);
    expect(event).toMatchObject({
      action: 'referral_programme.updated',
      actor_label: ACTOR.label,
    });
    expect(event.metadata.changes).toEqual([
      { field: 'hold_reason', from: null, to: 'Fraud ring found' },
    ]);
    expect(event.summary).toBe(
      'Referral programme: referral_bonus_paused stays true; hold_reason (see changes)',
    );
  });

  it("given stored numbers, wording and a period that fail today's rules > a hold with a reason still saves (#5241 review M1)", async () => {
    const { prog, findOneAndUpdate } = transactionalProgramme({
      inviter_max_conversions: 0,
      bonus_period_starts_at: new Date('2026-11-10T00:00:00.000Z'),
      bonus_period_ends_at: new Date('2026-11-01T00:00:00.000Z'),
      // An English line with no Thai: a half-translated card.
      cash_tag_en: 'Always earning',
    });
    const audit = activity();

    await build(prog, audit).save(
      { referral_bonus_paused: true, hold_reason: 'Emergency stop' },
      ACTOR,
    );

    expect(findOneAndUpdate.mock.calls[0][1]).toEqual({
      $set: { referral_bonus_paused: true, updated_by: ACTOR.label },
    });
    expect(firstEvent(audit)[0].metadata.changes).toEqual([
      { field: 'referral_bonus_paused', from: false, to: true },
      { field: 'hold_reason', from: null, to: 'Emergency stop' },
    ]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['alone', { hold_reason: 'Why not' }],
    ['with a rule', { hold_reason: 'Why not', inviter_max_conversions: 12 }],
    [
      'with a null hold',
      { hold_reason: 'Why not', referral_bonus_paused: null },
    ],
  ])(
    'given a reason %s, without Pause or Resume > refuses, writes nothing and records nothing',
    async (_label, body) => {
      const { prog, updateOne, findOneAndUpdate, sessions } =
        transactionalProgramme(null);
      const audit = activity();

      const refusal = await build(prog, audit)
        .save(body as never, ACTOR)
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(refusal).toBeInstanceOf(BadRequestException);
      expect((refusal as BadRequestException).getResponse()).toEqual({
        message: REASON_NEEDS_HOLD,
        errors: [
          {
            field: 'hold_reason',
            reason:
              'A reason describes a pause or a resume, so it is saved only with one.',
          },
        ],
      });
      expect(updateOne).not.toHaveBeenCalled();
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(sessions).toHaveLength(0);
      expect(audit.appendRequired).not.toHaveBeenCalled();
    },
  );

  it.each<[string, string]>([
    ['empty', ''],
    ['blank', '   '],
    ['invisible', '\u200B\u200D'],
  ])(
    'F6: given a %s reason alone > it is no reason: not refused, and nothing is recorded',
    async (_label, reason) => {
      const { prog, updateOne } = transactionalProgramme(null);
      const audit = activity();

      await build(prog, audit).save({ hold_reason: reason }, ACTOR);

      // The same empty save as `{}`: only who saved it.
      expect(updateOne.mock.calls[0][1]).toEqual({
        $set: { updated_by: ACTOR.label },
      });
      expect(audit.appendRequired).not.toHaveBeenCalled();
    },
  );

  it('F6: given a blank reason with a rules save > the rule saves and the row names only the rule', async () => {
    const { prog, updateOne } = transactionalProgramme(null);
    const audit = activity();

    await build(prog, audit).save(
      { inviter_max_conversions: 12, hold_reason: '  ' },
      ACTOR,
    );

    expect(updateOne.mock.calls[0][1]).toEqual({
      $set: { inviter_max_conversions: 12, updated_by: ACTOR.label },
    });
    expect(firstEvent(audit)[0].metadata.changes).toEqual([
      { field: 'inviter_max_conversions', from: 10, to: 12 },
    ]);
  });

  it('PIN: given the hold with a reason and another setting > still refused as a hold not saved alone', async () => {
    const { prog, updateOne, findOneAndUpdate } = transactionalProgramme(null);
    const audit = activity();

    await expect(
      build(prog, audit).save(
        {
          referral_bonus_paused: true,
          hold_reason: 'Fraud review',
          inviter_max_cap: 5,
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({
      response: {
        message:
          'Nothing was saved. Pausing or resuming payouts must be saved on its own, without other changes. Reload the page and try again.',
      },
    });
    expect(updateOne).not.toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(audit.appendRequired).not.toHaveBeenCalled();
  });

  it('given the row with the reason is lost > the hold save fails too and nothing commits', async () => {
    const { prog, sessions } = transactionalProgramme(null);
    const audit = {
      appendRequired: jest.fn(async () => {
        throw new Error('audit collection unavailable');
      }),
    };

    await expect(
      build(prog, audit).save(
        { referral_bonus_paused: true, hold_reason: 'Fraud review' },
        ACTOR,
      ),
    ).rejects.toThrow('audit collection unavailable');
    expect(sessions[0].committed).toBe(false);
    expect(sessions[0].ended).toBe(true);
  });
});
