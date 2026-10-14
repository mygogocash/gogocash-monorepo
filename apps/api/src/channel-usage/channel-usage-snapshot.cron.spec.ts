import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';

import { isChannelUsageSnapshotEnabled } from './channel-usage-enabled';
import { ChannelUsageSnapshotCron } from './channel-usage-snapshot.cron';

describe('isChannelUsageSnapshotEnabled', () => {
  it('opens only on the literal 1', () => {
    expect(
      isChannelUsageSnapshotEnabled({ CHANNEL_USAGE_SNAPSHOT_ENABLED: '1' }),
    ).toBe(true);
    for (const value of [undefined, '', '0', 'true', ' 1 ', 'yes', '01']) {
      expect(
        isChannelUsageSnapshotEnabled({
          CHANNEL_USAGE_SNAPSHOT_ENABLED: value,
        }),
      ).toBe(false);
    }
  });
});

describe('ChannelUsageSnapshotCron', () => {
  const previous = {
    CRON_ENABLED: process.env.CRON_ENABLED,
    CHANNEL_USAGE_SNAPSHOT_ENABLED: process.env.CHANNEL_USAGE_SNAPSHOT_ENABLED,
  };

  function restore(key: keyof typeof previous) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    restore('CRON_ENABLED');
    restore('CHANNEL_USAGE_SNAPSHOT_ENABLED');
  });

  function build() {
    const snapshots = {
      snapshotLine: jest.fn().mockResolvedValue({ status: 'stored' }),
    };
    return {
      cron: new ChannelUsageSnapshotCron(snapshots as never),
      snapshots,
    };
  }

  it('is scheduled at 02:00 Asia/Bangkok and opens with the legacy cron gate', () => {
    const source = readFileSync(
      join(__dirname, 'channel-usage-snapshot.cron.ts'),
      'utf8',
    );
    expect(source).toContain(
      "@Cron('0 0 2 * * *', { timeZone: 'Asia/Bangkok' })",
    );
    expect(source).toContain(
      "if (!isLegacyCronJobEnabled('channel_usage_snapshot')) return;",
    );
  });

  it('does nothing while the flag is off (default)', async () => {
    delete process.env.CRON_ENABLED;
    delete process.env.CHANNEL_USAGE_SNAPSHOT_ENABLED;
    const { cron, snapshots } = build();

    await cron.run();

    expect(snapshots.snapshotLine).not.toHaveBeenCalled();
  });

  it('does nothing on the stack that does not own crons, even with the flag on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.CHANNEL_USAGE_SNAPSHOT_ENABLED = '1';
    const { cron, snapshots } = build();

    await cron.run();

    expect(snapshots.snapshotLine).not.toHaveBeenCalled();
  });

  it('snapshots when the cron owner has the flag on', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.CHANNEL_USAGE_SNAPSHOT_ENABLED = '1';
    const { cron, snapshots } = build();

    await cron.run();

    expect(snapshots.snapshotLine).toHaveBeenCalledTimes(1);
  });

  it('never throws out of the scheduler tick', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.CHANNEL_USAGE_SNAPSHOT_ENABLED = '1';
    const { cron, snapshots } = build();
    snapshots.snapshotLine.mockRejectedValue(new Error('boom'));

    await expect(cron.run()).resolves.toBeUndefined();
  });
});
