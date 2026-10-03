import {
  SOLANA_FLOW_STALE_AFTER_MS,
  SolanaFlowHeartbeatService,
  registeredSolanaFlows,
  type SolanaFlowKey,
} from './solana-flow-heartbeat.service';

/**
 * Contract v0 §9.6: per-job heartbeat for the Solana sender, reconciler and
 * watcher. One `scheduled_flow_health` document per loop, the same shape the
 * existing flows write; read by the challenge gate (§7.1 step 5), the sender's
 * watcher gate (§9, D-W6) and the watchdog's stale reader.
 */
describe('SolanaFlowHeartbeatService', () => {
  const NOW = new Date('2026-10-02T06:00:00.000Z');
  const RAIL_ON = { SOLANA_WITHDRAW_ENABLED: 'true' };
  const ALL_FLOWS: readonly SolanaFlowKey[] = [
    'solana_sender',
    'solana_reconciler',
    'solana_watcher',
  ];

  const ago = (ms: number) => new Date(NOW.getTime() - ms);

  function build(
    options: {
      rows?: Record<string, unknown>[];
      row?: Record<string, unknown> | null;
      findError?: Error;
      updateError?: Error;
    } = {},
  ) {
    const updateOne = options.updateError
      ? jest.fn().mockRejectedValue(options.updateError)
      : jest.fn().mockResolvedValue({});
    const findLean = options.findError
      ? jest.fn().mockRejectedValue(options.findError)
      : jest.fn().mockResolvedValue(options.rows ?? []);
    const find = jest.fn().mockReturnValue({ lean: findLean });
    const findOneLean = options.findError
      ? jest.fn().mockRejectedValue(options.findError)
      : jest.fn().mockResolvedValue(options.row ?? null);
    const findOne = jest.fn().mockReturnValue({ lean: findOneLean });
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new SolanaFlowHeartbeatService(
      { updateOne, find, findOne } as never,
      { dispatch } as never,
    );
    return { service, updateOne, find, findOne, dispatch };
  }

  describe('the stale thresholds (§9.6)', () => {
    it('are sender 60 s, reconciler 60 s and watcher 300 s', () => {
      expect(SOLANA_FLOW_STALE_AFTER_MS).toEqual({
        solana_sender: 60_000,
        solana_reconciler: 60_000,
        solana_watcher: 300_000,
      });
    });
  });

  /**
   * "Each key wired to its loop in the same PR (a key without a writer reads
   * as a permanent outage)." The sender and the reconciler landed with A5
   * (#2989), each writing its key from `SolanaRailCron`'s tick, and the
   * watcher with A6 (#2990), writing `solana_watcher` from
   * `SolanaWatcherCron`'s tick. All three are registered.
   */
  describe('registration', () => {
    it('registers exactly the Solana flows whose loop has landed', () => {
      expect(registeredSolanaFlows()).toEqual([
        'solana_sender',
        'solana_reconciler',
        'solana_watcher',
      ]);
    });

    it('registers exactly the Solana keys a loop PR adds to SCHEDULED_FLOW_KEYS, in catalogue order', () => {
      expect(
        registeredSolanaFlows([
          'daily_points',
          'solana_watcher',
          'purchase_pull',
          'solana_sender',
        ]),
      ).toEqual(['solana_sender', 'solana_watcher']);
    });
  });

  describe('record (the writer the loops call)', () => {
    /*
     * The writer only accepts a REGISTERED key, which is `never` until a loop
     * PR adds its key to SCHEDULED_FLOW_KEYS: a loop cannot write a heartbeat
     * the stale reader would not read. The casts below are that rule, not a
     * shortcut.
     */
    const sender = 'solana_sender' as never;

    it('given a tick that ran its work > then stamps ok, moves last_ok_at and clears the old reason', async () => {
      const { service, updateOne } = build();

      await expect(
        service.record(sender, () => Promise.resolve('ran'), NOW),
      ).resolves.toBe('ran');

      expect(updateOne).toHaveBeenCalledWith(
        { _id: 'solana_sender' },
        {
          $set: {
            last_run_at: NOW,
            last_outcome: 'ok',
            last_error: null,
          },
          $max: { last_ok_at: NOW },
        },
        { upsert: true },
      );
    });

    /**
     * Two ticks can overlap (the 5 s interval plus the §9.1 post-commit kick,
     * or two worker replicas during a deploy). If the older, slower tick
     * finishes last, a plain $set would move last_ok_at back to its start
     * time. `$max` keeps the newest success: the gates read only this field.
     */
    it('given an older tick finishes after a newer one > then last_ok_at never moves backward', async () => {
      const { service, updateOne } = build();
      const older = ago(5_000);

      await service.record(sender, () => Promise.resolve('ran'), older);

      const update = updateOne.mock.calls[0][1];
      expect(update.$max).toEqual({ last_ok_at: older });
      expect('last_ok_at' in update.$set).toBe(false);
    });

    /**
     * §9.6: "A tick skipped by a brake or a gate writes nothing, so a braked
     * flow reads as stale. That is intended."
     */
    it('given a tick a brake or gate stopped > then writes nothing at all', async () => {
      const { service, updateOne } = build();

      await expect(
        service.record(sender, () => Promise.resolve('gated'), NOW),
      ).resolves.toBe('gated');

      expect(updateOne).not.toHaveBeenCalled();
    });

    it('given a tick that throws > then stamps failed, keeps last_ok_at, and rethrows the original error', async () => {
      const { service, updateOne } = build();
      const boom = new TypeError('fetch failed');

      await expect(
        service.record(sender, () => Promise.reject(boom), NOW),
      ).rejects.toBe(boom);

      const [filter, update, options] = updateOne.mock.calls[0];
      expect(filter).toEqual({ _id: 'solana_sender' });
      expect(options).toEqual({ upsert: true });
      expect(update.$set.last_run_at).toBe(NOW);
      expect(update.$set.last_outcome).toBe('failed');
      // A failure must not move last_ok_at: that is what the gates read.
      expect('last_ok_at' in update.$set).toBe(false);
      expect(update.$max).toBeUndefined();
    });

    /**
     * A transport error from an RPC client can carry the request URL, and
     * SOLANA_RPC_URL is a secret (§7.10, §9.5). The stored reason is the
     * error's class name only, never its message.
     */
    it('never stores the error message, which can carry the secret RPC URL', async () => {
      const { service, updateOne } = build();
      const leaky = new Error(
        'request to https://rpc.example/?api-key=SECRET123 failed, reason: ECONNRESET',
      );

      await expect(
        service.record(sender, () => Promise.reject(leaky), NOW),
      ).rejects.toBe(leaky);

      const stored = JSON.stringify(updateOne.mock.calls[0][1]);
      expect(stored).not.toContain('SECRET123');
      expect(stored).not.toContain('rpc.example');
      expect(updateOne.mock.calls[0][1].$set.last_error).toBe('Error');
    });

    it('records a non-Error rejection without echoing it', async () => {
      const { service, updateOne } = build();

      await expect(
        service.record(sender, () => Promise.reject('raw secret text'), NOW),
      ).rejects.toBe('raw secret text');

      expect(updateOne.mock.calls[0][1].$set.last_error).toBe('unknown error');
    });

    /** Reporting must never break the work it reports on. */
    it('given the stamp write fails > then the tick result still stands', async () => {
      const { service } = build({ updateError: new Error('mongo down') });

      await expect(
        service.record(sender, () => Promise.resolve('ran'), NOW),
      ).resolves.toBe('ran');
    });
  });

  describe('isSenderFresh (challenge gate, §7.1 step 5)', () => {
    it('reads only solana_sender.last_ok_at', async () => {
      const { service, findOne } = build({
        row: { _id: 'solana_sender', last_ok_at: ago(1_000) },
      });

      await service.isSenderFresh(NOW);

      expect(findOne).toHaveBeenCalledWith(
        { _id: 'solana_sender' },
        { last_ok_at: 1 },
      );
    });

    it.each([
      ['just written', 0, true],
      ['59.999 s old', 59_999, true],
      ['exactly 60 s old', 60_000, true],
      ['60.001 s old', 60_001, false],
      ['an hour old', 3_600_000, false],
    ])('given last_ok_at %s > then fresh is %s', async (_label, age, fresh) => {
      const { service } = build({
        row: { _id: 'solana_sender', last_ok_at: ago(age) },
      });
      await expect(service.isSenderFresh(NOW)).resolves.toBe(fresh);
    });

    /**
     * A sender that throws every tick keeps last_run_at fresh but never moves
     * last_ok_at. It is not sending, so the challenge must refuse.
     */
    it('given a recent failed run but an old success > then not fresh', async () => {
      const { service } = build({
        row: {
          _id: 'solana_sender',
          last_run_at: ago(1_000),
          last_outcome: 'failed',
          last_ok_at: ago(61_000),
        },
      });
      await expect(service.isSenderFresh(NOW)).resolves.toBe(false);
    });

    it('given no document (the sender never ran) > then not fresh', async () => {
      const { service } = build({ row: null });
      await expect(service.isSenderFresh(NOW)).resolves.toBe(false);
    });

    it('given a document that never succeeded > then not fresh', async () => {
      const { service } = build({
        row: { _id: 'solana_sender', last_outcome: 'failed' },
      });
      await expect(service.isSenderFresh(NOW)).resolves.toBe(false);
    });

    /** Fails closed, like the latch: an unreadable heartbeat is not a fresh one. */
    it('given the read fails > then not fresh, and it does not throw', async () => {
      const { service } = build({ findError: new Error('mongo down') });
      await expect(service.isSenderFresh(NOW)).resolves.toBe(false);
    });

    /**
     * Ordinary clock skew between the worker and this service is tolerated,
     * but a stamp further in the future than the threshold means a broken
     * clock, and trusting it would keep a dead sender "fresh" for that long.
     */
    it('tolerates a stamp slightly in the future, never one beyond the threshold', async () => {
      const slightly = build({
        row: { _id: 'solana_sender', last_ok_at: ago(-2_000) },
      });
      await expect(slightly.service.isSenderFresh(NOW)).resolves.toBe(true);

      const broken = build({
        row: { _id: 'solana_sender', last_ok_at: ago(-60_001) },
      });
      await expect(broken.service.isSenderFresh(NOW)).resolves.toBe(false);
    });
  });

  describe('isWatcherFresh (the sender gate, §9 table and D-W6)', () => {
    it.each([
      ['exactly 300 s old', 300_000, true],
      ['300.001 s old', 300_001, false],
      ['61 s old (fresh for the watcher, stale for the sender)', 61_000, true],
    ])('given last_ok_at %s > then fresh is %s', async (_label, age, fresh) => {
      const { service, findOne } = build({
        row: { _id: 'solana_watcher', last_ok_at: ago(age) },
      });
      await expect(service.isWatcherFresh(NOW)).resolves.toBe(fresh);
      expect(findOne).toHaveBeenCalledWith(
        { _id: 'solana_watcher' },
        { last_ok_at: 1 },
      );
    });

    it('given no document > then not fresh (no money moves while nobody is watching)', async () => {
      const { service } = build({ row: null });
      await expect(service.isWatcherFresh(NOW)).resolves.toBe(false);
    });

    it('given the read fails > then not fresh', async () => {
      const { service } = build({ findError: new Error('mongo down') });
      await expect(service.isWatcherFresh(NOW)).resolves.toBe(false);
    });
  });

  describe('lastOkAgesSeconds (GET rail, #2991)', () => {
    it('reports whole seconds since each loop last succeeded, null when it never did', async () => {
      const { service, find } = build({
        rows: [
          { _id: 'solana_sender', last_ok_at: ago(4_999) },
          { _id: 'solana_watcher', last_ok_at: ago(61_000) },
          // A stamp from the future (skew between services) reads as 0.
          {
            _id: 'solana_reconciler',
            last_ok_at: new Date(NOW.getTime() + 5_000),
          },
        ],
      });

      await expect(service.lastOkAgesSeconds(NOW)).resolves.toEqual({
        solana_sender: 4,
        solana_reconciler: 0,
        solana_watcher: 61,
      });
      expect(find).toHaveBeenCalledWith(
        { _id: { $in: ALL_FLOWS } },
        { last_ok_at: 1 },
      );
    });

    it('reports null for a flow with no row or an unreadable stamp', async () => {
      const { service } = build({
        rows: [{ _id: 'solana_sender', last_ok_at: 'yesterday' }],
      });
      await expect(service.lastOkAgesSeconds(NOW)).resolves.toEqual({
        solana_sender: null,
        solana_reconciler: null,
        solana_watcher: null,
      });
    });

    it('rejects when the read fails, rather than reporting an age it did not read', async () => {
      const { service } = build({ findError: new Error('db down') });
      await expect(service.lastOkAgesSeconds(NOW)).rejects.toThrow('db down');
    });
  });

  describe('checkAndAlertStale (the watchdog tick, §9.6)', () => {
    /**
     * The rail is OFF by default. With SOLANA_WITHDRAW_ENABLED unset, or any
     * value other than the literal 'true', the watchdog tick must read
     * nothing and raise nothing.
     */
    it.each([
      ['unset', {}],
      ['blank', { SOLANA_WITHDRAW_ENABLED: '' }],
      ['false', { SOLANA_WITHDRAW_ENABLED: 'false' }],
      ['upper-case TRUE', { SOLANA_WITHDRAW_ENABLED: 'TRUE' }],
      ['padded true', { SOLANA_WITHDRAW_ENABLED: ' true ' }],
      ['1', { SOLANA_WITHDRAW_ENABLED: '1' }],
    ])(
      'given the rail is off (%s) > then no read and no alert, even for registered flows',
      async (_label, env) => {
        const { service, find, findOne, dispatch } = build();

        await expect(
          service.checkAndAlertStale(NOW, env, ALL_FLOWS),
        ).resolves.toBe('rail_off');

        expect(find).not.toHaveBeenCalled();
        expect(findOne).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
      },
    );

    it('given the rail is on but no loop registered its key > then no read and no alert', async () => {
      const { service, find, dispatch } = build();

      await expect(service.checkAndAlertStale(NOW, RAIL_ON, [])).resolves.toBe(
        'no_registered_flows',
      );

      expect(find).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('given the rail is on > then by default it reads all three registered keys (#2989, #2990)', async () => {
      const { service, find } = build({
        rows: [
          { _id: 'solana_sender', last_ok_at: ago(1_000) },
          { _id: 'solana_reconciler', last_ok_at: ago(1_000) },
          { _id: 'solana_watcher', last_ok_at: ago(1_000) },
        ],
      });

      await expect(service.checkAndAlertStale(NOW, RAIL_ON)).resolves.toBe(
        'healthy',
      );

      expect(find).toHaveBeenCalledWith(
        {
          _id: {
            $in: ['solana_sender', 'solana_reconciler', 'solana_watcher'],
          },
        },
        { last_ok_at: 1 },
      );
    });

    it('reads only the registered keys, and only last_ok_at', async () => {
      const { service, find } = build({
        rows: [{ _id: 'solana_sender', last_ok_at: ago(1_000) }],
      });

      await service.checkAndAlertStale(NOW, RAIL_ON, ['solana_sender']);

      expect(find).toHaveBeenCalledWith(
        { _id: { $in: ['solana_sender'] } },
        { last_ok_at: 1 },
      );
    });

    it('given every registered flow is at its threshold exactly > then healthy, no alert', async () => {
      const { service, dispatch } = build({
        rows: [
          { _id: 'solana_sender', last_ok_at: ago(60_000) },
          { _id: 'solana_reconciler', last_ok_at: ago(60_000) },
          { _id: 'solana_watcher', last_ok_at: ago(300_000) },
        ],
      });

      await expect(
        service.checkAndAlertStale(NOW, RAIL_ON, ALL_FLOWS),
      ).resolves.toBe('healthy');
      expect(dispatch).not.toHaveBeenCalled();
    });

    it.each([
      ['solana_sender', 60_001],
      ['solana_reconciler', 60_001],
      ['solana_watcher', 300_001],
    ] as const)(
      'given %s is 1 ms past its threshold > then ops.solana.flow_stale fires for it alone',
      async (flow, age) => {
        const fresh = {
          solana_sender: ago(1_000),
          solana_reconciler: ago(1_000),
          solana_watcher: ago(1_000),
        };
        const { service, dispatch } = build({
          rows: ALL_FLOWS.map((key) => ({
            _id: key,
            last_ok_at: key === flow ? ago(age) : fresh[key],
          })),
        });

        await expect(
          service.checkAndAlertStale(NOW, RAIL_ON, ALL_FLOWS),
        ).resolves.toBe('stale_alerted');

        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(dispatch).toHaveBeenCalledWith({
          event: 'ops.solana.flow_stale',
          occurrenceId: `${flow}:${ago(age).toISOString()}:2026-10-02`,
          vars: {
            reference: flow,
            occurredAt: ago(age).toISOString(),
            occurredAtFailure: NOW.toISOString(),
          },
        });
      },
    );

    /** A registered key with no document is a loop that never ran: stale. */
    it('given a registered flow with no document > then it is stale, with no last-worked time', async () => {
      const { service, dispatch } = build({ rows: [] });

      await expect(
        service.checkAndAlertStale(NOW, RAIL_ON, ['solana_watcher']),
      ).resolves.toBe('stale_alerted');

      expect(dispatch).toHaveBeenCalledWith({
        event: 'ops.solana.flow_stale',
        occurrenceId: 'solana_watcher:never:2026-10-02',
        vars: {
          reference: 'solana_watcher',
          occurredAtFailure: NOW.toISOString(),
        },
      });
    });

    /**
     * Same dedup idiom as the scheduler watchdog: the episode (flow + the last
     * success that went stale) plus a UTC-day bucket. Concurrent ticks across
     * services and replicas dedupe on the ops-alert ledger, and an unresolved
     * stall re-alerts once a day rather than every five minutes.
     */
    it('is one occurrence per flow, episode and UTC day', async () => {
      const lastOk = ago(10 * 60_000);
      const { service, dispatch } = build({
        rows: [{ _id: 'solana_sender', last_ok_at: lastOk }],
      });

      await service.checkAndAlertStale(NOW, RAIL_ON, ['solana_sender']);
      await service.checkAndAlertStale(
        new Date(NOW.getTime() + 5 * 60_000),
        RAIL_ON,
        ['solana_sender'],
      );
      await service.checkAndAlertStale(
        new Date('2026-10-03T00:00:01.000Z'),
        RAIL_ON,
        ['solana_sender'],
      );

      const ids = dispatch.mock.calls.map((call) => call[0].occurrenceId);
      expect(ids[0]).toBe(ids[1]);
      expect(ids[2]).not.toBe(ids[0]);
      expect(ids[2]).toBe(`solana_sender:${lastOk.toISOString()}:2026-10-03`);
    });

    it('raises one alert per stale flow when several are stale', async () => {
      const { service, dispatch } = build({
        rows: [
          { _id: 'solana_sender', last_ok_at: ago(120_000) },
          { _id: 'solana_reconciler', last_ok_at: ago(1_000) },
        ],
      });

      await service.checkAndAlertStale(NOW, RAIL_ON, ALL_FLOWS);

      expect(dispatch.mock.calls.map((call) => call[0].vars.reference)).toEqual(
        ['solana_sender', 'solana_watcher'],
      );
    });

    /** Alerts carry flow names and times only: no wallet, no signature. */
    it('passes no value beyond the flow key and two timestamps', async () => {
      const { service, dispatch } = build({
        rows: [
          {
            _id: 'solana_sender',
            last_ok_at: ago(120_000),
            last_error: 'SolanaJSONRPCError',
          },
        ],
      });

      await service.checkAndAlertStale(NOW, RAIL_ON, ['solana_sender']);

      expect(Object.keys(dispatch.mock.calls[0][0].vars).sort()).toEqual([
        'occurredAt',
        'occurredAtFailure',
        'reference',
      ]);
    });

    /** The cron logs and survives a failed read, as it does for the scheduler check. */
    it('given the read fails > then it rejects for the cron to log, and raises nothing', async () => {
      const { service, dispatch } = build({
        findError: new Error('mongo down'),
      });

      await expect(
        service.checkAndAlertStale(NOW, RAIL_ON, ALL_FLOWS),
      ).rejects.toThrow('mongo down');
      expect(dispatch).not.toHaveBeenCalled();
    });
  });
});
