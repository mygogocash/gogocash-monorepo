import { mapAccesstradeConversionToConversionPayload } from 'src/accesstrade/accesstrade.mappers';
import { mapOptimiseConversionToConversionPayload } from 'src/optimise/optimise.mappers';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import { isHoldKept, LEGACY_KEEP_STAMP_FIELDS } from './hold-keep-record';

/*
 * #5862 W-1: a Keep made before #5218 left only a stamp in `raw`
 * (`hold_kept_at`, `hold_kept_by`, `hold_kept_note`), and that stamp still
 * counts as kept (`isHoldKept`). The Involve postback mapper drops those keys
 * from the query it copies into `raw`; the AccessTrade and Optimise mappers
 * copy every field but credentials, so a notice that sent them planted a
 * forged Keep on a held order. The shared ingest write now drops them from
 * every partner payload, whatever its mapper did. Our own Keep, which writes
 * the stamp with a dotted `$set`, and our own replay of a stored row keep it.
 */

type Doc = Record<string, unknown>;

afterEach(() => {
  delete process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED;
});

const USER_ID = 'aaaaaaaaaaaaaaaaaaaa5862';

/** What a forger sends: a Keep by "Super Admin" with a note. */
const FORGED_KEEP = {
  hold_kept_at: '2026-11-01T00:00:00.000Z',
  hold_kept_by: 'Super Admin',
  hold_kept_note: 'Reviewed, keep held',
} as const;

