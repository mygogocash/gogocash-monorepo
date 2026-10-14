import { SchedulerHeartbeatWriter } from './scheduler-heartbeat.writer';

describe('SchedulerHeartbeatWriter', () => {
  // serviceName is captured at construction, so the env must be set first.
  // null = explicitly unset (undefined would trigger the default parameter —
  // the same JS footgun the telegram-poller-gate purity fix was about).
  function build(
    railwayServiceName: string | null = 'gogocash-worker',
    schedulerOwnerName: string | null = null,
  ) {
    const prior = {
      RAILWAY_SERVICE_NAME: process.env.RAILWAY_SERVICE_NAME,
      SCHEDULER_OWNER_NAME: process.env.SCHEDULER_OWNER_NAME,
    };
    const set = (
      name: keyof typeof prior,
      value: string | null | undefined,
    ) => {
      if (value === null || value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    set('RAILWAY_SERVICE_NAME', railwayServiceName);
    set('SCHEDULER_OWNER_NAME', schedulerOwnerName);
    try {
      const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
      const writer = new SchedulerHeartbeatWriter({ updateOne } as never);
      return { writer, updateOne };
    } finally {
      set('RAILWAY_SERVICE_NAME', prior.RAILWAY_SERVICE_NAME);
      set('SCHEDULER_OWNER_NAME', prior.SCHEDULER_OWNER_NAME);
    }
  }

  async function withCronEnabled(
    raw: string | undefined,
    fn: () => Promise<void> | void,
  ): Promise<void> {
    const prior = process.env.CRON_ENABLED;
    if (raw === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = raw;
    try {
      await fn();
    } finally {
      if (prior === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = prior;
    }
  }

  it('given CRON_ENABLED=false > then neither the scheduled beat nor the boot beat writes', async () => {
    const { writer, updateOne } = build();
    await withCronEnabled('false', async () => {
      await writer.scheduledBeat();
      // Boot path funnels through scheduledBeat, so it shares the same gate.
      writer.onApplicationBootstrap();
    });
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('given the gate is on > then the beat upserts THIS service document with this process token', async () => {
    const { writer, updateOne } = build();
    await withCronEnabled('true', () => writer.scheduledBeat());
    expect(updateOne).toHaveBeenCalledWith(
      { _id: writer.serviceName },
      {
        $set: expect.objectContaining({
          owner_token: writer.ownerToken,
          beat_at: expect.any(Date),
          boot_at: expect.any(Date),
        }),
      },
      { upsert: true },
    );
  });

  it('given no RAILWAY_SERVICE_NAME > then it never writes (a laptop or unnamed container must not pollute a shared collection)', async () => {
    const { writer, updateOne } = build(null);
    await withCronEnabled('true', () => writer.scheduledBeat());
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('never throws: a Mongo failure resolves and a duplicate-key race is silent', async () => {
    const { writer, updateOne } = build();
    updateOne.mockRejectedValueOnce(new Error('mongo down'));
    await expect(writer.beat()).resolves.toBeUndefined();
    updateOne.mockRejectedValueOnce(
      Object.assign(new Error('dup'), { code: 11000 }),
    );
    await expect(writer.beat()).resolves.toBeUndefined();
  });

  it('carries no conflict logic: a beat is exactly one unconditional write (restart-safe by construction)', async () => {
    // A restart writes to the SAME service-keyed _id, so a new boot UUID can
    // never masquerade as a second owner — the property that replaced the
    // old read-compare-flag design, which false-paged on every redeploy.
    const { writer, updateOne } = build();
    await withCronEnabled('true', () => writer.scheduledBeat());
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  /**
   * Migration program P1 step 2: SCHEDULER_OWNER_NAME is the owner name any
   * host sets (Railway's RAILWAY_SERVICE_NAME stays the fallback), so a worker
   * off Railway beats under its own document and the watchdog can see a
   * second owner instead of going silent.
   */
  describe('SCHEDULER_OWNER_NAME', () => {
    it('given only SCHEDULER_OWNER_NAME > then the beat upserts that document', async () => {
      const { writer, updateOne } = build(null, 'gogocash-nest-worker-preview');
      expect(writer.serviceName).toBe('gogocash-nest-worker-preview');
      await withCronEnabled('true', () => writer.scheduledBeat());
      expect(updateOne).toHaveBeenCalledWith(
        { _id: 'gogocash-nest-worker-preview' },
        expect.anything(),
        { upsert: true },
      );
    });

    it('given both names > then SCHEDULER_OWNER_NAME wins', () => {
      const { writer } = build('gogocash-worker', 'gogocash-nest-worker');
      expect(writer.serviceName).toBe('gogocash-nest-worker');
    });

    it('given only RAILWAY_SERVICE_NAME > then the same document as before', () => {
      const { writer } = build('gogocash-worker');
      expect(writer.serviceName).toBe('gogocash-worker');
    });

    it('given an invalid SCHEDULER_OWNER_NAME > then it never writes, even with a Railway name to fall back on', async () => {
      const { writer, updateOne } = build('gogocash-worker', 'not a token');
      await withCronEnabled('true', () => writer.scheduledBeat());
      expect(updateOne).not.toHaveBeenCalled();
    });
  });
});
