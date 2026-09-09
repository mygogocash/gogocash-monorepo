import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { buildCampaignAudienceFilter } from './notification-campaign-audience';
import { NOTIFICATION_CAMPAIGNS_ENABLED_ENV } from './notification-campaign-enabled';
import { NotificationCampaignService } from './notification-campaign.service';

const CAMPAIGN_ID = new Types.ObjectId();

/**
 * `CountriesService` double.
 *
 * Both members are present deliberately: the repo has been burned by stubs that
 * omitted `listIso2Codes()` / `assertRegistered()` and passed until a real
 * caller reached the missing method.
 */
const countries = {
  listIso2Codes: jest.fn().mockResolvedValue(['TH', 'VN', 'LA']),
  assertRegistered: jest.fn().mockResolvedValue(undefined),
};

function harness(
  options: {
    campaign?: Record<string, unknown> | null;
    userCount?: number;
    reachableCount?: number;
    claimWins?: boolean;
    indexError?: Error;
  } = {},
) {
  const countCalls: Record<string, unknown>[] = [];
  const enqueued: Record<string, unknown>[] = [];

  const stored = {
    _id: CAMPAIGN_ID,
    name: 'Songkran',
    market: 'TH',
    status: 'draft',
    copy: { en: { title: 'EN', body: 'EN body' } },
    audience: { markets: ['TH'] },
    ...(options.campaign ?? {}),
  };
  let dueLeaseClaimed = false;

  const campaignModel = {
    find: jest.fn(() => ({
      sort: () => ({
        limit: () => ({ lean: () => Promise.resolve([stored]) }),
      }),
    })),
    findOne: jest.fn(() => ({
      lean: () =>
        Promise.resolve(options.campaign === null ? null : { ...stored }),
    })),
    findOneAndUpdate: jest.fn(
      (filter: Record<string, unknown>, update: Record<string, unknown>) => ({
        lean: () => {
          if (
            filter.status === 'scheduled' &&
            !('schedule_lease_token' in filter)
          ) {
            if (dueLeaseClaimed) return Promise.resolve(null);
            dueLeaseClaimed = true;
          }
          return Promise.resolve(
            options.claimWins === false
              ? null
              : { ...stored, ...(update.$set as Record<string, unknown>) },
          );
        },
      }),
    ),
    create: jest.fn((doc: Record<string, unknown>) =>
      Promise.resolve({ toObject: () => ({ _id: CAMPAIGN_ID, ...doc }) }),
    ),
    createIndexes: jest.fn(() =>
      options.indexError
        ? Promise.reject(options.indexError)
        : Promise.resolve([]),
    ),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };

  const outboxModel = {
    create: jest.fn((doc: Record<string, unknown>) => {
      enqueued.push(doc);
      return Promise.resolve(doc);
    }),
    createIndexes: jest.fn().mockResolvedValue([]),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
  };

  const recipientModel = { createIndexes: jest.fn().mockResolvedValue([]) };

  const userModel = {
    countDocuments: jest.fn((filter: Record<string, unknown>) => {
      countCalls.push(filter);
      return Promise.resolve(options.userCount ?? 0);
    }),
    aggregate: jest.fn().mockResolvedValue([
      {
        push:
          options.reachableCount === undefined
            ? []
            : [{ count: options.reachableCount }],
        email: [{ count: 0 }],
      },
    ]),
  };

  const service = new NotificationCampaignService(
    campaignModel as never,
    outboxModel as never,
    recipientModel as never,
    userModel as never,
    countries as never,
  );

  return {
    service,
    campaignModel,
    outboxModel,
    userModel,
    countCalls,
    enqueued,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  countries.listIso2Codes.mockResolvedValue(['TH', 'VN', 'LA']);
  delete process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV];
});

