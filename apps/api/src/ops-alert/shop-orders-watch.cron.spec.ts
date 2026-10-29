import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ShopOrdersWatchCron } from './shop-orders-watch.cron';

describe('ShopOrdersWatchCron (#3133 F2)', () => {
  const OLD_CRON = process.env.CRON_ENABLED;
  const OLD_SWITCH = process.env.SHOP_ORDERS_WATCH_ENABLED;
  afterEach(() => {
    if (OLD_CRON === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD_CRON;
    if (OLD_SWITCH === undefined) delete process.env.SHOP_ORDERS_WATCH_ENABLED;
    else process.env.SHOP_ORDERS_WATCH_ENABLED = OLD_SWITCH;
  });

  function start() {
    const run = jest
      .fn()
      .mockResolvedValue({ status: 'sent', judged: 1, flagged: 1 });
    return { run, done: new ShopOrdersWatchCron({ run } as never).run() };
  }

  /**
   * Asserted from source because the failure is silent: a bare expression on
   * a UTC container still fires every day, seven hours late.
   */
  it('runs every day at 07:30, pinned to Bangkok', () => {
    const source = readFileSync(
      join(__dirname, 'shop-orders-watch.cron.ts'),
      'utf8',
    );
    expect(source).toContain(
      "@Cron('0 30 7 * * *', { timeZone: 'Asia/Bangkok' })",
    );
  });

  it('does nothing while the switch is unset (opt-in)', async () => {
    process.env.CRON_ENABLED = 'true';
    delete process.env.SHOP_ORDERS_WATCH_ENABLED;
    const { run, done } = start();
    await done;
    expect(run).not.toHaveBeenCalled();
  });

  it('does nothing when the switch says true instead of the literal 1', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.SHOP_ORDERS_WATCH_ENABLED = 'true';
    const { run, done } = start();
    await done;
    expect(run).not.toHaveBeenCalled();
  });

  it('does nothing on a stack whose cron gate is off, even when switched on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.SHOP_ORDERS_WATCH_ENABLED = '1';
    const { run, done } = start();
    await done;
    expect(run).not.toHaveBeenCalled();
  });

  it('runs the watch on the cron owner when switched on', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.SHOP_ORDERS_WATCH_ENABLED = '1';
    const { run, done } = start();
    await done;
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs the watch in dry-run too, which sends nothing itself', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.SHOP_ORDERS_WATCH_ENABLED = 'dry-run';
    const { run, done } = start();
    await done;
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('swallows a failure so the scheduler keeps running', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.SHOP_ORDERS_WATCH_ENABLED = '1';
    const run = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(
      new ShopOrdersWatchCron({ run } as never).run(),
    ).resolves.toBeUndefined();
  });
});
