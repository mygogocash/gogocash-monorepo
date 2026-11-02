import { BadRequestException } from '@nestjs/common';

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

function transactionalProgramme(stored: Record<string, unknown> | null) {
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
  return { prog, sessions, updateOne };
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
    feeRateModel(percent) as never,
    prog as never,
    audit as never,
  );

type AuditEvent = {
  actor_type: string;
  actor_id: string;
  actor_label: string;
  action: string;
  entity_type: string;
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
    const { prog, updateOne } = transactionalProgramme({
      // A ceiling the rules refuse today, and a period that ends before it
      // starts: either one alone would refuse any other save.
      inviter_max_conversions: 0,
      bonus_period_starts_at: new Date('2026-11-10T00:00:00.000Z'),
      bonus_period_ends_at: new Date('2026-11-01T00:00:00.000Z'),
    });
    const audit = activity();

    await build(prog, audit).save({ referral_bonus_paused: true }, ACTOR);

    const [, update] = updateOne.mock.calls[0];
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
