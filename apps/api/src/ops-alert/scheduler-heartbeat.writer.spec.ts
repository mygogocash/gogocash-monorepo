import { Logger } from '@nestjs/common';

import { MongoSchedulerHealthAdapter } from './scheduler-health.mongo.adapter';
import { SchedulerHeartbeatWriter } from './scheduler-heartbeat.writer';

describe('SchedulerHeartbeatWriter', () => {
  // serviceName is captured at construction, so the env must be set first.
  // null = explicitly unset (undefined would trigger the default parameter —
  // the same JS footgun the telegram-poller-gate purity fix was about).
  function build(railwayServiceName: string | null = 'gogocash-worker') {
    const prior = process.env.RAILWAY_SERVICE_NAME;
    if (railwayServiceName === null) delete process.env.RAILWAY_SERVICE_NAME;
    else process.env.RAILWAY_SERVICE_NAME = railwayServiceName;
    try {
      const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
      const writer = new SchedulerHeartbeatWriter(
        new MongoSchedulerHealthAdapter({ updateOne } as never, {} as never),
      );
      return { writer, updateOne };
    } finally {
      if (prior === undefined) delete process.env.RAILWAY_SERVICE_NAME;
      else process.env.RAILWAY_SERVICE_NAME = prior;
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

  it('logs a store failure by its name and stays quiet when the first beat races', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const { writer, updateOne } = build();
      updateOne.mockRejectedValueOnce(new Error('mongo down'));
      await writer.beat();
      expect(warn).toHaveBeenCalledWith(
        'Scheduler heartbeat write failed: Error',
      );
      warn.mockClear();
      updateOne.mockRejectedValueOnce(
        Object.assign(new Error('dup'), { code: 11000 }),
      );
      await writer.beat();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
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
});
