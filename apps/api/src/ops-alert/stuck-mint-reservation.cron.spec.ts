import { StuckMintReservationCron } from './stuck-mint-reservation.cron';

describe('StuckMintReservationCron', () => {
  it('delegates to the sweep', async () => {
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ alerted: 2, status: 'sent' });
    await new StuckMintReservationCron({ sweepAndAlert } as never).run();
    expect(sweepAndAlert).toHaveBeenCalledTimes(1);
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
