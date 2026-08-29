import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { StuckMintReservationCron } from './stuck-mint-reservation.cron';

describe('StuckMintReservationCron', () => {
  it('delegates to the sweep', async () => {
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ alerted: 2, status: 'sent' });
    await new StuckMintReservationCron({ sweepAndAlert } as never).run();
    expect(sweepAndAlert).toHaveBeenCalledTimes(1);
  });

  it('logs every tick including a noop so operators can see the sweep is alive (#2160)', async () => {
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ alerted: 0, status: 'noop' });
    const cron = new StuckMintReservationCron({ sweepAndAlert } as never);
    const log = jest
      .spyOn((cron as unknown as { logger: { log: jest.Mock } }).logger, 'log')
      .mockImplementation(() => undefined);
    await cron.run();
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/Stuck-reservation sweep:.*status=noop/),
    );
  });

  it('documents OPS_ALERT_EMAIL in .env.example so a new environment cannot miss it (#2160)', () => {
    const example = readFileSync(
      resolve(__dirname, '../../.env.example'),
      'utf8',
    );
    expect(example).toMatch(/^OPS_ALERT_EMAIL=/m);
    expect(example).toMatch(/gogocash-worker/);
  });

  // A cron tick must never crash the process. The service already swallows its
  // own errors, but the wrapper must not reintroduce a throw if that changes.
  it('never throws when the sweep rejects', async () => {
    const sweepAndAlert = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(
      new StuckMintReservationCron({ sweepAndAlert } as never).run(),
    ).resolves.toBeUndefined();
  });
});
