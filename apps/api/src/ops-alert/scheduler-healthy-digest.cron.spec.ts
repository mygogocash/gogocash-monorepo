import { SchedulerHealthyDigestCron } from './scheduler-healthy-digest.cron';
import type { SchedulerHealthyDigestResult } from './scheduler-healthy-digest.service';

function build(result: SchedulerHealthyDigestResult) {
  const digest = { sendIfHealthy: jest.fn().mockResolvedValue(result) };
  const heartbeat = { ping: jest.fn().mockResolvedValue('pinged') };
  const cron = new SchedulerHealthyDigestCron(
    digest as never,
    heartbeat as never,
  );
  return { cron, digest, heartbeat };
}

/**
 * When the outside monitor is told we are alive.
 *
 * The rule is exact: the ping means "today's note reached the operator". Any
 * looser reading breaks the mechanism — a ping sent when the note did NOT go
 * out is a machine reporting its own health from inside, which is the failure
 * this whole arrangement exists to escape.
 */
describe('SchedulerHealthyDigestCron heartbeat ping', () => {
  const original = process.env.SCHEDULER_WATCHDOG_ENABLED;
  afterEach(() => {
    process.env.SCHEDULER_WATCHDOG_ENABLED = original;
    if (original === undefined) delete process.env.SCHEDULER_WATCHDOG_ENABLED;
  });

  it('pings after the note is actually sent', async () => {
    const { cron, heartbeat } = build('sent');
    await cron.run();
    expect(heartbeat.ping).toHaveBeenCalledTimes(1);
  });

  /**
   * `not_healthy` means the scheduler is in the stale or conflicted state, and
   * the note is deliberately withheld. The operator gets no note that morning,
   * so the outside monitor must ALSO fire — the operator asked to be told when
   * the note does not arrive, whatever the reason.
   */
  it('stays silent when the note was withheld or failed', async () => {
    for (const result of ['not_healthy', 'failed'] as const) {
      const { cron, heartbeat } = build(result);
      await cron.run();
      expect(heartbeat.ping).not.toHaveBeenCalled();
    }
  });

  /** The kill switch stops the whole tick, ping included. */
  it('does not ping when the watchdog is switched off', async () => {
    process.env.SCHEDULER_WATCHDOG_ENABLED = 'false';
    const { cron, digest, heartbeat } = build('sent');

    await cron.run();

    expect(digest.sendIfHealthy).not.toHaveBeenCalled();
    expect(heartbeat.ping).not.toHaveBeenCalled();
  });

  /**
   * The note is already delivered by the time the ping runs. A ping that threw
   * and escaped would be logged as a failed digest tick, reporting a problem
   * with the note that does not exist.
   */
  it('survives a ping that throws', async () => {
    const { cron, heartbeat } = build('sent');
    heartbeat.ping.mockRejectedValue(new Error('network gone'));

    await expect(cron.run()).resolves.toBeUndefined();
  });
});
