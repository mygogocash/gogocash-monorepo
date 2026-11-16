import { MongoSchedulerHealthAdapter } from './scheduler-health.mongo.adapter';
import { ScheduledFlowHealthService } from './scheduled-flow-health.service';

/**
 * Records whether the WORK happened, which the heartbeat cannot tell you: a
 * worker can be perfectly alive while a job inside it throws every night.
 */
describe('ScheduledFlowHealthService', () => {
  const now = new Date('2026-09-03T03:00:00.000Z');

  function build() {
    const updateOne = jest.fn().mockResolvedValue({});
    const service = new ScheduledFlowHealthService(
      new MongoSchedulerHealthAdapter({} as never, { updateOne } as never),
    );
    return { service, updateOne };
  }

  it('stamps a success, and remembers when it last worked', async () => {
    const { service, updateOne } = build();
    const work = jest.fn().mockResolvedValue('done');

    await expect(service.record('daily_points', work, now)).resolves.toBe(
      'done',
    );

    expect(updateOne).toHaveBeenCalledWith(
      { _id: 'daily_points' },
      {
        $set: {
          last_run_at: now,
          last_outcome: 'ok',
          last_ok_at: now,
          last_error: null,
        },
      },
      { upsert: true },
    );
  });

  /**
   * The job's own failure behaviour must not change. This wraps for reporting
   * only — swallowing here would turn a loud money-path failure into a quiet
   * one, the opposite of the point.
   */
  it('stamps a failure and RE-THROWS, so the job still fails', async () => {
    const { service, updateOne } = build();
    const work = jest.fn().mockRejectedValue(new Error('mongo timed out'));

    await expect(service.record('daily_points', work, now)).rejects.toThrow(
      'mongo timed out',
    );

    const update = updateOne.mock.calls[0][1].$set;
    expect(update.last_outcome).toBe('failed');
    expect(update.last_run_at).toBe(now);
    expect(update.last_error).toBe('mongo timed out');
    // A failure must NOT move last_ok_at, or "broken since" becomes "broken
    // since the last time it broke", which is always just now.
    expect(update.last_ok_at).toBeUndefined();
  });

  /**
   * The reason is written straight into an operator's email. A stack trace or a
   * provider payload there is unreadable at best and a data leak at worst.
   */
  it('shortens the reason and never carries a stack trace', async () => {
    const { service, updateOne } = build();
    const boom = new Error('x'.repeat(500));
    boom.stack = 'Error: secret\n    at Object.<anonymous> (/srv/app.js:1:1)';

    await expect(
      service.record('purchase_pull', () => Promise.reject(boom), now),
    ).rejects.toThrow();

    const reason = updateOne.mock.calls[0][1].$set.last_error as string;
    expect(reason.length).toBeLessThanOrEqual(200);
    expect(reason).not.toContain('at Object.<anonymous>');
  });

  /**
   * Reporting must never break the work it reports on. If the stamp write
   * fails, the job's own result still stands.
   */
  it('never lets a failed stamp break a working job', async () => {
    const updateOne = jest.fn().mockRejectedValue(new Error('mongo down'));
    const service = new ScheduledFlowHealthService(
      new MongoSchedulerHealthAdapter({} as never, { updateOne } as never),
    );

    await expect(
      service.record('daily_points', () => Promise.resolve('done'), now),
    ).resolves.toBe('done');
  });
});