describe('previewAudience', () => {
  it('counts through the SAME filter the fan-out pages with', async () => {
    const h = harness({ userCount: 42 });

    const preview = await h.service.previewAudience(
      { countries: ['th'] },
      'TH',
    );

    expect(preview.recipient_count).toBe(42);
    expect(h.countCalls[0]).toEqual(
      buildCampaignAudienceFilter('TH', { countries: ['th'] }),
    );
  });

  it('short-circuits reachability when nobody matches', async () => {
    const h = harness({ userCount: 0 });
    await expect(h.service.previewAudience({}, 'TH')).resolves.toEqual({
      recipient_count: 0,
      reachable_count: 0,
      email_reachable_count: 0,
    });
  });

  it('persists operator-chosen channels instead of forcing push', async () => {
    const h = harness();
    await h.service.create(
      {
        name: 'Email blast',
        copy: { en: { title: 'Hi', body: 'There' } },
        audience: {},
        channels: ['email'],
      } as never,
      undefined,
      'TH',
    );
    expect(h.campaignModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ channels: ['email'] }),
    );
  });

  it('lists deliverable emails only when asked, mapped to id not _id', async () => {
    const h = harness({ userCount: 1, reachableCount: 0 });
    const emailId = new Types.ObjectId();
    h.userModel.aggregate.mockImplementation(async (pipeline: unknown[]) => {
      if (JSON.stringify(pipeline).includes('emailPreference')) {
        return [
          {
            _id: emailId,
            email: 'member@example.com',
            market: 'TH',
            country: 'TH',
          },
        ];
      }
      return [{ push: [], email: [{ count: 1 }] }];
    });

    await expect(
      h.service.previewAudience({}, 'TH', { listEmails: true }),
    ).resolves.toEqual({
      recipient_count: 1,
      reachable_count: 0,
      email_reachable_count: 1,
      emails: [
        {
          id: String(emailId),
          email: 'member@example.com',
          market: 'TH',
          country: 'TH',
        },
      ],
      emails_next_cursor: null,
    });
  });

  it('counts reachable users with bounded lookups and no unbounded distinct arrays', async () => {
    const h = harness({ userCount: 42, reachableCount: 17 });

    await expect(h.service.previewAudience({}, 'TH')).resolves.toEqual({
      recipient_count: 42,
      reachable_count: 17,
      email_reachable_count: 0,
    });

    expect(h.userModel.aggregate).toHaveBeenCalledTimes(1);
    const pipeline = h.userModel.aggregate.mock.calls[0][0];
    expect(pipeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          $match: buildCampaignAudienceFilter('TH', {}),
        }),
        expect.objectContaining({
          $facet: expect.objectContaining({
            push: expect.arrayContaining([
              expect.objectContaining({
                $lookup: expect.objectContaining({
                  from: 'pushdevices',
                  pipeline: expect.arrayContaining([{ $limit: 1 }]),
                }),
              }),
            ]),
            email: expect.any(Array),
          }),
        }),
      ]),
    );
    expect(JSON.stringify(pipeline)).not.toContain('distinct');
  });
});

describe('campaign contract projection', () => {
  it('falls back to draft when a persisted status is corrupted or legacy', async () => {
    const h = harness({ campaign: { status: 'legacy_blast' } });

    await expect(
      h.service.get(String(CAMPAIGN_ID), 'TH'),
    ).resolves.toMatchObject({ status: 'draft' });
  });
});