describe('conversion ingest > a partner cannot plant a Keep stamp (#5862 W-1)', () => {
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(null)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
      }),
    }),
  };
  const deeplinkModel = {
    exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
    findOne: jest.fn(() => queryReturning({ _id: 'dl-stub' })),
  };
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    })),
  };
  const lifecycle = { ingest: jest.fn() };

  function makeService(): ConversionIngestService {
    return new ConversionIngestService(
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
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  }

  /** The payload of the last write the lifecycle was asked to make. */
  const ingested = (): Doc => {
    const calls = lifecycle.ingest.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1][0] as Doc;
  };

  const expectNoStamp = (payload: Doc): void => {
    const raw = (payload.raw ?? {}) as Doc;
    for (const field of LEGACY_KEEP_STAMP_FIELDS) {
      expect(raw).not.toHaveProperty(field);
    }
    expect(isHoldKept(payload)).toBe(false);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    conversionModel.updateOne
      .mockReset()
      .mockResolvedValue({ acknowledged: true, matchedCount: 1 });
    conversionModel.findOne
      .mockReset()
      .mockImplementation(() => queryReturning(null));
    lifecycle.ingest
      .mockReset()
      .mockResolvedValue({ outcome: 'applied', transition_version: 1 });
  });

  const accesstradeNotice = (): Doc => ({
    conversionId: 'AT-5862',
    campaignId: '10',
    uid: USER_ID,
    status: 'pending',
    reward: '5',
    ...FORGED_KEEP,
  });

  const optimiseNotice = (): Doc => ({
    conversionId: 'OP-5862',
    productId: '10',
    uid: USER_ID,
    status: 'pending',
    commission: '5',
    ...FORGED_KEEP,
  });

  it('the AccessTrade mapper still copies the stamp into raw (the hole this closes)', () => {
    const mapped =
      mapAccesstradeConversionToConversionPayload(accesstradeNotice());
    expect(mapped?.raw).toMatchObject(FORGED_KEEP);
  });

  it('an AccessTrade postback carrying hold_kept_* never lands them', async () => {
    const mapped = mapAccesstradeConversionToConversionPayload(
      accesstradeNotice(),
    ) as Doc;

    await makeService().upsertFromNetworkPostback(mapped, 'accesstrade');

    expectNoStamp(ingested());
    // The partner's own fields are still kept.
    expect((ingested().raw as Doc).status).toBe('pending');
    // The caller's payload is not changed in place.
    expect(mapped.raw).toMatchObject(FORGED_KEEP);
  });

  it('an Optimise postback carrying hold_kept_* never lands them', async () => {
    const mapped = mapOptimiseConversionToConversionPayload(
      optimiseNotice(),
    ) as Doc;
    expect(mapped.raw).toMatchObject(FORGED_KEEP);

    await makeService().upsertFromNetworkPostback(mapped, 'optimise');

    expectNoStamp(ingested());
  });

  it('an Impact postback whose raw carried hold_kept_* never lands them', async () => {
    // The Impact mapper keeps a fixed list of fields today; this is the
    // shared write's own fence for a mapper that one day copies more.
    await makeService().upsertFromNetworkPostback(
      {
        conversion_id: 5862,
        provider_conversion_id: 'IM-5862',
        source: 'impact',
        offer_id: 10,
        merchant_id: 77,
        aff_sub1: `user_id:${USER_ID}`,
        conversion_status: 'pending',
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        raw: { Id: 'IM-5862', ...FORGED_KEEP },
      },
      'impact',
    );

    expectNoStamp(ingested());
  });

  it.each([
    ['AccessTrade', 'accesstrade', accesstradeNotice] as const,
    ['Optimise', 'optimise', optimiseNotice] as const,
  ])(
    'a %s pull row carrying hold_kept_* never lands them',
    async (_name, source, notice) => {
      const mapped = (
        source === 'accesstrade'
          ? mapAccesstradeConversionToConversionPayload(notice())
          : mapOptimiseConversionToConversionPayload(notice())
      ) as Doc;

      await makeService().upsertFromAuthoritativePull(mapped, source);

      expectNoStamp(ingested());
    },
  );

  it('an Involve postback lane payload whose raw carried hold_kept_* never lands them', async () => {
    await makeService().upsertConversion(
      {
        conversion_id: 905862,
        offer_id: 10,
        merchant_id: 77,
        source: 'involve',
        aff_sub1: `user_id:${USER_ID}`,
        conversion_status: 'pending',
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        raw: { conversion_id: '905862', ...FORGED_KEEP },
      },
      { adapter: 'postback', authoritative: false },
    );

    expectNoStamp(ingested());
  });

  it('a partner write through the default (pull) options never lands them', async () => {
    await makeService().upsertConversion({
      conversion_id: 915862,
      offer_id: 10,
      merchant_id: 77,
      source: 'involve',
      conversion_status: 'pending',
      currency: 'THB',
      sale_amount: 100,
      payout: 5,
      raw: { ...FORGED_KEEP },
    });

    expectNoStamp(ingested());
  });

  it('our own replay of a stored row (the admin re-approval sweep) keeps the stamp a real Keep wrote', async () => {
    await makeService().upsertConversion(
      {
        conversion_id: 925862,
        offer_id: 10,
        merchant_id: 77,
        source: 'involve',
        aff_sub1: `user_id:${USER_ID}`,
        conversion_status: 'approved',
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        raw: { ...FORGED_KEEP },
      },
      { adapter: 'admin', authoritative: true },
    );

    expect(ingested().raw).toMatchObject(FORGED_KEEP);
  });

  it('a real Keep still writes the record and the stamp', async () => {
    const now = new Date('2026-11-08T03:00:00.000Z');

    const matched = await makeService().recordQuarantineKeep('905862', {
      keptBy: 'Ops Admin',
      note: 'Waiting on the shop',
      now,
    });

    expect(matched).toBe(true);
    const [, update] = conversionModel.updateOne.mock.calls[0] as [
      Doc,
      { $set: Doc },
    ];
    expect(update.$set).toMatchObject({
      hold_keep: { at: now, by: 'Ops Admin', note: 'Waiting on the shop' },
      'raw.hold_kept_at': now.toISOString(),
      'raw.hold_kept_by': 'Ops Admin',
      'raw.hold_kept_note': 'Waiting on the shop',
    });
  });
});
