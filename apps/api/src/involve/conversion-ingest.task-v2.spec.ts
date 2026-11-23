import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';

import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

describe('ConversionIngestService task-v2 adapter', () => {
  // SEC-9 postback-trust lookups: no stored row; a legacy mint (no createdAt).
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(null)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
      }),
    }),
  };
  const lifecycle = {
    ingest: jest.fn().mockResolvedValue({ outcome: 'applied' }),
  };
  // Matched mint on every lookup: these tests exercise the lifecycle-adapter
  // routing, not attribution, so a truthy `exists()` keeps prior expectations
  // (see conversion-ingest.service.spec.ts's `attribution` describe for the
  // unmatched-mint paths).
  const deeplinkModel = {
    exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
  };
  // #1890 — the market lookup. These payloads carry no `aff_sub1`, so no owner
  // is ever resolved and this stub is never reached; it exists to satisfy the
  // constructor.
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    })),
  };

  beforeEach(() => jest.clearAllMocks());

  it('routes authoritative pull records through the central lifecycle service', async () => {
    const service = new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
    );
    const payload = {
      conversion_id: 91,
      conversion_status: 'paid',
      offer_id: 10,
    };

    await service.upsertConversion(payload);

    expect(lifecycle.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ conversion_status: 'approved' }),
      { adapter: 'authoritative_pull', authoritative: true },
    );
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('routes postback records as non-authoritative so ambiguous order is quarantined', async () => {
    const service = new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
    );

    await service.upsertFromPostback({
      conversion_id: '92',
      offer_id: '10',
      datetime_conversion: '2026-07-17 09:00:00',
      status: 'approved',
    });

    expect(lifecycle.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ conversion_id: 92 }),
      { adapter: 'postback', authoritative: false },
    );
  });

  it('enqueues the durable conversion snapshot without coupling to Point or wallet writers', async () => {
    lifecycle.ingest.mockResolvedValueOnce({
      outcome: 'applied',
      transition_version: 7,
    });
    const provisionalScore = {
      enabledForIngestion: jest.fn().mockReturnValue(true),
      enqueuePersistedConversion: jest.fn().mockResolvedValue(1),
    };
    const service = new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
      undefined,
      undefined,
      undefined,
      provisionalScore as never,
    );
    const payload = {
      conversion_id: 93,
      conversion_status: 'approved',
      offer_id: 10,
    };

    await service.upsertConversion(payload);

    expect(provisionalScore.enqueuePersistedConversion).toHaveBeenCalledWith(
      expect.objectContaining({ conversion_id: 93 }),
      undefined,
      { authoritative: true, transitionVersion: 7 },
    );
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
