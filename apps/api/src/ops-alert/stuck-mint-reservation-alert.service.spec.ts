import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';

describe('StuckMintReservationAlertService', () => {
  const MINUTE = 60 * 1000;

  function build(rows: Record<string, unknown>[], dispatchStatus = 'sent') {
    // Native driver chain — NOT Mongoose. The reservation collection is reached
    // through `db.collection(...)`, so it is `.find().project().sort().limit()
    // .toArray()`. There is no `.select()` and no `.lean()` on it.
    const toArray = jest.fn().mockResolvedValue(rows);
    const limit = jest.fn().mockReturnValue({ toArray });
    const sort = jest.fn().mockReturnValue({ limit });
    const project = jest.fn().mockReturnValue({ sort });
    const find = jest.fn().mockReturnValue({ project });
    const updateMany = jest
      .fn()
      .mockResolvedValue({ modifiedCount: rows.length });
    const collection = { find, updateMany };
    const dispatch = jest.fn().mockResolvedValue({ status: dispatchStatus });
    const service = new StuckMintReservationAlertService(
      { db: { collection: () => collection } } as never,
      { dispatch } as never,
    );
    return { service, find, updateMany, dispatch };
  }

  function row(overrides: Record<string, unknown> = {}) {
    return {
      _id: 'res-1',
      offer_id: 5005,
      merchant_id: 103851,
      lease_expires_at: new Date(Date.now() - 60 * MINUTE),
      ...overrides,
    };
  }

  it('queries only provider_started rows past the grace period and not yet alerted', async () => {
    const { service, find } = build([row()]);
    await service.sweepAndAlert();

    const filter = find.mock.calls[0][0];
    expect(filter.status).toBe('provider_started');
    expect(filter.ops_alerted_at).toEqual({ $exists: false });
    // 15 minutes of grace, so the cutoff is in the past by at least that much.
    expect(filter.lease_expires_at.$lte.getTime()).toBeLessThanOrEqual(
      Date.now() - 15 * MINUTE,
    );
  });

  it('is free when nothing is stuck — no dispatch, no stamp', async () => {
    const { service, dispatch, updateMany } = build([]);
    await expect(service.sweepAndAlert()).resolves.toEqual({
      alerted: 0,
      status: 'noop',
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  // The crash-safety property: announcing members nobody was told about is the
  // failure worth avoiding, so a failed send must leave rows unstamped.
  it('leaves rows unstamped when dispatch fails', async () => {
    const { service, updateMany } = build([row()], 'failed');
    await expect(service.sweepAndAlert()).resolves.toEqual({
      alerted: 0,
      status: 'failed',
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  // skipped_not_configured means no email was ever sent (OPS_ALERT_EMAIL was
  // unset/invalid). Stamping here would permanently hide these rows the moment
  // the mailbox is fixed and retried.
  it('leaves rows unstamped when the ops mailbox is not configured', async () => {
    const { service, updateMany } = build([row()], 'skipped_not_configured');
    await expect(service.sweepAndAlert()).resolves.toEqual({
      alerted: 0,
      status: 'failed',
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('stamps after a duplicate too — a duplicate proves it was already announced', async () => {
    const { service, updateMany } = build([row()], 'skipped_duplicate');
    await expect(service.sweepAndAlert()).resolves.toEqual({
      alerted: 1,
      status: 'skipped',
    });
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  // PDPA: ops-alert-event.catalog.spec.ts asserts alert bodies carry no member
  // PII. Counts and offers only — never a user id.
  it('never puts user ids in the alert vars', async () => {
    const { service, dispatch } = build([
      row({ user_id: '69562dc8e1e210338c1d2bdd' }),
    ]);
    await service.sweepAndAlert();
    const vars = dispatch.mock.calls[0][0].vars;
    expect(JSON.stringify(vars)).not.toContain('69562dc8e1e210338c1d2bdd');
    expect(vars.count).toBe('1');
  });

  it('uses a content-addressed occurrenceId so an identical set dedupes', async () => {
    const a = build([row()]);
    await a.service.sweepAndAlert();
    const b = build([row()]);
    await b.service.sweepAndAlert();
    expect(a.dispatch.mock.calls[0][0].occurrenceId).toBe(
      b.dispatch.mock.calls[0][0].occurrenceId,
    );
  });
});
