import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoAlertSweepsAdapter } from './alert-sweeps.mongo.adapter';
import { AlertSweepsPort } from './alert-sweeps.port';
import { OfferPendingReviewAlertService } from './offer-pending-review-alert.service';
import { OpsAlertService } from './ops-alert.service';

interface Harness {
  service: OfferPendingReviewAlertService;
  offerModel: { find: jest.Mock; updateMany: jest.Mock };
  opsAlerts: { dispatch: jest.Mock };
  findQuery: {
    select: jest.Mock;
    sort: jest.Mock;
    limit: jest.Mock;
    lean: jest.Mock;
  };
}

function row(name: string) {
  return { _id: new Types.ObjectId(), offer_name: name };
}

async function buildHarness(rows: unknown[]): Promise<Harness> {
  const findQuery = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(rows),
  };
  const offerModel = {
    find: jest.fn().mockReturnValue(findQuery),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: rows.length }),
  };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      OfferPendingReviewAlertService,
      {
        provide: AlertSweepsPort,
        useValue: new MongoAlertSweepsAdapter(
          offerModel as never,
          {} as never,
          {} as never,
        ),
      },
      { provide: OpsAlertService, useValue: opsAlerts },
    ],
  }).compile();

  return {
    service: moduleRef.get(OfferPendingReviewAlertService),
    offerModel,
    opsAlerts,
    findQuery,
  };
}

