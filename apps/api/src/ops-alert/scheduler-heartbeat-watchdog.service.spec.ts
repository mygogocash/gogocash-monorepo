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
      { find } as never,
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

  /**
   * Migration program P1 step 2: SCHEDULER_EXPECTED_OWNER_NAME names the one
   * owner this environment expects. Unset, every case above behaves as
   * before. Set, an owner that never beat (the empty collection the watchdog
   * deliberately ignored) or a fresh owner that is not the expected one pages,
   * after the expected owner has been missing for one staleness window.
   */
  describe('SCHEDULER_EXPECTED_OWNER_NAME', () => {
    const EXPECTED = { SCHEDULER_EXPECTED_OWNER_NAME: 'gogocash-nest-worker' };
    const later = (ms: number) => new Date(NOW.getTime() + ms);

    it('given the expected owner beating alone > then healthy', async () => {
      const { service, dispatch } = build([
        {
          _id: 'gogocash-nest-worker',
          owner_token: 'aaaa1111',
          beat_at: fresh(30_000),
        },
        { _id: 'gogocash-worker', owner_token: 'dddd4444', beat_at: stale() },
      ]);
      await expect(service.checkAndAlert(NOW, EXPECTED)).resolves.toBe(
        'healthy',
      );
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('given an expected owner that never beat (empty collection) > then waits one staleness window, then pages, day-bucketed', async () => {
      const { service, dispatch } = build([]);
      await expect(service.checkAndAlert(NOW, EXPECTED)).resolves.toBe(
        'awaiting_expected_owner',
      );
      expect(dispatch).not.toHaveBeenCalled();

      await expect(
        service.checkAndAlert(
          later(SCHEDULER_HEARTBEAT_STALE_AFTER_MS),
          EXPECTED,
        ),
      ).resolves.toBe('owner_missing_alerted');
      expect(dispatch).toHaveBeenCalledWith({
        event: 'ops.scheduler.heartbeat_owner_missing',
        occurrenceId: 'owner-missing:gogocash-nest-worker:2026-08-16',
        vars: {
          machine: 'gogocash-nest-worker',
          count: '0',
        },
      });
    });

    it('given another owner beating in place of the expected one > then pages naming both, never a token', async () => {
      const second = later(SCHEDULER_HEARTBEAT_STALE_AFTER_MS);
      const docsAt = (at: Date) => [
        {
          _id: 'gogocash-worker',
          owner_token: 'bbbb2222-x',
          beat_at: new Date(at.getTime() - 10_000),
        },
        {
          _id: 'gogocash-nest-worker',
          owner_token: 'cccc3333-x',
          beat_at: stale(),
        },
      ];
      const lean = jest
        .fn()
        .mockResolvedValueOnce(docsAt(NOW))
        .mockResolvedValueOnce(docsAt(second));
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const service = new SchedulerHeartbeatWatchdogService(
        { find: () => ({ lean }) } as never,
        { dispatch } as never,
      );

      await expect(service.checkAndAlert(NOW, EXPECTED)).resolves.toBe(
        'awaiting_expected_owner',
      );
      await expect(service.checkAndAlert(second, EXPECTED)).resolves.toBe(
        'owner_missing_alerted',
      );
      const [{ vars }] = dispatch.mock.calls[0];
      expect(vars).toEqual({
        machine: 'gogocash-nest-worker',
        occurredAt: stale().toISOString(),
        items: 'gogocash-worker',
        count: '1',
      });
      expect(JSON.stringify(vars)).not.toMatch(/bbbb2222|cccc3333/);
    });

    it('given the expected owner returns inside the window > then the episode resets and nothing pages', async () => {
      const lean = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            _id: 'gogocash-nest-worker',
            owner_token: 'aaaa1111',
            beat_at: later(60_000),
          },
        ])
        .mockResolvedValueOnce([]);
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const service = new SchedulerHeartbeatWatchdogService(
        { find: () => ({ lean }) } as never,
        { dispatch } as never,
      );

      await expect(service.checkAndAlert(NOW, EXPECTED)).resolves.toBe(
        'awaiting_expected_owner',
      );
      await expect(
        service.checkAndAlert(later(2 * 60_000), EXPECTED),
      ).resolves.toBe('healthy');
      // A new episode starts its own window rather than inheriting the first.
      await expect(
        service.checkAndAlert(
          later(SCHEDULER_HEARTBEAT_STALE_AFTER_MS + 60_000),
          EXPECTED,
        ),
      ).resolves.toBe('awaiting_expected_owner');
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('given nothing fresh but old documents > then the stale alarm fires at once, exactly as without an expectation', async () => {
      const latestBeat = stale();
      const { service, dispatch } = build([
        {
          _id: 'gogocash-worker',
          owner_token: 'aaaa1111-x',
          beat_at: latestBeat,
        },
      ]);
      await expect(service.checkAndAlert(NOW, EXPECTED)).resolves.toBe(
        'stale_alerted',
      );
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'ops.scheduler.heartbeat_stale' }),
      );
    });

    it('given two fresh owners > then the conflict alarm, exactly as without an expectation', async () => {
      const { service } = build([
        {
          _id: 'gogocash-nest-worker',
          owner_token: 'aaaa1111-x',
          beat_at: fresh(10_000),
        },
        {
          _id: 'gogocash-worker',
          owner_token: 'bbbb2222-x',
          beat_at: fresh(20_000),
        },
      ]);
      await expect(service.checkAndAlert(NOW, EXPECTED)).resolves.toBe(
        'conflict_alerted',
      );
    });

    it.each([{}, { SCHEDULER_EXPECTED_OWNER_NAME: '   ' }])(
      'given no expectation (%j) > then an empty collection stays silent, as before',
      async (env) => {
        const { service, dispatch } = build([]);
        await service.checkAndAlert(NOW, env);
        await expect(
          service.checkAndAlert(later(SCHEDULER_HEARTBEAT_STALE_AFTER_MS), env),
        ).resolves.toBe('no_heartbeat_document');
        expect(dispatch).not.toHaveBeenCalled();
      },
    );
  });
});
