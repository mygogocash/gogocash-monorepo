import { Types } from 'mongoose';
import { PostHog } from 'posthog-node';

import {
  AggregatedProfileRow,
  buildPersonProfileProperties,
  churnRiskScore,
  isPersonProfileSyncEnabled,
  PersonProfileSyncService,
  rfmFrequencyScore,
  rfmMonetaryScore,
  rfmRecencyScore,
} from './person-profile-sync.service';
import { MongoPersonProfileSyncAdapter } from './person-profile-sync.mongo.adapter';

const mockIdentify = jest.fn();
const mockFlush = jest.fn();
const mockShutdown = jest.fn();
const mockCreatePostHogClient = jest.fn();

jest.mock('posthog-node', () => ({
  PostHog: jest.fn().mockImplementation(() => ({
    identify: mockIdentify,
    flush: mockFlush,
    shutdown: mockShutdown,
  })),
}));

jest.mock('./create-posthog-client', () => ({
  createPostHogClient: (...args: unknown[]) => mockCreatePostHogClient(...args),
}));

jest.mock('src/common/legacy-cron-gate', () => ({
  isLegacyCronEnabled: jest.fn(() => true),
}));

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

describe('person-profile RFM helpers', () => {
  it('rfmRecencyScore > bands days-since-last into 1–5', () => {
    expect(rfmRecencyScore(0)).toBe(5);
    expect(rfmRecencyScore(7)).toBe(5);
    expect(rfmRecencyScore(8)).toBe(4);
    expect(rfmRecencyScore(30)).toBe(4);
    expect(rfmRecencyScore(31)).toBe(3);
    expect(rfmRecencyScore(60)).toBe(3);
    expect(rfmRecencyScore(61)).toBe(2);
    expect(rfmRecencyScore(90)).toBe(2);
    expect(rfmRecencyScore(91)).toBe(1);
  });

  it('rfmFrequencyScore / rfmMonetaryScore > band counts and cashback', () => {
    expect(rfmFrequencyScore(1)).toBe(1);
    expect(rfmFrequencyScore(2)).toBe(2);
    expect(rfmFrequencyScore(4)).toBe(3);
    expect(rfmFrequencyScore(7)).toBe(4);
    expect(rfmFrequencyScore(11)).toBe(5);

    expect(rfmMonetaryScore(0)).toBe(1);
    expect(rfmMonetaryScore(100)).toBe(2);
    expect(rfmMonetaryScore(500)).toBe(3);
    expect(rfmMonetaryScore(1000)).toBe(4);
    expect(rfmMonetaryScore(5000)).toBe(5);
  });

  it('churnRiskScore > scales with staleness, capped at 100', () => {
    expect(churnRiskScore(0)).toBe(0);
    expect(churnRiskScore(45)).toBe(50);
    expect(churnRiskScore(90)).toBe(100);
    expect(churnRiskScore(180)).toBe(100);
  });

  it('buildPersonProfileProperties > bands approved cashback/points/LTV and never emits PII keys or a precise balance', () => {
    const now = new Date('2026-07-27T05:00:00.000Z');
    const row: AggregatedProfileRow = {
      _id: new Types.ObjectId(),
      approved_conversion_count_90d: 4,
      approved_cashback_90d: 750,
      last_approved_conversion_at: new Date('2026-07-20T05:00:00.000Z'),
      lifetime_points: 12_000,
      region: 'TH',
      locale: 'th',
    };

    const props = buildPersonProfileProperties(row, now);

    expect(props.approved_cashback_90d_band).toBe('500-1000');
    expect(props.lifetime_points_band).toBe('5000-25000');
    expect(props.predicted_ltv_band).toBe('500-1000');
    expect(props.approved_conversion_count_90d).toBe(4);
    expect(props.last_approved_conversion_at).toBe('2026-07-20T05:00:00.000Z');
    expect(props.days_since_last_conversion).toBe(7);
    expect(props.rfm_recency).toBe(5);
    expect(props.rfm_frequency).toBe(3);
    expect(props.rfm_monetary).toBe(3);
    expect(props.rfm_segment).toBe('533');
    expect(props.churn_risk_score).toBe(8);
    expect(props.region).toBe('TH');
    expect(props.locale).toBe('th');

    // No precise money value anywhere — only bands, counts, and timestamps.
    expect(props).not.toHaveProperty('lifetime_cashback');
    expect(props).not.toHaveProperty('lifetime_cashback_band');
    expect(props).not.toHaveProperty('approved_cashback_90d');
    expect(Object.values(props)).not.toContain(750);

    expect(props).not.toHaveProperty('email');
    expect(props).not.toHaveProperty('phone_e164');
    expect(props).not.toHaveProperty('full_name');
    expect(props).not.toHaveProperty('username');
    expect(props).not.toHaveProperty('email_sha256');
    expect(props).not.toHaveProperty('phone_sha256');
  });

  it('buildPersonProfileProperties > given no approved conversion yet > then omits last_approved_conversion_at', () => {
    const now = new Date('2026-07-27T05:00:00.000Z');
    const row: AggregatedProfileRow = {
      _id: new Types.ObjectId(),
      approved_conversion_count_90d: 0,
      approved_cashback_90d: 0,
      last_approved_conversion_at: null,
      lifetime_points: 0,
    };

    const props = buildPersonProfileProperties(row, now);

    expect(props.last_approved_conversion_at).toBeUndefined();
    expect(props.approved_conversion_count_90d).toBe(0);
    expect(props.approved_cashback_90d_band).toBe('0-100');
  });
});