describe('OfferPendingReviewAlertService', () => {
  it('sweeps only offers that are pending review and not yet announced', async () => {
    const { service, offerModel } = await buildHarness([row('Banana IT')]);

    await service.sweepAndAlert();

    expect(offerModel.find).toHaveBeenCalledWith({
      status: 'pending_review',
      ops_alerted_at: { $exists: false },
    });
  });

  it('sends ONE batched alert for many offers, not one per offer', async () => {
    const rows = [row('Banana IT'), row('Adidas'), row('Lazada')];
    const { service, opsAlerts } = await buildHarness(rows);

    const result = await service.sweepAndAlert();

    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ alerted: 3, status: 'sent' });
    const alert = opsAlerts.dispatch.mock.calls[0][0];
    expect(alert.event).toBe('ops.offers.pending_review_batch');
    expect(alert.batchSize).toBe(3);
    expect(alert.vars.count).toBe('3');
    expect(alert.vars.items).toBe('Banana IT, Adidas, Lazada');
  });

  it('stamps ops_alerted_at only on the offers it announced', async () => {
    const rows = [row('Banana IT'), row('Adidas')];
    const { service, offerModel } = await buildHarness(rows);

    await service.sweepAndAlert();

    expect(offerModel.updateMany).toHaveBeenCalledWith(
      { _id: { $in: rows.map((r) => r._id) } },
      { $set: { ops_alerted_at: expect.any(Date) } },
    );
  });

  it('does nothing at all when there is nothing new — the common cron case', async () => {
    const { service, opsAlerts, offerModel } = await buildHarness([]);

    const result = await service.sweepAndAlert();

    expect(result).toEqual({ alerted: 0, status: 'noop' });
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    // No ledger row and no write: an empty sweep must be free.
    expect(offerModel.updateMany).not.toHaveBeenCalled();
  });

  it('leaves offers unstamped when the alert failed, so the next pass retries', async () => {
    const { service, opsAlerts, offerModel } = await buildHarness([
      row('Banana IT'),
    ]);
    opsAlerts.dispatch.mockResolvedValue({ status: 'failed' });

    const result = await service.sweepAndAlert();

    expect(result).toEqual({ alerted: 0, status: 'failed' });
    expect(offerModel.updateMany).not.toHaveBeenCalled();
  });

  // skipped_not_configured means no email was ever sent (OPS_ALERT_EMAIL was
  // unset/invalid). Stamping here would permanently hide these offers the
  // moment the mailbox is fixed and retried.
  it('leaves offers unstamped when the ops mailbox is not configured', async () => {
    const { service, opsAlerts, offerModel } = await buildHarness([
      row('Banana IT'),
    ]);
    opsAlerts.dispatch.mockResolvedValue({ status: 'skipped_not_configured' });

    const result = await service.sweepAndAlert();

    expect(result).toEqual({ alerted: 0, status: 'failed' });
    expect(offerModel.updateMany).not.toHaveBeenCalled();
  });

  it('stamps on a duplicate, because a duplicate proves it was already announced', async () => {
    const { service, opsAlerts, offerModel } = await buildHarness([
      row('Banana IT'),
    ]);
    opsAlerts.dispatch.mockResolvedValue({ status: 'skipped_duplicate' });

    const result = await service.sweepAndAlert();

    expect(result).toEqual({ alerted: 1, status: 'skipped' });
    // Not stamping here would re-sweep the same set forever.
    expect(offerModel.updateMany).toHaveBeenCalledTimes(1);
  });

  describe('occurrenceId is content-addressed', () => {
    it('is identical for the same id set regardless of order', async () => {
      const a = row('A');
      const b = row('B');

      const first = await buildHarness([a, b]);
      await first.service.sweepAndAlert();
      const second = await buildHarness([b, a]);
      await second.service.sweepAndAlert();

      // Same offers in a different order is the SAME occurrence, so a re-run
      // after a crash cannot produce a second email.
      expect(second.opsAlerts.dispatch.mock.calls[0][0].occurrenceId).toBe(
        first.opsAlerts.dispatch.mock.calls[0][0].occurrenceId,
      );
    });

    it('differs when the set of offers differs', async () => {
      const a = row('A');
      const first = await buildHarness([a]);
      await first.service.sweepAndAlert();
      const second = await buildHarness([a, row('B')]);
      await second.service.sweepAndAlert();

      expect(second.opsAlerts.dispatch.mock.calls[0][0].occurrenceId).not.toBe(
        first.opsAlerts.dispatch.mock.calls[0][0].occurrenceId,
      );
    });
  });

  describe('caps', () => {
    it('caps the batch at 200 offers per pass', async () => {
      const rows = Array.from({ length: 250 }, (_, i) => row(`Offer ${i}`));
      const { service, findQuery } = await buildHarness(rows);

      await service.sweepAndAlert();

      expect(findQuery.limit).toHaveBeenCalledWith(200);
    });

    it('names the first 25 and states the remainder rather than truncating silently', async () => {
      const rows = Array.from({ length: 40 }, (_, i) => row(`Offer ${i}`));
      const { service, opsAlerts } = await buildHarness(rows);

      await service.sweepAndAlert();

      const items = opsAlerts.dispatch.mock.calls[0][0].vars.items as string;
      expect(items).toContain('Offer 0');
      expect(items).toContain('Offer 24');
      expect(items).not.toContain('Offer 25');
      expect(items).toContain('…and 15 more');
    });
  });

  it('prefers the display name and skips offers with no usable name', async () => {
    const { service, opsAlerts } = await buildHarness([
      {
        _id: new Types.ObjectId(),
        offer_name: 'raw',
        offer_name_display: 'Nice',
      },
      { _id: new Types.ObjectId(), offer_name: '   ' },
    ]);

    await service.sweepAndAlert();

    const alert = opsAlerts.dispatch.mock.calls[0][0];
    // Both offers are counted; only the named one is listed.
    expect(alert.vars.count).toBe('2');
    expect(alert.vars.items).toBe('Nice');
  });

  it('never throws when the database read fails, so a sync run is not failed by mail', async () => {
    const { service, findQuery, opsAlerts } = await buildHarness([]);
    findQuery.lean.mockRejectedValue(new Error('mongo down'));

    const result = await service.sweepAndAlert();

    expect(result).toEqual({ alerted: 0, status: 'failed' });
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  describe('what it logs (#6401 Part 7)', () => {
    it('logs one error line when the alert cannot be sent, and nothing else on any channel', async () => {
      const { service, opsAlerts } = await buildHarness([row('Banana IT')]);
      opsAlerts.dispatch.mockResolvedValue({ status: 'failed' });
      const capture = captureEveryLog();
      try {
        await service.sweepAndAlert();

        expect(capture.calls).toEqual([
          {
            via: 'Logger.prototype.error',
            args: [
              'Ops alert for 1 pending-review offer(s) failed; leaving them unstamped for retry.',
            ],
          },
        ]);
        expect(capture.writes).toEqual([]);
      } finally {
        capture.restore();
      }
    });

    it('logs one error line with the stack when the store fails, and nothing else on any channel', async () => {
      const { service, findQuery } = await buildHarness([]);
      findQuery.lean.mockRejectedValue(new Error('mongo down'));
      const capture = captureEveryLog();
      try {
        await service.sweepAndAlert();

        expect(capture.calls).toEqual([
          {
            via: 'Logger.prototype.error',
            args: [
              'Pending-review ops alert sweep failed.',
              expect.stringContaining('mongo down'),
            ],
          },
        ]);
        expect(capture.writes).toEqual([]);
      } finally {
        capture.restore();
      }
    });
  });

  it('never throws when the stamping write fails', async () => {
    const { service, offerModel } = await buildHarness([row('Banana IT')]);
    offerModel.updateMany.mockRejectedValue(new Error('mongo down'));

    await expect(service.sweepAndAlert()).resolves.toEqual({
      alerted: 0,
      status: 'failed',
    });
  });
});
