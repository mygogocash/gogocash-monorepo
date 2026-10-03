import { Logger } from '@nestjs/common';

import type { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';

import { SolanaWatcherCron } from './solana-watcher.cron';
import type { SolanaWatcherService } from './solana-watcher.service';

function build(tick: () => Promise<'ran' | 'gated'>) {
  const watcher = { tick: jest.fn(tick) };
  const heartbeat = {
    record: jest.fn(
      async (_flow: string, run: () => Promise<'ran' | 'gated'>) => run(),
    ),
  };
  const cron = new SolanaWatcherCron(
    watcher as unknown as SolanaWatcherService,
    heartbeat as unknown as SolanaFlowHeartbeatService,
  );
  return { cron, watcher, heartbeat };
}

/**
 * Contract v0 §9.3/§9.6: the watcher ticks every 60 s on the CRON owner
 * only, and every tick that runs writes the `solana_watcher` heartbeat the
 * sender gates on (D-W6).
 */
describe('SolanaWatcherCron', () => {
  const original = process.env.CRON_ENABLED;
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (original === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = original;
  });

  it('is scheduled every 60 s', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_INTERVAL_OPTIONS',
        SolanaWatcherCron.prototype.run,
      ),
    ).toEqual({ timeout: 60_000 });
  });

  it('does nothing on a service that does not own the crons', async () => {
    process.env.CRON_ENABLED = 'false';
    const { cron, watcher, heartbeat } = build(async () => 'ran');

    await cron.run();

    expect(heartbeat.record).not.toHaveBeenCalled();
    expect(watcher.tick).not.toHaveBeenCalled();
  });

  it('runs the tick through the solana_watcher heartbeat on the cron owner', async () => {
    delete process.env.CRON_ENABLED;
    const { cron, watcher, heartbeat } = build(async () => 'ran');

    await cron.run();

    expect(heartbeat.record).toHaveBeenCalledWith(
      'solana_watcher',
      expect.any(Function),
    );
    expect(watcher.tick).toHaveBeenCalledTimes(1);
  });

  it('logs a failed tick by error class only and never throws out of the scheduler', async () => {
    delete process.env.CRON_ENABLED;
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const { cron } = build(async () => {
      throw new TypeError('fetch failed https://rpc.example.invalid/key-abc');
    });

    await expect(cron.run()).resolves.toBeUndefined();

    const line = String(warn.mock.calls[warn.mock.calls.length - 1]?.[0]);
    expect(line).toContain('TypeError');
    expect(line).not.toMatch(/rpc\.example|key-abc/);
  });

  it('never overlaps two ticks', async () => {
    delete process.env.CRON_ENABLED;
    let release: () => void = () => undefined;
    const { cron, watcher } = build(
      () =>
        new Promise((resolve) => {
          release = () => resolve('ran');
        }),
    );

    const first = cron.run();
    await cron.run();
    expect(watcher.tick).toHaveBeenCalledTimes(1);
    release();
    await first;

    watcher.tick.mockImplementation(async () => 'ran');
    await cron.run();
    expect(watcher.tick).toHaveBeenCalledTimes(2);
  });
});
