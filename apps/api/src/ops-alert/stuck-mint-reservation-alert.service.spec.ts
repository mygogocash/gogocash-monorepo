import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoAlertSweepsAdapter } from './alert-sweeps.mongo.adapter';
import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';

describe('StuckMintReservationAlertService', () => {
  const MINUTE = 60 * 1000;

  function build(
    rows: Record<string, unknown>[],
    dispatchStatus = 'sent',
    offers: Record<string, unknown>[] = [],
  ) {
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
    // Offer names come through the Mongoose model, so this half of the harness
    // IS `.find().select().lean()` — unlike the reservation chain above.
    const offerLean = jest.fn().mockResolvedValue(offers);
    const offerSelect = jest.fn().mockReturnValue({ lean: offerLean });
    const offerFind = jest.fn().mockReturnValue({ select: offerSelect });
    const service = new StuckMintReservationAlertService(
      new MongoAlertSweepsAdapter(
        { find: offerFind } as never,
        { db: { collection: () => collection } } as never,
        {} as never,
      ),
      { dispatch } as never,
    );
    return { service, find, updateMany, dispatch, offerFind };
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

  /**
   * The alert used to send raw `offer_id` numbers, so the email read
   * "Offers: 5005, 5043" — a list of database keys presented to an operator as
   * if it were a list of shops. Its sibling (the pending-review alert) has
   * always resolved names; this one never did.
   */
  it('sends brand names, not offer id numbers', async () => {
    const { service, dispatch } = build(
      [
        row({ _id: 'res-1', offer_id: 5005 }),
        row({ _id: 'res-2', offer_id: 5043 }),
      ],
      'sent',
      [
        {
          offer_id: 5005,
          offer_name_display: 'Shein SEA',
          offer_name: 'shein',
        },
        { offer_id: 5043, offer_name_display: '', offer_name: 'Trip.com' },
      ],
    );
    await service.sweepAndAlert();

    const vars = dispatch.mock.calls[0][0].vars;
    expect(vars.items).toBe('Shein SEA, Trip.com');
    expect(vars.items).not.toContain('5005');
  });

  /**
   * Two numbers, two meanings. One person blocked on two brands is ONE person
   * waiting and TWO brands losing sales; reporting the row count for both
   * would overstate the people and understate nothing useful.
   */
  it('counts people and brands separately', async () => {
    const { service, dispatch } = build(
      [
        row({ _id: 'res-1', offer_id: 5005, user_id: 'user-a' }),
        row({ _id: 'res-2', offer_id: 5043, user_id: 'user-a' }),
        row({ _id: 'res-3', offer_id: 5005, user_id: 'user-b' }),
      ],
      'sent',
      [
        { offer_id: 5005, offer_name_display: 'Shein SEA' },
        { offer_id: 5043, offer_name_display: 'Trip.com' },
      ],
    );
    await service.sweepAndAlert();

    const vars = dispatch.mock.calls[0][0].vars;
    expect(vars.count).toBe('2');
    expect(vars.brands).toBe('2');
  });

  /**
   * A brand deleted from the catalogue still has members stuck on it. Dropping
   * it would make the bullet list shorter than the brand count and hide the
   * one row an operator most needs to see.
   */
  it('falls back to a labelled id when a brand has no name', async () => {
    const { service, dispatch } = build([row({ offer_id: 9999 })], 'sent', []);
    await service.sweepAndAlert();

    expect(dispatch.mock.calls[0][0].vars.items).toBe('Brand #9999');
  });

  /** Only the ids actually stuck are looked up — never the whole catalogue. */
  it('looks up only the stuck brands', async () => {
    const { service, offerFind } = build([
      row({ _id: 'res-1', offer_id: 5005 }),
      row({ _id: 'res-2', offer_id: 5005 }),
      row({ _id: 'res-3', offer_id: 5043 }),
    ]);
    await service.sweepAndAlert();

    expect(offerFind).toHaveBeenCalledWith({ offer_id: { $in: [5005, 5043] } });
  });

  /**
   * #6401 Part 7: the sweep reads the member id of a stuck reservation through
   * the port, to count people. It must reach no log, and each failure must
   * still log the one line it always did.
   */
  describe('what it logs', () => {
    const MEMBER = '69562dc8e1e210338c1d2bdd';

    it('logs one error line when the alert cannot be sent, and never names a member', async () => {
      const { service } = build([row({ user_id: MEMBER })], 'failed');
      const capture = captureEveryLog();
      try {
        await service.sweepAndAlert();

        expect(capture.calls).toEqual([
          {
            via: 'Logger.prototype.error',
            args: [
              'Ops alert for 1 stuck reservation(s) failed; leaving them unstamped for retry.',
            ],
          },
        ]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain(MEMBER);
      } finally {
        capture.restore();
      }
    });

    it('logs one warning when the ops mailbox is not configured, and never names a member', async () => {
      const { service } = build(
        [row({ user_id: MEMBER })],
        'skipped_not_configured',
      );
      const capture = captureEveryLog();
      try {
        await service.sweepAndAlert();

        expect(capture.calls).toEqual([
          {
            via: 'Logger.prototype.warn',
            args: [
              'Ops alert for 1 stuck reservation(s) skipped: OPS_ALERT_EMAIL is not configured. Leaving them unstamped for retry.',
            ],
          },
        ]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain(MEMBER);
      } finally {
        capture.restore();
      }
    });

    it('logs one error line with the stack when the store fails, and never names a member', async () => {
      const { service, find } = build([row({ user_id: MEMBER })]);
      find.mockImplementationOnce(() => {
        throw new Error('mongo down');
      });
      const capture = captureEveryLog();
      try {
        await service.sweepAndAlert();

        expect(capture.calls).toEqual([
          {
            via: 'Logger.prototype.error',
            args: [
              'Stuck-reservation ops alert sweep failed.',
              expect.stringContaining('mongo down'),
            ],
          },
        ]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain(MEMBER);
      } finally {
        capture.restore();
      }
    });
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
