import { SchedulerHealthyDigestService } from './scheduler-healthy-digest.service';

const MINUTE = 60_000;
const now = new Date('2026-09-03T01:20:00.000Z');

function harness(
  docs: Record<string, unknown>[],
  flows: Record<string, unknown>[] = [],
  dispatchStatus = 'sent',
) {
  const lean = jest.fn().mockResolvedValue(docs);
  const flowLean = jest.fn().mockResolvedValue(flows);
  const dispatch = jest.fn().mockResolvedValue({ status: dispatchStatus });
  const service = new SchedulerHealthyDigestService(
    { find: () => ({ lean }) } as never,
    { find: () => ({ lean: flowLean }) } as never,
    { dispatch } as never,
  );
  return { service, dispatch };
}

const beat = (overrides: Record<string, unknown> = {}) => ({
  _id: 'gogocash-worker',
  beat_at: new Date(now.getTime() - MINUTE),
  owner_token: 'a1b2c3d4e5f6',
  ...overrides,
});

const okFlow = (id: string) => ({
  _id: id,
  last_run_at: new Date(now.getTime() - 60 * MINUTE),
  last_outcome: 'ok',
  last_ok_at: new Date(now.getTime() - 60 * MINUTE),
});

/**
 * The dead man's switch. `SchedulerHeartbeatWatchdogService` alarms when the
 * scheduler dies, and that alarm has a hole: most of the alerting runs on the
 * machine it reports on. This note inverts the signal — it arrives while things
 * are FINE, so its ABSENCE is the warning.
 */
describe('SchedulerHealthyDigestService', () => {
  it('reports the machine and its last check-in in Bangkok time', async () => {
    const { service, dispatch } = harness([beat()]);
    await expect(service.sendIfHealthy(now)).resolves.toBe('sent');

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.scheduler.heartbeat_healthy',
        vars: expect.objectContaining({
          occurredAt: new Date(now.getTime() - MINUTE).toISOString(),
          machine: 'gogocash-worker',
        }),
      }),
    );
  });

  /**
   * The whole point. A stale heartbeat must produce SILENCE, not a note saying
   * everything is fine — the stale alarm is already firing, and a cheerful
   * email beside it would be the most misleading thing this system could send.
   */
  it('says nothing when the heartbeat is stale', async () => {
    const { service, dispatch } = harness([
      beat({ beat_at: new Date(now.getTime() - 90 * MINUTE) }),
    ]);
    await expect(service.sendIfHealthy(now)).resolves.toBe('not_healthy');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('says nothing when no machine has ever checked in', async () => {
    const { service, dispatch } = harness([]);
    await expect(service.sendIfHealthy(now)).resolves.toBe('not_healthy');
    expect(dispatch).not.toHaveBeenCalled();
  });

  /** Two live owners is the conflict alarm's case, and it is not "fine". */
  it('says nothing while two owners are both alive', async () => {
    const { service, dispatch } = harness([
      beat(),
      beat({ _id: 'gogocash-api' }),
    ]);
    await expect(service.sendIfHealthy(now)).resolves.toBe('not_healthy');
    expect(dispatch).not.toHaveBeenCalled();
  });

  /** One note per Bangkok day, so replicas cannot each send a copy. */
  it('is one occurrence per Bangkok day', async () => {
    const { service, dispatch } = harness([beat()]);
    await service.sendIfHealthy(now);
    expect(dispatch.mock.calls[0][0].occurrenceId).toBe(
      'scheduler-healthy:03-09-2026',
    );
  });

  /** Never the owner token: a claim credential, not a display field. */
  it('never puts the owner token in the note', async () => {
    const { service, dispatch } = harness([beat()]);
    await service.sendIfHealthy(now);
    expect(JSON.stringify(dispatch.mock.calls[0][0])).not.toContain(
      'a1b2c3d4e5f6',
    );
  });
});

describe('SchedulerHealthyDigestService flow reporting', () => {
  it('counts every flow fine when all four are healthy', async () => {
    const { service, dispatch } = harness(
      [beat()],
      [
        okFlow('monthly_ranking_payout'),
        okFlow('daily_points'),
        okFlow('purchase_pull'),
      ],
    );
    await service.sendIfHealthy(now);

    const vars = dispatch.mock.calls[0][0].vars;
    expect(vars.count).toBe('4');
    expect(vars.brands).toBe('4');
    expect(vars.failures).toBeUndefined();
  });

  /** The shape the operator drew: 3/4, the broken one named with its reason. */
  it('names the broken flow and drops it from the working list', async () => {
    const { service, dispatch } = harness(
      [beat()],
      [
        okFlow('monthly_ranking_payout'),
        {
          _id: 'daily_points',
          last_run_at: new Date(now.getTime() - 120 * MINUTE),
          last_outcome: 'failed',
          last_error: 'mongo timed out',
        },
        okFlow('purchase_pull'),
      ],
    );
    await service.sendIfHealthy(now);

    const vars = dispatch.mock.calls[0][0].vars;
    expect(vars.count).toBe('3');
    expect(vars.brands).toBe('4');
    expect(vars.failures).toContain('Daily points');
    expect(vars.failures).toContain('mongo timed out');
    expect(vars.items).not.toContain('Daily points');
    expect(vars.items).toContain('Monthly ranking payouts');
    expect(vars.machineAction).toBeTruthy();
  });

  /**
   * A flow that has not run for far longer than its schedule allows failed
   * SILENTLY — nothing threw, it simply stopped being scheduled. That is the
   * mode a last_outcome check alone cannot see.
   */
  it('treats a flow that stopped running as broken', async () => {
    const { service, dispatch } = harness(
      [beat()],
      [
        okFlow('monthly_ranking_payout'),
        {
          _id: 'daily_points',
          last_run_at: new Date(now.getTime() - 5 * 24 * 60 * MINUTE),
          last_outcome: 'ok',
        },
        okFlow('purchase_pull'),
      ],
    );
    await service.sendIfHealthy(now);

    const vars = dispatch.mock.calls[0][0].vars;
    expect(vars.count).toBe('3');
    expect(vars.failures).toContain('has not run');
  });

  /**
   * The monthly payout is due once a month. Calling it broken on the other
   * thirty days would cry wolf daily until nobody read the note at all.
   */
  it('does not call the monthly payout broken between its runs', async () => {
    const { service, dispatch } = harness(
      [beat()],
      [
        {
          _id: 'monthly_ranking_payout',
          last_run_at: new Date(now.getTime() - 20 * 24 * 60 * MINUTE),
          last_outcome: 'ok',
        },
        okFlow('daily_points'),
        okFlow('purchase_pull'),
      ],
    );
    await service.sendIfHealthy(now);

    expect(dispatch.mock.calls[0][0].vars.count).toBe('4');
  });

  /** A flow with no record is not an outage — it has simply never run. */
  it('reports a never-recorded flow as waiting, not broken', async () => {
    const { service, dispatch } = harness(
      [beat()],
      [okFlow('daily_points'), okFlow('purchase_pull')],
    );
    await service.sendIfHealthy(now);

    expect(dispatch.mock.calls[0][0].vars.count).toBe('4');
  });
});