describe('audience scoping', () => {
  it('refuses an audience naming a market other than the CMS scope', async () => {
    const h = harness();
    await expect(
      h.service.previewAudience({ markets: ['VN'] }, 'TH'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a country that is not in the live registry', async () => {
    const h = harness();
    await expect(
      h.service.previewAudience({ countries: ['ZZ'] }, 'TH'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('send', () => {
  const dto = { expected_recipient_count: 3 };

  it('is refused while the fail-closed flag is unset', async () => {
    const h = harness({ userCount: 3 });
    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(h.enqueued).toHaveLength(0);
  });

  it('refuses when the audience no longer matches the confirmed count', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({ userCount: 9 });

    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.enqueued).toHaveLength(0);
  });

  it('refuses to fan out when the unique indexes could not be built', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({
      userCount: 3,
      indexError: new Error('index build failed'),
    });

    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(h.enqueued).toHaveLength(0);
  });

  it('seeds exactly ONE first batch and nothing else', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({ userCount: 3 });

    const campaign = await h.service.send(
      String(CAMPAIGN_ID),
      dto,
      undefined,
      'TH',
    );

    expect(campaign.status).toBe('sending');
    expect(h.enqueued).toHaveLength(1);
    expect(h.enqueued[0]).toMatchObject({ batch_number: 1, attempts: 0 });
  });

  it('loses the second click to the atomic transition rather than fanning out twice', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({ userCount: 3, claimWins: false });

    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.enqueued).toHaveLength(0);
  });

  it('refuses a campaign that is already sending', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({ userCount: 3, campaign: { status: 'sending' } });

    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('settles an empty audience as sent without queueing a batch', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({ userCount: 0 });

    const campaign = await h.service.send(
      String(CAMPAIGN_ID),
      { expected_recipient_count: 0 },
      undefined,
      'TH',
    );

    expect(campaign.status).toBe('sent');
    expect(h.enqueued).toHaveLength(0);
  });

  it('rejects a malformed campaign id before touching Mongo', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness();
    await expect(
      h.service.send('not-an-id', dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('scheduled send', () => {
  const now = new Date('2026-08-30T10:00:00.000Z');

  beforeEach(() => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    process.env.PUSH_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.PUSH_ENABLED;
  });

  it('requires an approved preview count when saving a schedule', async () => {
    const h = harness();

    await expect(
      h.service.create(
        {
          name: 'Scheduled',
          copy: { en: { title: 'a', body: 'b' } },
          audience: {},
          scheduled_at: '2026-08-30T10:00:00.000Z',
        } as never,
        undefined,
        'TH',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.campaignModel.create).not.toHaveBeenCalled();
  });

  it('starts a due schedule even when push is off so email-only campaigns can fire', async () => {
    delete process.env.PUSH_ENABLED;
    const h = harness({
      userCount: 3,
      campaign: {
        status: 'scheduled',
        scheduled_at: now,
        scheduled_recipient_count: 3,
      },
    });

    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);
    expect(h.enqueued).toHaveLength(1);
  });

  it('starts one due schedule when the fresh count still matches its approved preview', async () => {
    const h = harness({
      userCount: 3,
      campaign: {
        status: 'scheduled',
        scheduled_at: now,
        scheduled_recipient_count: 3,
      },
    });

    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

    expect(h.enqueued).toHaveLength(1);
    expect(h.enqueued[0]).toMatchObject({ batch_number: 1 });
    expect(h.campaignModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'scheduled',
        schedule_lease_token: expect.any(String),
      }),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'sending' }),
      }),
      expect.anything(),
    );
  });

  it('fails closed for schedule drift and requires operator review without queueing', async () => {
    const h = harness({
      userCount: 4,
      campaign: {
        status: 'scheduled',
        scheduled_at: now,
        scheduled_recipient_count: 3,
      },
    });

    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

    expect(h.enqueued).toHaveLength(0);
    expect(h.campaignModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'scheduled' }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'review_required',
          schedule_review_reason: 'audience_drift',
          schedule_actual_recipient_count: 4,
        }),
      }),
    );
  });

  it('fails closed for a legacy schedule with no approved count', async () => {
    const h = harness({
      userCount: 3,
      campaign: { status: 'scheduled', scheduled_at: now },
    });

    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

    expect(h.enqueued).toHaveLength(0);
    expect(h.campaignModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'review_required',
          schedule_review_reason: 'missing_approval',
        }),
      }),
    );
  });

  it('does not duplicate work when the due schedule is polled twice', async () => {
    const h = harness({
      userCount: 1,
      campaign: {
        status: 'scheduled',
        scheduled_at: now,
        scheduled_recipient_count: 1,
      },
    });

    await h.service.processDueSchedules(now);
    await h.service.processDueSchedules(now);

    expect(h.enqueued).toHaveLength(1);
  });
});

describe('cancel', () => {
  it('flips the status and settles the pending outbox rows', async () => {
    const h = harness({ campaign: { status: 'sending' } });

    const campaign = await h.service.cancel(
      String(CAMPAIGN_ID),
      undefined,
      'TH',
    );

    expect(campaign.status).toBe('cancelled');
    expect(h.outboxModel.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ status: { $in: ['retryable', 'leased'] } }),
      expect.anything(),
    );
  });

  it('refuses to cancel a campaign that already finished', async () => {
    const h = harness({ campaign: { status: 'sent' }, claimWins: false });
    await expect(
      h.service.cancel(String(CAMPAIGN_ID), undefined, 'TH'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('enqueueBatch', () => {
  it('treats a duplicate batch key as already-queued, not an error', async () => {
    const h = harness();
    h.outboxModel.create.mockRejectedValueOnce(
      Object.assign(new Error('dup'), { code: 11000 }),
    );

    await expect(
      h.service.enqueueBatch({
        campaignId: CAMPAIGN_ID,
        sendToken: 't',
        batchNumber: 2,
        cursorAfter: 'abc',
      }),
    ).resolves.toBe(false);
  });
});

describe('update', () => {
  it('refuses to edit a campaign that is already sending', async () => {
    const h = harness({ campaign: { status: 'sending' }, claimWins: false });

    await expect(
      h.service.update(
        String(CAMPAIGN_ID),
        {
          name: 'x',
          copy: { en: { title: 'a', body: 'b' } },
          audience: {},
        } as never,
        undefined,
        'TH',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('clears stale schedule approval evidence when a schedule becomes a draft', async () => {
    const h = harness({
      campaign: {
        status: 'scheduled',
        scheduled_recipient_count: 12,
        scheduled_at: new Date('2026-09-01T00:00:00.000Z'),
      },
    });

    await h.service.update(
      String(CAMPAIGN_ID),
      {
        name: 'draft again',
        copy: { en: { title: 'a', body: 'b' } },
        audience: {},
        scheduled_at: null,
      } as never,
      undefined,
      'TH',
    );

    expect(h.campaignModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $unset: expect.objectContaining({ scheduled_recipient_count: 1 }),
      }),
      expect.anything(),
    );
  });
});