describe('isPersonProfileSyncEnabled', () => {
  it('is fail-closed: only literal true enables the job', () => {
    expect(isPersonProfileSyncEnabled({})).toBe(false);
    expect(
      isPersonProfileSyncEnabled({ PERSON_PROFILE_SYNC_ENABLED: '' }),
    ).toBe(false);
    expect(
      isPersonProfileSyncEnabled({ PERSON_PROFILE_SYNC_ENABLED: 'false' }),
    ).toBe(false);
    expect(
      isPersonProfileSyncEnabled({ PERSON_PROFILE_SYNC_ENABLED: 'true' }),
    ).toBe(true);
    expect(
      isPersonProfileSyncEnabled({ PERSON_PROFILE_SYNC_ENABLED: ' TRUE ' }),
    ).toBe(true);
  });
});

describe('PersonProfileSyncService', () => {
  const ORIGINAL_ENV = process.env;
  let aggregateExec: jest.Mock;
  let allowDiskUse: jest.Mock;
  let conversionModel: { aggregate: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.PERSON_PROFILE_SYNC_ENABLED = 'true';
    (isLegacyCronEnabled as jest.Mock).mockReturnValue(true);

    aggregateExec = jest.fn().mockResolvedValue([]);
    allowDiskUse = jest.fn().mockReturnValue({ exec: aggregateExec });
    conversionModel = {
      aggregate: jest.fn().mockReturnValue({ allowDiskUse }),
    };

    mockCreatePostHogClient.mockReturnValue(
      new PostHog('test-key') as unknown as PostHog,
    );
    mockFlush.mockResolvedValue(undefined);
    mockShutdown.mockResolvedValue(undefined);
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('nightlyPersonProfileSync > given legacy cron off > then no-ops', async () => {
    (isLegacyCronEnabled as jest.Mock).mockReturnValue(false);
    const service = new PersonProfileSyncService(
      new MongoPersonProfileSyncAdapter(conversionModel as never),
    );
    const runSync = jest.spyOn(service, 'runSync');

    await service.nightlyPersonProfileSync();

    expect(runSync).not.toHaveBeenCalled();
  });

  it('nightlyPersonProfileSync > given PERSON_PROFILE_SYNC_ENABLED off > then no-ops', async () => {
    delete process.env.PERSON_PROFILE_SYNC_ENABLED;
    const service = new PersonProfileSyncService(
      new MongoPersonProfileSyncAdapter(conversionModel as never),
    );
    const runSync = jest.spyOn(service, 'runSync');

    await service.nightlyPersonProfileSync();

    expect(runSync).not.toHaveBeenCalled();
  });

  it('aggregateActiveProfiles > uses one $group and allowDiskUse', async () => {
    const service = new PersonProfileSyncService(
      new MongoPersonProfileSyncAdapter(conversionModel as never),
    );
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-27T05:00:00.000Z'));

    await service.aggregateActiveProfiles();

    expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
    const pipeline = conversionModel.aggregate.mock.calls[0][0] as Record<
      string,
      unknown
    >[];
    const groupStages = pipeline.filter((stage) => '$group' in stage);
    expect(groupStages).toHaveLength(1);

    const match = pipeline[0].$match as {
      datetime_conversion: { $gte: Date };
      conversion_status: { $in: string[] };
    };
    expect(match.datetime_conversion.$gte.toISOString()).toBe(
      '2026-04-28T05:00:00.000Z',
    );
    // Only approved conversions feed the profile — pending and rejected rows
    // must never inflate "approved" cashback or conversion counts. `paid` IS
    // approved (legacy spelling), so it is counted, not excluded.
    const statusPatterns = match.conversion_status.$in;
    for (const included of ['approved', 'paid']) {
      expect(statusPatterns.includes(included)).toBe(true);
    }
    for (const excluded of ['pending', 'rejected', 'quarantined']) {
      expect(statusPatterns.includes(excluded)).toBe(false);
    }

    const consentMatch = pipeline.find(
      (stage) =>
        typeof stage.$match === 'object' &&
        stage.$match !== null &&
        'consent.purposes' in (stage.$match as object),
    );
    expect(consentMatch).toBeDefined();
    expect(allowDiskUse).toHaveBeenCalledWith(true);

    jest.useRealTimers();
  });

  it('aggregateActiveProfiles > given a disabled or anonymized user > then excludes them from the sync (PH-1.3)', async () => {
    const service = new PersonProfileSyncService(
      new MongoPersonProfileSyncAdapter(conversionModel as never),
    );

    await service.aggregateActiveProfiles();

    const pipeline = conversionModel.aggregate.mock.calls[0][0] as Record<
      string,
      unknown
    >[];
    const exclusionMatch = pipeline.find(
      (stage) =>
        typeof stage.$match === 'object' &&
        stage.$match !== null &&
        'user_disabled' in (stage.$match as object),
    );
    expect(exclusionMatch).toBeDefined();
    const match = exclusionMatch!.$match as {
      user_disabled: unknown;
      user_anonymized_at: unknown;
    };
    expect(match.user_disabled).toEqual({ $ne: true });
    expect(match.user_anonymized_at).toBeNull();

    const addFields = pipeline.find(
      (stage) =>
        typeof stage.$addFields === 'object' &&
        stage.$addFields !== null &&
        'user_disabled' in (stage.$addFields as object),
    );
    expect(addFields).toBeDefined();
  });

  it('runSync > identifies consented rows with flushAt 100 and no PII', async () => {
    const userId = new Types.ObjectId();
    aggregateExec.mockResolvedValue([
      {
        _id: userId,
        approved_conversion_count_90d: 2,
        approved_cashback_90d: 250,
        last_approved_conversion_at: new Date('2026-07-25T05:00:00.000Z'),
        lifetime_points: 400,
        region: 'TH',
        locale: 'en',
      } satisfies AggregatedProfileRow,
    ]);

    const service = new PersonProfileSyncService(
      new MongoPersonProfileSyncAdapter(conversionModel as never),
    );
    const result = await service.runSync(new Date('2026-07-27T05:00:00.000Z'));

    expect(result).toEqual({ synced: 1 });
    expect(mockCreatePostHogClient).toHaveBeenCalledWith(
      expect.objectContaining({ flushAt: 100 }),
    );
    expect(mockIdentify).toHaveBeenCalledTimes(1);
    const identifyArg = mockIdentify.mock.calls[0][0];
    expect(identifyArg.distinctId).toBe(userId.toString());
    expect(identifyArg.properties.$set).toMatchObject({
      approved_cashback_90d_band: '100-500',
      lifetime_points_band: '100-500',
      predicted_ltv_band: '100-500',
      approved_conversion_count_90d: 2,
      last_approved_conversion_at: '2026-07-25T05:00:00.000Z',
    });
    expect(identifyArg.properties.$set).not.toHaveProperty('email');
    expect(identifyArg.properties.$set).not.toHaveProperty('phone_e164');
    expect(identifyArg.properties.$set).not.toHaveProperty('full_name');
    expect(identifyArg.properties.$set).not.toHaveProperty('lifetime_cashback');
    expect(identifyArg.properties.$set).not.toHaveProperty(
      'lifetime_cashback_band',
    );
    expect(mockFlush).toHaveBeenCalled();
    expect(mockShutdown).toHaveBeenCalledWith(3_000);
  });

  it('runSync > given no PostHog client > then syncs zero', async () => {
    mockCreatePostHogClient.mockReturnValue(null);
    const service = new PersonProfileSyncService(
      new MongoPersonProfileSyncAdapter(conversionModel as never),
    );

    await expect(service.runSync()).resolves.toEqual({ synced: 0 });
    expect(mockIdentify).not.toHaveBeenCalled();
  });
});
