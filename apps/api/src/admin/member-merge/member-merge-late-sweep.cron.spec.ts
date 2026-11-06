import { Types } from 'mongoose';

import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';
import { audienceForOpsAlert } from 'src/ops-alert/ops-alert-audience';
import {
  MEMBER_MERGE_LATE_SWEEP_ALERT,
  MemberMergeLateSweepCron,
} from './member-merge-late-sweep.cron';

/**
 * #4336 slice B2 review M1: the schedule around the late sweep. The sweep
 * itself, on a real replica set, is in
 * `member-merge-record-movers.mongo.integration.spec.ts`.
 */
const NOW = new Date('2026-11-06T05:00:00.000Z');

function cron(
  options: { due?: boolean; sweepFails?: boolean; claimFails?: boolean } = {},
) {
  let handed = false;
  const findOneAndUpdate = jest.fn(async () => {
    if (options.claimFails) throw new Error('store down');
    if (!options.due || handed) return null;
    handed = true;
    return {
      _id: new Types.ObjectId(),
      merge_id: 'merge-1',
      kept_user_id: new Types.ObjectId(),
      closed_user_id: new Types.ObjectId(),
      late_sweep_attempts: 1,
    };
  });
  const updateOne = jest.fn(async () => ({ matchedCount: 1 }));
  const conversionsFind = jest.fn(() => ({
    toArray: async () => {
      if (options.sweepFails) throw new Error('store down');
      return [];
    },
  }));
  const dispatch = jest.fn(async () => ({ status: 'sent' as const }));
  const instance = new MemberMergeLateSweepCron(
    { collection: { findOneAndUpdate, updateOne } } as never,
    {
      collection: {
        findOne: jest.fn(async () => ({ _id: new Types.ObjectId() })),
      },
    } as never,
    { collection: { find: conversionsFind } } as never,
    { dispatch } as never,
  );
  return { instance, findOneAndUpdate, updateOne, dispatch };
}

describe('member merge late sweep schedule (#4336 slice B2 review M1)', () => {
  const saved = {
    cron: process.env.CRON_ENABLED,
    merge: process.env.MEMBER_MERGE_ENABLED,
  };
  beforeEach(() => {
    delete process.env.CRON_ENABLED;
    process.env.MEMBER_MERGE_ENABLED = '1';
  });
  afterAll(() => {
    for (const [key, value] of [
      ['CRON_ENABLED', saved.cron],
      ['MEMBER_MERGE_ENABLED', saved.merge],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('does nothing on a stack that does not own the crons', async () => {
    process.env.CRON_ENABLED = 'false';
    const { instance, findOneAndUpdate } = cron({ due: true });
    await instance.run(NOW);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('does nothing while merging is switched off', async () => {
    process.env.MEMBER_MERGE_ENABLED = '0';
    const { instance, findOneAndUpdate } = cron({ due: true });
    await instance.run(NOW);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('sweeps a due record and sends no alert when it is clean', async () => {
    const { instance, findOneAndUpdate, updateOne, dispatch } = cron({
      due: true,
    });
    await instance.run(NOW);
    expect(findOneAndUpdate).toHaveBeenCalled();
    expect(updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ late_sweep_lease_token: expect.any(String) }),
      expect.objectContaining({
        $set: expect.objectContaining({ late_sweep_due: false }),
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('a failed sweep sends one ops alert a Bangkok day, with counts only', async () => {
    const { instance, dispatch } = cron({ due: true, sweepFails: true });
    await instance.run(NOW);
    expect(dispatch).toHaveBeenCalledWith({
      event: MEMBER_MERGE_LATE_SWEEP_ALERT,
      occurrenceId: 'member-merge-late-sweep:2026-11-06',
      vars: { count: '1', occurredAt: NOW.toISOString() },
      batchSize: 1,
    });
  });

  it('a run that cannot even claim a record alerts too, and never throws', async () => {
    const { instance, dispatch } = cron({ claimFails: true });
    await expect(instance.run(NOW)).resolves.toBeUndefined();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('the alert is a declared ops alert for Super Admins', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain(MEMBER_MERGE_LATE_SWEEP_ALERT);
    expect(audienceForOpsAlert(MEMBER_MERGE_LATE_SWEEP_ALERT)).toEqual([
      'superadmin',
    ]);
  });
});
