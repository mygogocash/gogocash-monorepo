import { Logger } from '@nestjs/common';

import {
  SOLANA_RECONCILER_INTERVAL_MS,
  SOLANA_SENDER_INTERVAL_MS,
  SolanaRailCron,
} from './solana-rail.cron';

/** The metadata key `@Interval` writes (@nestjs/schedule). */
const SCHEDULE_INTERVAL_OPTIONS = 'SCHEDULE_INTERVAL_OPTIONS';

describe('SolanaRailCron (contract v0 §9)', () => {
  const originalCron = process.env.CRON_ENABLED;
  afterEach(() => {
    if (originalCron === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = originalCron;
    jest.restoreAllMocks();
  });

  function build() {
    const sender = { tick: jest.fn().mockResolvedValue('gated') };
    const reconciler = { tick: jest.fn().mockResolvedValue('gated') };
    return {
      cron: new SolanaRailCron(sender as never, reconciler as never),
      sender,
      reconciler,
    };
  }

  it('ticks the sender every 5 s and the reconciler every 10 s', () => {
    const interval = (method: keyof SolanaRailCron) =>
      Reflect.getMetadata(
        SCHEDULE_INTERVAL_OPTIONS,
        SolanaRailCron.prototype[method] as object,
      ) as { timeout: number };
    expect(SOLANA_SENDER_INTERVAL_MS).toBe(5_000);
    expect(SOLANA_RECONCILER_INTERVAL_MS).toBe(10_000);
    expect(interval('runSender').timeout).toBe(5_000);
    expect(interval('runReconciler').timeout).toBe(10_000);
  });

  it('given CRON_ENABLED=false (the web service) > then neither loop ticks', async () => {
    process.env.CRON_ENABLED = 'false';
    const { cron, sender, reconciler } = build();

    await cron.runSender();
    await cron.runReconciler();

    expect(sender.tick).not.toHaveBeenCalled();
    expect(reconciler.tick).not.toHaveBeenCalled();
  });

  it('given the cron owner > then both loops tick', async () => {
    delete process.env.CRON_ENABLED;
    const { cron, sender, reconciler } = build();

    await cron.runSender();
    await cron.runReconciler();

    expect(sender.tick).toHaveBeenCalledTimes(1);
    expect(reconciler.tick).toHaveBeenCalledTimes(1);
  });

  it('given a failed tick > then it logs the error class only and never throws', async () => {
    delete process.env.CRON_ENABLED;
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { cron, sender } = build();
    sender.tick.mockRejectedValue(
      new TypeError('fetch https://rpc.example.invalid/key-abc123 failed'),
    );

    await expect(cron.runSender()).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledWith(
      'solana_sender_tick_failed error=TypeError',
    );
  });
});
