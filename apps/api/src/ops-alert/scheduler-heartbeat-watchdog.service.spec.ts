import { MongoSchedulerHealthAdapter } from './scheduler-health.mongo.adapter';
import {
  SCHEDULER_HEARTBEAT_STALE_AFTER_MS,
  SchedulerHeartbeatWatchdogService,
} from './scheduler-heartbeat-watchdog.service';

describe('SchedulerHeartbeatWatchdogService', () => {
  const NOW = new Date('2026-08-16T10:00:00.000Z');

  function build(docs: Record<string, unknown>[]) {
    const lean = jest.fn().mockResolvedValue(docs);
    const find = jest.fn().mockReturnValue({ lean });
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new SchedulerHeartbeatWatchdogService(
      new MongoSchedulerHealthAdapter({ find } as never, {} as never),
      { dispatch } as never,
    );
    return { service, dispatch };
  }

  const fresh = (agoMs: number) => new Date(NOW.getTime() - agoMs);
  const stale = () =>
    new Date(NOW.getTime() - SCHEDULER_HEARTBEAT_STALE_AFTER_MS - 1);

  it('given no heartbeat documents > then no alert (worker never provisioned is not an incident)', async () => {
    const { service, dispatch } = build([]);
    await expect(service.checkAndAlert(NOW)).resolves.toBe(
      'no_heartbeat_document',
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given exactly one fresh owner > then healthy, no alert', async () => {
    const { service, dispatch } = build([
      {
        _id: 'gogocash-worker',
        owner_token: 'aaaa1111',
        beat_at: fresh(30_000),
      },
      // A retired stack's old document lingers harmlessly.
      { _id: 'gogocash-api-old', owner_token: 'dddd4444', beat_at: stale() },
    ]);
    await expect(service.checkAndAlert(NOW)).resolves.toBe('healthy');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given every document is stale > then the stale alert fires for the most recent owner, day-bucketed', async () => {
    const latestBeat = stale();
    const { service, dispatch } = build([
      {
        _id: 'gogocash-worker',
        owner_token: 'aaaa1111-x',
        beat_at: latestBeat,
      },
      {
        _id: 'gogocash-api-old',
        owner_token: 'dddd4444-x',
        beat_at: new Date(latestBeat.getTime() - 86_400_000),
      },
    ]);
    await expect(service.checkAndAlert(NOW)).resolves.toBe('stale_alerted');
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.scheduler.heartbeat_stale',
        occurrenceId: `${latestBeat.toISOString()}:2026-08-16`,
        vars: expect.objectContaining({
          items: 'gogocash-worker',
          reference: 'aaaa1111',
        }),
      }),
    );
    // Deterministic: a second tick the same day is the same occurrence, so
    // concurrent watchdogs across services/replicas dedupe on the ledger.
    await service.checkAndAlert(new Date(NOW.getTime() + 5 * 60_000));
    expect(dispatch.mock.calls[1][0].occurrenceId).toBe(
      dispatch.mock.calls[0][0].occurrenceId,
    );
  });

  it('given two fresh owners > then the conflict alert fires with both services named', async () => {
    const { service, dispatch } = build([
      {
        _id: 'gogocash-worker',
        owner_token: 'aaaa1111-x',
        beat_at: fresh(10_000),
      },
      {
        _id: 'gogocash-api',
        owner_token: 'bbbb2222-x',
        beat_at: fresh(20_000),
      },
    ]);
    await expect(service.checkAndAlert(NOW)).resolves.toBe('conflict_alerted');
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.scheduler.heartbeat_conflict',
        occurrenceId: 'conflict:gogocash-api+gogocash-worker:2026-08-16',
        vars: expect.objectContaining({
          items: 'gogocash-api, gogocash-worker',
          reference: 'aaaa1111 vs bbbb2222',
        }),
      }),
    );
  });

  it('a worker restart can never read as a conflict: one service name is one document', async () => {
    // The restart shape under the old design was "same service, new boot
    // UUID, previous beat still fresh" — with service-keyed docs that is one
    // document, hence fresh.length === 1, hence healthy.
    const { service, dispatch } = build([
      {
        _id: 'gogocash-worker',
        owner_token: 'post-restart-token',
        beat_at: fresh(1_000),
      },
    ]);
    await expect(service.checkAndAlert(NOW)).resolves.toBe('healthy');
    expect(dispatch).not.toHaveBeenCalled();
  });
});
