import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { matchesMongoFilter } from 'src/test-support/matches-mongo-filter';

import { campaignApprovalHash } from './campaign-inbox-rules';
import { MongoCampaignMemberReadAdapter } from './campaign-member-read.mongo.adapter';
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
    /** The outbox port's index setup fails (the campaign port's is `indexError`). */
    outboxIndexError?: Error;
    /** The recipient port's index setup fails. */
    recipientIndexError?: Error;
    inboxIndexError?: Error;
    auditDb?: unknown;
  } = {},
) {
  const countCalls: Record<string, unknown>[] = [];
  /** Every batch the service handed the outbox port, as it was given. */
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

  // The model is only the audit's raw database handle now (#6400 Part 23):
  // every write goes through the campaign port.
  const campaignModel = options.auditDb ? { db: { db: options.auditDb } } : {};

  // The six compare-and-set writes of the admin's state changes (#6400 Part
  // 22). Like the stored campaign, each answers the row after the write, or
  // `null` when the claim is lost (`claimWins: false`) or the campaign is not in
  // one of the statuses the call names, as the adapter's filter would. What the
  // adapter sends for each (the filter, the `$set`, the `$unset`, the options)
  // is pinned in `notification-campaign.mongo.adapter.spec.ts` and the shared
  // contract.
  const answer = (
    statuses: readonly string[] | undefined,
    set: Record<string, unknown>,
  ) =>
    Promise.resolve(
      options.claimWins === false ||
        (statuses && !statuses.includes(String(stored.status)))
        ? null
        : { ...stored, ...set },
    );
  /** The fields a claim sets from the start it is given. */
  const startSet = (start: Record<string, unknown>) => ({
    status: start.status,
    send_token: start.sendToken,
    send_started_at: start.startedAt,
    recipient_count: start.recipientCount,
    dispatched_count: 0,
    sent_at: start.sentAt,
    approval_required: true,
    ...(start.audit ? { audience_audit: start.audit } : {}),
  });
  const adminWrites = () => ({
    saveEdits: jest.fn(
      (
        _id: Types.ObjectId,
        _market: string,
        statuses: readonly string[],
        edit: Record<string, unknown>,
      ) => answer(statuses, { ...edit, approval_required: true }),
    ),
    cancelUnsent: jest.fn(
      (
        _id: Types.ObjectId,
        _market: string,
        statuses: readonly string[],
        at: Date,
      ) =>
        answer(statuses, {
          status: 'cancelled',
          cancelled_at: at,
          approval_required: true,
        }),
    ),
    cancelInFlight: jest.fn(
      (
        _id: Types.ObjectId,
        _market: string,
        statuses: readonly string[],
        at: Date,
      ) => answer(statuses, { status: 'cancelled', cancelled_at: at }),
    ),
    approve: jest.fn(
      (
        _id: Types.ObjectId,
        _market: string,
        statuses: readonly string[],
        _expectedUpdatedAt: Date | undefined,
        approval: { by: string; at: Date; contentHash: string },
      ) =>
        answer(statuses, {
          approved_by: approval.by,
          approved_at: approval.at,
          approved_content_hash: approval.contentHash,
        }),
    ),
    sendBack: jest.fn(
      (
        _id: Types.ObjectId,
        _market: string,
        statuses: readonly string[],
        _expectedUpdatedAt: Date | undefined,
        note: { note: string; by: string; at: Date },
      ) =>
        answer(statuses, {
          status: 'draft',
          scheduled_at: null,
          schedule_attempts: 0,
          send_back: note,
        }),
    ),
    retract: jest.fn(
      (
        _id: Types.ObjectId,
        _market: string,
        retraction: { at: Date; by: string; reason: string },
      ) =>
        answer(undefined, {
          retracted_at: retraction.at,
          retracted_by: retraction.by,
          retract_reason: retraction.reason,
        }),
    ),
  });

  // The campaign port's four calls this service makes (#6400 Part 21): the
  // index build, the list, the creation and the read by id and market. What the
  // adapter sends for each (the filter, sort, limit, `lean`, the document, the
  // `toObject()`) is pinned in `notification-campaign.mongo.adapter.spec.ts` and
  // the shared contract.
  const campaigns = {
    ...adminWrites(),
    // The two paths that start a send and the scheduler's marks (#6400 Part
    // 23). Like the old model double they answer the stored campaign with the
    // fields the claim sets (no status check: the service refuses a status
    // before it claims), or `null` when the claim is lost (`claimWins:
    // false`). The lease answers once, so a second poll finds nothing due.
    // What the adapter sends for each is pinned in
    // `notification-campaign.mongo.adapter.spec.ts` and the shared contract.
    claimForSend: jest.fn(
      (
        _id: Types.ObjectId,
        _market: string,
        _statuses: readonly string[],
        _expectedUpdatedAt: Date | undefined,
        _pin: { approvedBy: string; approvedContentHash: string },
        start: Record<string, unknown>,
      ) =>
        answer(undefined, {
          ...startSet(start),
          cancelled_at: null,
          ...(start.sentBy ? { sent_by: start.sentBy } : {}),
        }),
    ),
    leaseDueSchedule: jest.fn(
      (_now: Date, leaseToken: string, leaseExpiresAt: Date) => {
        if (dueLeaseClaimed) return Promise.resolve(null);
        dueLeaseClaimed = true;
        return answer(undefined, {
          schedule_lease_token: leaseToken,
          schedule_lease_expires_at: leaseExpiresAt,
        });
      },
    ),
    claimScheduledSend: jest.fn(
      (
        _id: Types.ObjectId,
        _leaseToken: string,
        _pin: { approvedBy: string; approvedContentHash: string },
        start: Record<string, unknown>,
      ) => answer(undefined, startSet(start)),
    ),
    markSendNeedsReview: jest.fn(() =>
      Promise.resolve<'applied' | 'lost'>('applied'),
    ),
    markScheduleNeedsReview: jest.fn(() =>
      Promise.resolve<'applied' | 'lost'>('applied'),
    ),
    ensureIndexes: jest.fn(() =>
      options.indexError
        ? Promise.reject(options.indexError)
        : Promise.resolve(),
    ),
    listNewestInMarket: jest.fn(() => Promise.resolve([stored])),
    createCampaign: jest.fn((doc: Record<string, unknown>) =>
      Promise.resolve({ _id: CAMPAIGN_ID, ...doc }),
    ),
    findInMarket: jest.fn(() =>
      Promise.resolve(options.campaign === null ? null : { ...stored }),
    ),
  };

  // The campaign outbox port (#6400 Part 16). What the adapter sends for each
  // call (the row's status and attempts, the duplicate-key code, the cancel
  // filter) is pinned in `campaign-outbox.mongo.adapter.spec.ts` and the shared
  // contract.
  const outbox = {
    enqueueBatch: jest.fn((batch: Record<string, unknown>) => {
      enqueued.push(batch);
      return Promise.resolve<'queued' | 'duplicate'>('queued');
    }),
    ensureIndexes: jest.fn(() =>
      options.outboxIndexError
        ? Promise.reject(options.outboxIndexError)
        : Promise.resolve(),
    ),
    completeForCampaign: jest.fn().mockResolvedValue(0),
  };

  // The campaign recipient port (#6400 Part 17). The service only builds its
  // index through it; the adapter's call is pinned in
  // `campaign-recipient.mongo.adapter.spec.ts` and the shared contract.
  const recipients = {
    ensureIndexes: jest.fn(() =>
      options.recipientIndexError
        ? Promise.reject(options.recipientIndexError)
        : Promise.resolve(),
    ),
  };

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

  const updates = {
    ensureIndexes: jest.fn(() =>
      options.inboxIndexError
        ? Promise.reject(options.inboxIndexError)
        : Promise.resolve(),
    ),
  };

  const service = new NotificationCampaignService(
    campaignModel as never,
    outbox as never,
    recipients as never,
    // The member reads run in the module's adapter (#6400 Part 24c): the
    // real adapter over the same User stand-in.
    new MongoCampaignMemberReadAdapter(userModel as never),
    countries as never,
    campaigns as never,
    updates as never,
  );

  return {
    service,
    updates,
    campaignModel,
    campaigns,
    outbox,
    recipients,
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

/**
 * D5 (#4232): every campaign needs a second admin's approval of its content
 * before it sends. These are the harness campaign's fields plus a valid
 * approval of exactly that content (the harness stores market TH, a TH
 * audience and the EN copy unless `fields` says otherwise).
 */
function approvedBySecondAdmin(
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  const content = {
    market: 'TH',
    audience: { markets: ['TH'] },
    copy: { en: { title: 'EN', body: 'EN body' } },
    ...fields,
  };
  return {
    ...fields,
    approved_by: 'approver-1',
    approved_content_hash: campaignApprovalHash(content as never),
  };
}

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
      inbox_reachable_count: 0,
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
    expect(h.campaigns.createCampaign).toHaveBeenCalledWith(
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
      inbox_reachable_count: 1,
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
      inbox_reachable_count: 42,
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

describe('list switches (#2886)', () => {
  it('reports sending as off unless the flag is exactly 1', async () => {
    const h = harness();
    await expect(h.service.list('TH')).resolves.toMatchObject({
      sending_enabled: false,
    });

    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = 'true';
    await expect(h.service.list('TH')).resolves.toMatchObject({
      sending_enabled: false,
    });

    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    await expect(h.service.list('TH')).resolves.toMatchObject({
      sending_enabled: true,
    });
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

/**
 * The reads are open to viewer rank, and the preview can list deliverable
 * member emails page by page. A country-scoped admin used to read any market
 * by naming it in `?market`; the reads now stay inside the admin's markets.
 */
describe('admin geo scope on reads', () => {
  const TH_ONLY = {
    scope: { kind: 'country' as const, countryCodes: ['TH'] },
    countrySet: ['TH'] as const,
  };
  const VN_ONLY = {
    scope: { kind: 'country' as const, countryCodes: ['VN'] },
    countrySet: ['VN'] as const,
  };
  const VN_TH = {
    scope: { kind: 'country' as const, countryCodes: ['VN', 'TH'] },
    countrySet: ['VN', 'TH'] as const,
  };
  const EMPTY = {
    scope: { kind: 'region' as const, regionIds: ['missing-region'] },
    countrySet: [] as const,
  };

  it('refuses a preview email list for a market outside the admin scope before any read', async () => {
    const h = harness({ userCount: 5 });
    await expect(
      h.service.previewAudience({}, 'VN', { listEmails: true }, TH_ONLY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.userModel.countDocuments).not.toHaveBeenCalled();
    expect(h.userModel.aggregate).not.toHaveBeenCalled();
  });

  it('refuses an explicit TH preview for an admin without TH', async () => {
    const h = harness({ userCount: 5 });
    await expect(
      h.service.previewAudience({}, 'TH', {}, VN_ONLY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.userModel.countDocuments).not.toHaveBeenCalled();
  });

  it('previews an in-scope market as before', async () => {
    const h = harness({ userCount: 3 });
    await h.service.previewAudience({}, 'TH', {}, VN_TH);
    expect(h.countCalls[0]).toEqual(buildCampaignAudienceFilter('TH', {}));
  });

  it('defaults a preview with no market to the admin market, not TH', async () => {
    const h = harness({ userCount: 0 });
    await h.service.previewAudience({}, undefined, {}, VN_ONLY);
    expect(h.countCalls[0]).toEqual(buildCampaignAudienceFilter('VN', {}));
  });

  it('keeps TH as the no-market default when TH is in scope', async () => {
    const h = harness({ userCount: 0 });
    await h.service.previewAudience({}, undefined, {}, VN_TH);
    expect(h.countCalls[0]).toEqual(buildCampaignAudienceFilter('TH', {}));
  });

  it('refuses a preview for an empty country assignment before any read', async () => {
    const h = harness({ userCount: 5 });
    await expect(
      h.service.previewAudience({}, undefined, { listEmails: true }, EMPTY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.userModel.countDocuments).not.toHaveBeenCalled();
    expect(h.userModel.aggregate).not.toHaveBeenCalled();
  });

  it('refuses a campaign list for a market outside the admin scope before any read', async () => {
    const h = harness();
    await expect(h.service.list('VN', TH_ONLY)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(h.campaigns.listNewestInMarket).not.toHaveBeenCalled();
  });

  it('lists the admin market when no market is given', async () => {
    const h = harness();
    await h.service.list(undefined, VN_ONLY);
    expect(h.campaigns.listNewestInMarket).toHaveBeenCalledWith('VN', 200);
  });

  it('lists nothing for an empty country assignment', async () => {
    const h = harness();
    await expect(h.service.list(undefined, EMPTY)).resolves.toMatchObject({
      campaigns: [],
    });
    expect(h.campaigns.listNewestInMarket).not.toHaveBeenCalled();
  });

  it('refuses one campaign from a market outside the admin scope before any read', async () => {
    const h = harness({ campaign: { market: 'VN' } });
    await expect(
      h.service.get(String(CAMPAIGN_ID), 'VN', TH_ONLY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.campaigns.findInMarket).not.toHaveBeenCalled();
  });

  it('leaves HQ reading any market', async () => {
    const h = harness();
    await h.service.list('VN', HQ_ACCESS);
    expect(h.campaigns.listNewestInMarket).toHaveBeenCalledWith('VN', 200);
  });

  // #6400 Part 21 review, L1: nothing pinned which campaign was read, or in
  // which market.
  it('reads one campaign by its id, in the market asked for', async () => {
    const h = harness();
    await h.service.get(String(CAMPAIGN_ID), 'VN', HQ_ACCESS);
    expect(h.campaigns.findInMarket).toHaveBeenCalledTimes(1);
    const [id, market] = h.campaigns.findInMarket.mock.calls[0] as unknown as [
      Types.ObjectId,
      string,
    ];
    expect(id).toBeInstanceOf(Types.ObjectId);
    expect(String(id)).toBe(String(CAMPAIGN_ID));
    expect(market).toBe('VN');
  });
});

/**
 * Writes take the same market clamp as the reads. A region lead may act on a
 * campaign only in one of its own markets, so naming another market is refused
 * before any campaign is read or changed.
 */
describe('admin geo scope on writes', () => {
  const REGION_TH_LA = {
    scope: { kind: 'region' as const, regionIds: ['sea'] },
    countrySet: ['TH', 'LA'] as const,
  };
  const dto = { expected_recipient_count: 3 };

  beforeEach(() => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
  });

  it('refuses a send to a market outside the region before any campaign is read', async () => {
    const h = harness({ userCount: 3 });
    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, REGION_TH_LA, 'VN', 'sender-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.campaigns.findInMarket).not.toHaveBeenCalled();
    expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
    expect(h.enqueued).toHaveLength(0);
  });

  it('refuses a cancel of a campaign in a market outside the region', async () => {
    const h = harness({ campaign: { market: 'VN', status: 'sending' } });
    await expect(
      h.service.cancel(String(CAMPAIGN_ID), REGION_TH_LA, 'VN'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.campaigns.cancelUnsent).not.toHaveBeenCalled();
    expect(h.campaigns.cancelInFlight).not.toHaveBeenCalled();
    expect(h.outbox.completeForCampaign).not.toHaveBeenCalled();
  });

  it('refuses an approval of a campaign in a market outside the region', async () => {
    const h = harness({ campaign: { market: 'VN' } });
    await expect(
      h.service.approve(String(CAMPAIGN_ID), 'approver-1', REGION_TH_LA, 'VN'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.campaigns.findInMarket).not.toHaveBeenCalled();
    expect(h.campaigns.approve).not.toHaveBeenCalled();
  });

  it('refuses a retraction of a campaign in a market outside the region', async () => {
    const h = harness({ campaign: { market: 'VN', status: 'sent' } });
    await expect(
      h.service.retract(
        String(CAMPAIGN_ID),
        'Wrong list',
        'admin-1',
        REGION_TH_LA,
        'VN',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.campaigns.findInMarket).not.toHaveBeenCalled();
    expect(h.campaigns.retract).not.toHaveBeenCalled();
  });

  it('still lets the region cancel a campaign in its own market', async () => {
    const h = harness({ campaign: { status: 'sending' } });
    await expect(
      h.service.cancel(String(CAMPAIGN_ID), REGION_TH_LA, 'TH'),
    ).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('refuses a create in a market outside the region before anything is written', async () => {
    const h = harness();
    await expect(
      h.service.create(
        {
          name: 'Update',
          copy: { en: { title: 'News', body: 'Body' } },
          audience: {},
          channels: ['inbox'],
          category: 'service',
        } as never,
        REGION_TH_LA,
        'VN',
        'creator-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.campaigns.createCampaign).not.toHaveBeenCalled();
  });

  it('refuses an update of a campaign in a market outside the region', async () => {
    const h = harness({ campaign: { market: 'VN' } });
    await expect(
      h.service.update(
        String(CAMPAIGN_ID),
        {
          name: 'Edited',
          copy: { en: { title: 'News', body: 'Body' } },
          audience: {},
          channels: ['inbox'],
          category: 'service',
        } as never,
        REGION_TH_LA,
        'VN',
        'editor-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.campaigns.saveEdits).not.toHaveBeenCalled();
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

  // #5265: a definite refusal carries a contract code, so the admin says
  // plainly that nothing was sent instead of "may have started sending".
  it('503s CAMPAIGN_SENDING_DISABLED while the flag is unset, after the status check and before the count or any write (#5265)', async () => {
    const h = harness({ userCount: 3, campaign: approvedBySecondAdmin() });
    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
    ).rejects.toMatchObject({
      status: 503,
      response: {
        statusCode: 503,
        code: 'CAMPAIGN_SENDING_DISABLED',
        message:
          'Campaign sending is switched off on this environment, so this send did not start.',
      },
    });
    expect(h.campaigns.ensureIndexes).not.toHaveBeenCalled();
    expect(h.userModel.countDocuments).not.toHaveBeenCalled();
    expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
    expect(h.campaigns.markSendNeedsReview).not.toHaveBeenCalled();
    expect(h.campaigns.markScheduleNeedsReview).not.toHaveBeenCalled();
    expect(h.enqueued).toHaveLength(0);
  });

  // #5265 review L1: the switch refusal speaks for this send only, so a
  // campaign that is already sending says so instead of "did not start".
  it('answers a campaign already sending with 409 "already sending" while the flag is unset, not the switch refusal (#5265)', async () => {
    const h = harness({ userCount: 3, campaign: { status: 'sending' } });
    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
    ).rejects.toMatchObject({
      status: 409,
      message: 'This campaign is already sending.',
    });
    expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
    expect(h.enqueued).toHaveLength(0);
  });

  it.each([
    ['the campaign indexes', { indexError: new Error('index build failed') }],
    [
      'the In-app indexes',
      { inboxIndexError: new Error('inbox index build failed') },
    ],
  ])(
    '503s CAMPAIGN_INDEXES_NOT_READY when %s could not be built, before the count or any write (#5265)',
    async (_name, failure) => {
      process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
      process.env.CAMPAIGN_INBOX_ENABLED = '1';
      try {
        const h = harness({
          userCount: 3,
          campaign: approvedBySecondAdmin({
            channels: ['push', 'inbox'],
            category: 'service',
          }),
          ...failure,
        });
        await expect(
          h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
        ).rejects.toMatchObject({
          status: 503,
          response: {
            statusCode: 503,
            code: 'CAMPAIGN_INDEXES_NOT_READY',
            message:
              'Campaign indexes are not ready, so this send did not start.',
          },
        });
        expect(h.userModel.countDocuments).not.toHaveBeenCalled();
        expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
        expect(h.campaigns.markSendNeedsReview).not.toHaveBeenCalled();
        expect(h.campaigns.markScheduleNeedsReview).not.toHaveBeenCalled();
        expect(h.enqueued).toHaveLength(0);
      } finally {
        delete process.env.CAMPAIGN_INBOX_ENABLED;
      }
    },
  );

  it('refuses when the audience no longer matches the confirmed count', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({ userCount: 9, campaign: approvedBySecondAdmin() });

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
      campaign: approvedBySecondAdmin(),
    });

    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(h.enqueued).toHaveLength(0);
  });

  it('seeds exactly ONE first batch and nothing else', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({ userCount: 3, campaign: approvedBySecondAdmin() });

    const campaign = await h.service.send(
      String(CAMPAIGN_ID),
      dto,
      undefined,
      'TH',
    );

    expect(campaign.status).toBe('sending');
    expect(h.enqueued).toHaveLength(1);
    expect(h.enqueued[0]).toMatchObject({ batchNumber: 1 });
  });

  it("counts the campaign's stored audience in the send's market before the claim (#6400 Part 24c)", async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const audience = { countries: ['la'], membership_tiers: ['gogopass'] };
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin({ audience }),
    });

    await h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH');

    expect(h.countCalls).toEqual([buildCampaignAudienceFilter('TH', audience)]);
    expect(h.enqueued).toHaveLength(1);
  });

  it('loses the second click to the atomic transition rather than fanning out twice', async () => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({
      userCount: 3,
      claimWins: false,
      campaign: approvedBySecondAdmin(),
    });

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
    const h = harness({ userCount: 0, campaign: approvedBySecondAdmin() });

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

  // #6400 Part 21 review, L2: the status a new campaign is stored with was
  // not pinned on either side.
  it('stores a new schedule as scheduled with its approved count, and a save without a time as a draft', async () => {
    const h = harness();
    await h.service.create(
      {
        name: 'Scheduled',
        copy: { en: { title: 'a', body: 'b' } },
        audience: {},
        scheduled_at: '2026-08-30T10:00:00.000Z',
        expected_recipient_count: 3,
      } as never,
      undefined,
      'TH',
    );
    expect(h.campaigns.createCampaign).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'scheduled',
        scheduled_at: new Date('2026-08-30T10:00:00.000Z'),
        scheduled_recipient_count: 3,
      }),
    );

    await h.service.create(
      {
        name: 'Draft',
        copy: { en: { title: 'a', body: 'b' } },
        audience: {},
      } as never,
      undefined,
      'TH',
    );
    expect(h.campaigns.createCampaign).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'draft', scheduled_at: null }),
    );
    const creates = h.campaigns.createCampaign.mock.calls;
    expect(creates[creates.length - 1][0]).not.toHaveProperty(
      'scheduled_recipient_count',
    );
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
    expect(h.campaigns.createCampaign).not.toHaveBeenCalled();
  });

  it('starts a due schedule even when push is off so email-only campaigns can fire', async () => {
    delete process.env.PUSH_ENABLED;
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin({
        status: 'scheduled',
        scheduled_at: now,
        scheduled_recipient_count: 3,
      }),
    });

    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);
    expect(h.enqueued).toHaveLength(1);
  });

  it("recounts a due schedule's stored audience in its own market (#6400 Part 24c)", async () => {
    const audience = { countries: ['la'], membership_tiers: ['gogopass'] };
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin({
        market: 'VN',
        audience,
        status: 'scheduled',
        scheduled_at: now,
        scheduled_recipient_count: 3,
      }),
    });

    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

    expect(h.countCalls).toEqual([buildCampaignAudienceFilter('VN', audience)]);
    expect(h.enqueued).toHaveLength(1);
  });

  it('starts one due schedule when the fresh count still matches its approved preview', async () => {
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin({
        status: 'scheduled',
        scheduled_at: now,
        scheduled_recipient_count: 3,
      }),
    });

    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

    expect(h.enqueued).toHaveLength(1);
    expect(h.enqueued[0]).toMatchObject({ batchNumber: 1 });
    expect(h.campaigns.claimScheduledSend).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      expect.any(String),
      { approvedBy: 'approver-1', approvedContentHash: expect.any(String) },
      expect.objectContaining({ status: 'sending', recipientCount: 3 }),
    );
    // #6400 Part 23 review: the claim carries the token this run's lease was
    // taken with. With any other token a run whose lease had expired could
    // start a send beside the run that holds the lease now.
    const leaseToken = h.campaigns.leaseDueSchedule.mock.calls[0][1];
    expect(leaseToken).toEqual(expect.any(String));
    expect(h.campaigns.claimScheduledSend.mock.calls[0][1]).toBe(leaseToken);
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
    expect(h.campaigns.markScheduleNeedsReview).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      expect.any(String),
      'audience_drift',
      4,
    );
    // The review mark is fenced by the same lease token.
    expect(
      (h.campaigns.markScheduleNeedsReview.mock.calls[0] as unknown[])[1],
    ).toBe(h.campaigns.leaseDueSchedule.mock.calls[0][1]);
  });

  it('fails closed for a legacy schedule with no approved count', async () => {
    const h = harness({
      userCount: 3,
      campaign: { status: 'scheduled', scheduled_at: now },
    });

    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

    expect(h.enqueued).toHaveLength(0);
    expect(h.campaigns.markScheduleNeedsReview).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      expect.any(String),
      'missing_approval',
      undefined,
    );
  });

  it('does not duplicate work when the due schedule is polled twice', async () => {
    const h = harness({
      userCount: 1,
      campaign: approvedBySecondAdmin({
        status: 'scheduled',
        scheduled_at: now,
        scheduled_recipient_count: 1,
      }),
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
    expect(h.outbox.completeForCampaign).toHaveBeenCalledTimes(1);
    expect(h.outbox.completeForCampaign).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      expect.any(Date),
    );
  });

  it('ends the pending outbox rows at the wall clock of the write, and ignores the count the port answers', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-16T12:34:56.000Z'));
    try {
      const h = harness({ campaign: { status: 'sending' } });
      h.outbox.completeForCampaign.mockResolvedValue(5);

      await expect(
        h.service.cancel(String(CAMPAIGN_ID), undefined, 'TH'),
      ).resolves.toMatchObject({ status: 'cancelled' });

      expect(h.outbox.completeForCampaign).toHaveBeenCalledWith(
        CAMPAIGN_ID,
        new Date('2026-11-16T12:34:56.000Z'),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not touch the outbox when the campaign could not be cancelled', async () => {
    const h = harness({ campaign: { status: 'sent' }, claimWins: false });
    await expect(
      h.service.cancel(String(CAMPAIGN_ID), undefined, 'TH'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.outbox.completeForCampaign).not.toHaveBeenCalled();
  });

  it('lets a store failure of the outbox write out of the cancel', async () => {
    const h = harness({ campaign: { status: 'sending' } });
    const failure = new Error('store down');
    h.outbox.completeForCampaign.mockRejectedValueOnce(failure);
    await expect(
      h.service.cancel(String(CAMPAIGN_ID), undefined, 'TH'),
    ).rejects.toBe(failure);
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
    h.outbox.enqueueBatch.mockResolvedValueOnce('duplicate');

    await expect(
      h.service.enqueueBatch({
        campaignId: CAMPAIGN_ID,
        sendToken: 't',
        batchNumber: 2,
        cursorAfter: 'abc',
      }),
    ).resolves.toBe(false);
  });

  it('answers true when the port queued the batch, and hands it the key, the batch fields and the wall clock', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-16T12:34:56.000Z'));
    try {
      const h = harness();
      await expect(
        h.service.enqueueBatch({
          campaignId: CAMPAIGN_ID,
          sendToken: 't',
          batchNumber: 2,
          cursorAfter: 'abc',
        }),
      ).resolves.toBe(true);
      expect(h.outbox.enqueueBatch).toHaveBeenCalledTimes(1);
      expect(h.outbox.enqueueBatch).toHaveBeenCalledWith({
        campaignId: CAMPAIGN_ID,
        sendToken: 't',
        batchNumber: 2,
        cursorAfter: 'abc',
        idempotencyKey: `${String(CAMPAIGN_ID)}:t:abc`,
        availableAt: new Date('2026-11-16T12:34:56.000Z'),
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('builds the key of a first batch with "start" in place of the cursor', async () => {
    const h = harness();
    await h.service.enqueueBatch({
      campaignId: CAMPAIGN_ID,
      sendToken: 't',
      batchNumber: 1,
    });
    expect(h.outbox.enqueueBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `${String(CAMPAIGN_ID)}:t:start`,
        cursorAfter: undefined,
      }),
    );
  });

  it('throws any other failure of the port, and does not answer false for it', async () => {
    const h = harness();
    const failure = new Error('store down');
    h.outbox.enqueueBatch.mockRejectedValueOnce(failure);
    await expect(
      h.service.enqueueBatch({
        campaignId: CAMPAIGN_ID,
        sendToken: 't',
        batchNumber: 2,
      }),
    ).rejects.toBe(failure);
  });
});

describe('ensureIndexes', () => {
  it('asks the campaign model, the outbox port and the recipient port, all in one go, and caches the result', async () => {
    const h = harness();
    await h.service.ensureIndexes();
    await h.service.ensureIndexes();
    expect(h.campaigns.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(h.outbox.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(h.recipients.ensureIndexes).toHaveBeenCalledTimes(1);
  });

  it('starts all three together: each is asked before any of them has settled, so none is awaited before the next starts', async () => {
    const releases: Array<() => void> = [];
    const held = () =>
      new Promise<never[]>((resolve) => {
        releases.push(() => resolve([]));
      });
    const h = harness();
    h.campaigns.ensureIndexes.mockImplementation(
      held as unknown as () => Promise<void>,
    );
    h.outbox.ensureIndexes.mockImplementation(
      held as unknown as () => Promise<void>,
    );
    h.recipients.ensureIndexes.mockImplementation(
      held as unknown as () => Promise<void>,
    );

    const settled = jest.fn();
    const running = h.service.ensureIndexes().then(settled);
    // Let every microtask that could start a later build run first.
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();

    expect(h.campaigns.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(h.outbox.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(h.recipients.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();

    for (const release of releases) release();
    await running;
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('a failing recipient setup does not stop the other two from being asked, and is thrown as it is', async () => {
    const failure = new Error('recipient index build failed');
    const h = harness({ recipientIndexError: failure });
    await expect(h.service.ensureIndexes()).rejects.toBe(failure);
    expect(h.campaigns.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(h.outbox.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(h.recipients.ensureIndexes).toHaveBeenCalledTimes(1);
  });

  it('a failing outbox setup does not stop the other two from being asked', async () => {
    const failure = new Error('outbox index build failed');
    const h = harness({ outboxIndexError: failure });
    await expect(h.service.ensureIndexes()).rejects.toBe(failure);
    expect(h.campaigns.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(h.outbox.ensureIndexes).toHaveBeenCalledTimes(1);
    expect(h.recipients.ensureIndexes).toHaveBeenCalledTimes(1);
  });

  it('503s a send before any write when the recipient index could not be built', async () => {
    const dto = { expected_recipient_count: 3 };
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({
      userCount: 3,
      recipientIndexError: new Error('index build failed'),
      campaign: approvedBySecondAdmin(),
    });
    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(h.enqueued).toHaveLength(0);
    expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
  });

  it('clears the cache on a failure, so the next call asks again, and rethrows the failure itself', async () => {
    const failure = new Error('outbox index build failed');
    const h = harness();
    h.outbox.ensureIndexes.mockRejectedValueOnce(failure);
    await expect(h.service.ensureIndexes()).rejects.toBe(failure);
    await expect(h.service.ensureIndexes()).resolves.toBeUndefined();
    expect(h.outbox.ensureIndexes).toHaveBeenCalledTimes(2);
    // And a success is cached again.
    await h.service.ensureIndexes();
    expect(h.outbox.ensureIndexes).toHaveBeenCalledTimes(2);
  });

  it('503s a send before any write when the outbox indexes could not be built', async () => {
    const dto = { expected_recipient_count: 3 };
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    const h = harness({
      userCount: 3,
      outboxIndexError: new Error('index build failed'),
      campaign: approvedBySecondAdmin(),
    });
    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(h.enqueued).toHaveLength(0);
    expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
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

    // The edit names no scheduled_recipient_count, which the port removes from
    // the stored campaign (the adapter spec pins the `$unset`).
    expect(h.campaigns.saveEdits).toHaveBeenCalledTimes(1);
    const [, , , edit] = h.campaigns.saveEdits.mock.calls[0];
    expect(edit).toMatchObject({ status: 'draft', scheduled_at: null });
    expect(edit.scheduled_recipient_count).toBeUndefined();
  });
});

/* ------------------------------------------------------------------------ */
/* "GoGoCash updates" (inbox channel)                                        */
/* ------------------------------------------------------------------------ */

const DAY_MS = 24 * 60 * 60_000;

async function expectCode(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({
    status,
    response: expect.objectContaining({ statusCode: status, code }),
  });
}

const SERVICE_UPDATE = {
  status: 'draft',
  channels: ['inbox'],
  category: 'service',
  copy: { en: { title: 'New shops this week', body: 'Take a look.' } },
  created_by: 'author-1',
  updated_by: 'author-1',
  updatedAt: new Date('2026-09-26T00:00:00.000Z'),
};

describe('create and update — updates fields and authorship', () => {
  it('stores category, expiry, button labels and the author', async () => {
    const h = harness();
    const expires = new Date(Date.now() + 5 * DAY_MS).toISOString();

    await h.service.create(
      {
        name: 'Update',
        copy: {
          en: { title: 'News', body: 'Body', cta_label: ' Open wallet ' },
        },
        audience: {},
        channels: ['inbox'],
        category: 'service',
        path: '/wallet',
        expires_at: expires,
      } as never,
      undefined,
      'TH',
      'author-1',
    );

    expect(h.campaigns.createCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        channels: ['inbox'],
        category: 'service',
        expires_at: new Date(expires),
        created_by: 'author-1',
        updated_by: 'author-1',
        copy: {
          en: { title: 'News', body: 'Body', cta_label: 'Open wallet' },
        },
      }),
    );
  });

  it('refuses an inbox campaign with no category, with a stable code', async () => {
    const h = harness();
    await expectCode(
      h.service.create(
        {
          name: 'Update',
          copy: { en: { title: 'News', body: 'Body' } },
          audience: {},
          channels: ['inbox'],
        } as never,
        undefined,
        'TH',
        'author-1',
      ),
      400,
      'CATEGORY_REQUIRED',
    );
    expect(h.campaigns.createCampaign).not.toHaveBeenCalled();
  });

  it('refuses an inbox button path outside the allowlist', async () => {
    const h = harness();
    await expectCode(
      h.service.create(
        {
          name: 'Update',
          copy: { en: { title: 'News', body: 'Body', cta_label: 'Go' } },
          audience: {},
          channels: ['inbox'],
          category: 'service',
          path: '/settings',
        } as never,
        undefined,
        'TH',
        'author-1',
      ),
      400,
      'CTA_PATH_NOT_ALLOWED',
    );
  });

  it('clears any approval on edit and records the editor', async () => {
    const h = harness({
      campaign: { ...SERVICE_UPDATE, approved_by: 'approver-1' },
    });

    await h.service.update(
      String(CAMPAIGN_ID),
      {
        name: 'Edited',
        copy: { en: { title: 'News', body: 'Body' } },
        audience: {},
        channels: ['inbox'],
        category: 'service',
      } as never,
      undefined,
      'TH',
      'editor-2',
    );

    // The approval marks the port removes on every edit (`approved_by`,
    // `approved_at`, `approved_content_hash`) are pinned in the adapter spec
    // and the shared contract.
    const [, , , edit] = h.campaigns.saveEdits.mock.calls[0];
    expect(edit).toMatchObject({
      updated_by: 'editor-2',
      category: 'service',
    });
    expect(edit).not.toHaveProperty('created_by');
  });
});

describe('send — inbox guards', () => {
  const dto = { expected_recipient_count: 3 };

  beforeEach(() => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.CAMPAIGN_INBOX_ENABLED;
    delete process.env.PROMO_UPDATES_ENABLED;
  });

  it('503s CAMPAIGN_INBOX_DISABLED while the inbox flag is off', async () => {
    delete process.env.CAMPAIGN_INBOX_ENABLED;
    const h = harness({ userCount: 3, campaign: SERVICE_UPDATE });
    await expectCode(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
      503,
      'CAMPAIGN_INBOX_DISABLED',
    );
    expect(h.enqueued).toHaveLength(0);
  });

  it('409s PROMO_UPDATES_LOCKED for promotional while that flag is off', async () => {
    const h = harness({
      userCount: 3,
      campaign: {
        ...SERVICE_UPDATE,
        category: 'promotional',
        expires_at: new Date(Date.now() + 3 * DAY_MS),
        approved_by: 'approver-1',
      },
    });
    await expectCode(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
      409,
      'PROMO_UPDATES_LOCKED',
    );
    expect(h.enqueued).toHaveLength(0);
  });

  it('409s APPROVAL_REQUIRED for claim copy with no approver', async () => {
    const h = harness({
      userCount: 3,
      campaign: {
        ...SERVICE_UPDATE,
        copy: { en: { title: 'Earn up to 12% back', body: 'This week' } },
      },
    });
    await expectCode(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
      409,
      'APPROVAL_REQUIRED',
    );
    expect(h.enqueued).toHaveLength(0);
  });

  it('409s APPROVAL_REQUIRED when the author approved their own claim', async () => {
    const h = harness({
      userCount: 3,
      campaign: {
        ...SERVICE_UPDATE,
        copy: { en: { title: 'Earn 5% back', body: 'This week' } },
        approved_by: 'author-1',
      },
    });
    await expectCode(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
      409,
      'APPROVAL_REQUIRED',
    );
  });

  it('re-checks update fields at send time (a legacy inbox draft with no category)', async () => {
    const { category: _category, ...legacy } = SERVICE_UPDATE;
    void _category;
    const h = harness({ userCount: 3, campaign: legacy });
    await expectCode(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
      400,
      'CATEGORY_REQUIRED',
    );
  });

  it('refuses to start when the inbox indexes could not be built', async () => {
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin(SERVICE_UPDATE),
      inboxIndexError: new Error('index build failed'),
    });
    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(h.enqueued).toHaveLength(0);
  });

  it('sends an approved claim, pins the copy it validated, records the sender and the audience audit', async () => {
    const auditDb = {
      collection: (name: string) =>
        name === 'notification_campaigns'
          ? {
              findOne: () =>
                Promise.resolve({
                  market: 'TH',
                  audience: { markets: ['TH'] },
                }),
            }
          : {
              countDocuments: () => Promise.resolve(3),
              aggregate: () => ({
                toArray: () =>
                  Promise.resolve([
                    {
                      by_market: [{ _id: 'TH', count: 3 }],
                      by_country: [{ _id: 'TH', count: 3 }],
                      by_tier: [],
                      cross_check: [{ count: 3 }],
                    },
                  ]),
              }),
            },
    };
    const approvedClaim = {
      ...SERVICE_UPDATE,
      market: 'TH',
      audience: { markets: ['TH'] },
      copy: { en: { title: 'Earn 5% back', body: 'This week' } },
    };
    const h = harness({
      userCount: 3,
      auditDb,
      campaign: {
        ...approvedClaim,
        approved_by: 'approver-1',
        approved_content_hash: campaignApprovalHash(approvedClaim),
      },
    });

    const campaign = await h.service.send(
      String(CAMPAIGN_ID),
      dto,
      undefined,
      'TH',
      'sender-1',
    );

    expect(campaign.status).toBe('sending');
    expect(h.updates.ensureIndexes).toHaveBeenCalled();
    const [, , , version, pin, start] = h.campaigns.claimForSend.mock
      .calls[0] as unknown as [
      unknown,
      unknown,
      unknown,
      Date | undefined,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(version).toBe(SERVICE_UPDATE.updatedAt);
    expect(pin).toEqual({
      approvedBy: 'approver-1',
      approvedContentHash: campaignApprovalHash(approvedClaim),
    });
    expect(start).toMatchObject({
      sentBy: 'sender-1',
      audit: expect.objectContaining({
        audience_count: 3,
        counts_match: true,
      }),
    });
    expect(h.enqueued).toHaveLength(1);
  });
});

/**
 * D5 (founder, 31 Oct 2026; #4232 BE-18): every campaign that goes to members
 * needs a second admin before it sends, push-only and email-only included.
 * Until then only promotional campaigns and in-app copy with a claim did.
 */
describe('D5: every campaign needs a second admin (#4232)', () => {
  const dto = { expected_recipient_count: 3 };
  const VERSION = new Date('2026-10-30T00:00:00.000Z');
  const PUSH_ONLY = {
    channels: ['push'],
    created_by: 'author-1',
    updated_by: 'author-1',
    updatedAt: VERSION,
  };
  const EMAIL_ONLY = { ...PUSH_ONLY, channels: ['email'] };

  beforeEach(() => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
  });

  it.each([
    ['push-only', PUSH_ONLY],
    ['email-only', EMAIL_ONLY],
    ['legacy with no channels', { created_by: 'author-1' }],
  ])('reports approval_required on a %s campaign', async (_name, fields) => {
    const h = harness({ campaign: fields });
    await expect(
      h.service.get(String(CAMPAIGN_ID), 'TH'),
    ).resolves.toMatchObject({ approval_required: true });
  });

  /**
   * Review round 1, M1: a campaign that has left draft answers the rule it
   * left under. Before D5 a push-only or email-only send needed no second
   * admin, so the audit view must not call it an unapproved campaign.
   */
  describe('a campaign that has started sending or was cancelled', () => {
    it.each([
      ['sending', 'push-only', PUSH_ONLY],
      ['sent', 'push-only', PUSH_ONLY],
      ['sent', 'email-only', EMAIL_ONLY],
      ['cancelled', 'push-only', PUSH_ONLY],
    ])(
      'does not report a %s %s campaign from before D5 as one that needed a second admin',
      async (status, _name, fields) => {
        const h = harness({ campaign: { ...fields, status } });
        await expect(
          h.service.get(String(CAMPAIGN_ID), 'TH'),
        ).resolves.toMatchObject({ approval_required: false });
      },
    );

    it.each([
      [
        'a promotional campaign',
        { channels: ['inbox', 'push'], category: 'promotional' },
      ],
      [
        'in-app copy with a claim',
        {
          channels: ['inbox'],
          category: 'service',
          copy: { en: { title: 'Earn up to 12% back', body: 'Now' } },
        },
      ],
    ])(
      'reports %s sent before D5 as needing a second admin, as the rule then said',
      async (_name, fields) => {
        const h = harness({ campaign: { ...fields, status: 'sent' } });
        await expect(
          h.service.get(String(CAMPAIGN_ID), 'TH'),
        ).resolves.toMatchObject({ approval_required: true });
      },
    );

    it('keeps a push-only claim outside the earlier rule (it covered in-app copy only)', async () => {
      const h = harness({
        campaign: {
          ...PUSH_ONLY,
          status: 'sent',
          copy: { en: { title: 'Earn 12% back', body: 'Now' } },
        },
      });
      await expect(
        h.service.get(String(CAMPAIGN_ID), 'TH'),
      ).resolves.toMatchObject({ approval_required: false });
    });

    it.each(['sending', 'sent', 'cancelled'])(
      'reports a %s push-only campaign that D5 stamped as needing a second admin',
      async (status) => {
        const h = harness({
          campaign: { ...PUSH_ONLY, status, approval_required: true },
        });
        await expect(
          h.service.get(String(CAMPAIGN_ID), 'TH'),
        ).resolves.toMatchObject({ approval_required: true });
      },
    );

    it('answers each row of a list by its own status and stamp', async () => {
      const h = harness({ campaign: { ...PUSH_ONLY, status: 'sent' } });
      const { campaigns } = await h.service.list('TH');
      expect(campaigns.map((row) => row.approval_required)).toEqual([false]);
    });
  });

  describe('stamps the D5 rule on the row', () => {
    it('when a campaign is created', async () => {
      const h = harness();
      await h.service.create(
        {
          name: 'Push',
          copy: { en: { title: 'News', body: 'Body' } },
          audience: {},
          channels: ['push'],
        } as never,
        undefined,
        'TH',
        'author-1',
      );
      expect(h.campaigns.createCampaign).toHaveBeenCalledWith(
        expect.objectContaining({ approval_required: true }),
      );
    });

    it('when a campaign is saved', async () => {
      const h = harness({ campaign: PUSH_ONLY });
      await h.service.update(
        String(CAMPAIGN_ID),
        {
          name: 'Push',
          copy: { en: { title: 'News', body: 'Body' } },
          audience: {},
          channels: ['push'],
        } as never,
        undefined,
        'TH',
        'author-1',
      );
      // The stamp is the port method's own (`approval_required: true`, pinned
      // in the adapter spec and the contract): the edit carries no such field.
      expect(h.campaigns.saveEdits).toHaveBeenCalledTimes(1);
      expect(h.campaigns.saveEdits).toHaveBeenCalledWith(
        CAMPAIGN_ID,
        'TH',
        ['draft', 'scheduled', 'review_required'],
        expect.objectContaining({ status: 'draft' }),
      );
    });

    // #6400 Part 22 review, L1: nothing pinned the status an edit is saved
    // with when it carries a schedule.
    it('saves an edit that carries a schedule as scheduled, with its time and its approved count', async () => {
      const h = harness({ campaign: PUSH_ONLY });
      await h.service.update(
        String(CAMPAIGN_ID),
        {
          name: 'Push',
          copy: { en: { title: 'News', body: 'Body' } },
          audience: {},
          channels: ['push'],
          scheduled_at: '2026-08-30T10:00:00.000Z',
          expected_recipient_count: 3,
        } as never,
        undefined,
        'TH',
        'author-1',
      );
      expect(h.campaigns.saveEdits).toHaveBeenCalledTimes(1);
      expect(h.campaigns.saveEdits).toHaveBeenCalledWith(
        CAMPAIGN_ID,
        'TH',
        ['draft', 'scheduled', 'review_required'],
        expect.objectContaining({
          status: 'scheduled',
          scheduled_at: new Date('2026-08-30T10:00:00.000Z'),
          scheduled_recipient_count: 3,
        }),
      );
    });

    it('when an explicit send starts, so the sent row keeps reading true', async () => {
      const h = harness({
        userCount: 3,
        campaign: approvedBySecondAdmin(PUSH_ONLY),
      });
      await expect(
        h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'author-1'),
      ).resolves.toMatchObject({
        status: 'sending',
        approval_required: true,
      });
      // The stamp itself is pinned in the adapter spec and the contract.
      expect(h.campaigns.claimForSend).toHaveBeenCalledTimes(1);
    });

    it('when a due schedule starts', async () => {
      const now = new Date('2026-10-31T10:00:00.000Z');
      const h = harness({
        userCount: 3,
        campaign: approvedBySecondAdmin({
          ...PUSH_ONLY,
          status: 'scheduled',
          scheduled_at: now,
          scheduled_recipient_count: 3,
        }),
      });

      await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

      // The stamp itself is pinned in the adapter spec and the contract.
      expect(h.campaigns.claimScheduledSend).toHaveBeenCalledTimes(1);
    });

    it.each(['draft', 'scheduled', 'review_required'])(
      'when a %s campaign from before D5 is cancelled before it sends',
      async (status) => {
        const row = { _id: CAMPAIGN_ID, market: 'TH', ...PUSH_ONLY, status };
        const h = harness({ campaign: row });

        await expect(
          h.service.cancel(String(CAMPAIGN_ID), undefined, 'TH'),
        ).resolves.toMatchObject({
          status: 'cancelled',
          approval_required: true,
        });
      },
    );

    it('but not when a campaign that started sending before D5 is cancelled', async () => {
      const row = {
        _id: CAMPAIGN_ID,
        market: 'TH',
        ...PUSH_ONLY,
        status: 'sending',
      };
      const h = harness({ campaign: row });

      await expect(
        h.service.cancel(String(CAMPAIGN_ID), undefined, 'TH'),
      ).resolves.toMatchObject({
        status: 'cancelled',
        approval_required: false,
      });
      // The stamping write never reaches a campaign that is sending: the one
      // call that stamps names only the statuses before sending, and the
      // write that does cancel it names `sending`.
      expect(h.campaigns.cancelUnsent).toHaveBeenCalledTimes(1);
      expect(
        h.campaigns.cancelUnsent.mock.calls.map(([, , statuses]) => statuses),
      ).toEqual([['draft', 'scheduled', 'review_required']]);
      expect(
        h.campaigns.cancelInFlight.mock.calls.map(([, , statuses]) => statuses),
      ).toEqual([['sending']]);
      expect(h.outbox.completeForCampaign).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ['push-only', PUSH_ONLY],
    ['email-only', EMAIL_ONLY],
  ])(
    '409s APPROVAL_REQUIRED for a %s campaign no second admin approved, before any write',
    async (_name, fields) => {
      const h = harness({ userCount: 3, campaign: fields });
      await expect(
        h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'author-1'),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'APPROVAL_REQUIRED',
          message:
            'A second admin must approve this campaign before it is sent.',
        }),
      });
      expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
      expect(h.enqueued).toHaveLength(0);
    },
  );

  it('409s APPROVAL_REQUIRED when the writer approved their own push campaign', async () => {
    const h = harness({
      userCount: 3,
      campaign: {
        ...approvedBySecondAdmin(PUSH_ONLY),
        approved_by: 'author-1',
      },
    });
    await expectCode(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'author-1'),
      409,
      'APPROVAL_REQUIRED',
    );
    expect(h.enqueued).toHaveLength(0);
  });

  it('sends an approved push campaign, pinned to its version, approver and content', async () => {
    const campaign = approvedBySecondAdmin(PUSH_ONLY);
    const h = harness({ userCount: 3, campaign });

    await expect(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'author-1'),
    ).resolves.toMatchObject({ status: 'sending' });

    const [, , , version, pin] = h.campaigns.claimForSend.mock
      .calls[0] as unknown as [unknown, unknown, unknown, Date, unknown];
    expect(version).toBe(VERSION);
    expect(pin).toEqual({
      approvedBy: 'approver-1',
      approvedContentHash: campaign.approved_content_hash,
    });
    expect(h.updates.ensureIndexes).not.toHaveBeenCalled();
    expect(h.enqueued).toHaveLength(1);
  });

  describe('a due schedule', () => {
    const now = new Date('2026-10-31T10:00:00.000Z');
    const DUE = {
      ...PUSH_ONLY,
      status: 'scheduled',
      scheduled_at: now,
      scheduled_recipient_count: 3,
    };

    it('parks a push-only schedule no second admin approved', async () => {
      const h = harness({ userCount: 3, campaign: DUE });

      await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

      expect(h.enqueued).toHaveLength(0);
      expect(h.campaigns.markScheduleNeedsReview).toHaveBeenCalledWith(
        CAMPAIGN_ID,
        expect.any(String),
        'approval_required',
        3,
      );
    });

    it('starts an approved push-only schedule, pinned to its approver and content', async () => {
      const campaign = approvedBySecondAdmin(DUE);
      const h = harness({ userCount: 3, campaign });

      await expect(h.service.processDueSchedules(now)).resolves.toBe(1);

      expect(h.enqueued).toHaveLength(1);
      expect(h.campaigns.claimScheduledSend).toHaveBeenCalledWith(
        CAMPAIGN_ID,
        expect.any(String),
        {
          approvedBy: 'approver-1',
          approvedContentHash: campaign.approved_content_hash,
        },
        expect.anything(),
      );
    });
  });
});

/**
 * MEDIUM 5 — an edit racing an explicit send must never ride an approval.
 *
 * The approval stores the hash of the content it signed off. Send re-derives
 * the hash from what it read, and its atomic `draft -> sending` transition is
 * conditional on the SAME approver and hash still being on the document. Any
 * edit unsets both, so it wins or loses the race cleanly — even when it lands
 * in the same millisecond as the approval (an `updatedAt`-only pin misses that).
 */
describe('send — approval pinned to the approved content', () => {
  const dto = { expected_recipient_count: 3 };
  const claim = {
    ...SERVICE_UPDATE,
    market: 'TH',
    audience: { markets: ['TH'] },
    copy: { en: { title: 'Earn 5% back', body: 'This week' } },
  };

  beforeEach(() => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.CAMPAIGN_INBOX_ENABLED;
  });

  it('409s APPROVAL_REQUIRED when the copy changed after it was approved', async () => {
    const h = harness({
      userCount: 3,
      campaign: {
        ...claim,
        copy: { en: { title: 'Earn 50% back', body: 'This week' } },
        approved_by: 'approver-1',
        // Signed off on the 5% copy; the document now says 50%.
        approved_content_hash: campaignApprovalHash(claim),
      },
    });

    await expectCode(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
      409,
      'APPROVAL_REQUIRED',
    );
    expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
    expect(h.enqueued).toHaveLength(0);
  });

  it('refuses the send when an edit lands between its read and its transition, even in the same millisecond', async () => {
    const approved = {
      ...claim,
      _id: CAMPAIGN_ID,
      approved_by: 'approver-1',
      approved_content_hash: campaignApprovalHash(claim),
    };
    const h = harness({ userCount: 3, campaign: approved });
    // The racing edit: new copy, approval cleared by update(), and an
    // `updatedAt` identical to the one send read.
    const {
      approved_by: _approver,
      approved_content_hash: _hash,
      ...unapproved
    } = approved;
    void _approver;
    void _hash;
    const live: Record<string, unknown> = {
      ...unapproved,
      copy: { en: { title: 'Earn 50% back', body: 'This week' } },
      updated_by: 'author-1',
    };
    h.campaigns.claimForSend.mockImplementation(((
      id: Types.ObjectId,
      _market: string,
      _statuses: readonly string[],
      version: Date | undefined,
      pin: { approvedBy: string; approvedContentHash: string },
    ) =>
      Promise.resolve(
        matchesMongoFilter(
          {
            _id: id,
            ...(version ? { updatedAt: version } : {}),
            approved_by: pin.approvedBy,
            approved_content_hash: pin.approvedContentHash,
            status: live.status,
            market: live.market,
          },
          live,
        )
          ? live
          : null,
      )) as never);

    await expectCode(
      h.service.send(String(CAMPAIGN_ID), dto, undefined, 'TH', 'sender-1'),
      409,
      'CAMPAIGN_CHANGED',
    );
    expect(h.enqueued).toHaveLength(0);
  });
});

/**
 * #5265: the sender pins the version on their screen (`expected_updated_at`),
 * as the approver does. The send request reads the campaign itself, so
 * without the pin a stale screen would send a version that was saved, and
 * approved by a second admin, after that screen loaded.
 */
describe('send: pinned to the version the sender saw (#5265)', () => {
  const VERSION = new Date('2026-10-30T00:00:00.000Z');
  const SHOWN = VERSION.toISOString();
  /** A push campaign its writer saved at VERSION. */
  const PUSH_ONLY = {
    channels: ['push'],
    created_by: 'author-1',
    updated_by: 'author-1',
    updatedAt: VERSION,
  };
  /** The writer's later save: new copy at 00:05. */
  const LATER = {
    ...PUSH_ONLY,
    copy: { en: { title: 'Earn 50% back', body: 'This week' } },
    updatedAt: new Date('2026-10-30T00:05:00.000Z'),
  };

  const send = (h: ReturnType<typeof harness>, expectedUpdatedAt?: string) =>
    h.service.send(
      String(CAMPAIGN_ID),
      expectedUpdatedAt === undefined
        ? { expected_recipient_count: 3 }
        : {
            expected_recipient_count: 3,
            expected_updated_at: expectedUpdatedAt,
          },
      undefined,
      'TH',
      'sender-1',
    );

  /** Nothing counted, set up, written or queued: no member is reached. */
  function expectNothingStarted(h: ReturnType<typeof harness>) {
    expect(h.userModel.countDocuments).not.toHaveBeenCalled();
    expect(h.campaigns.ensureIndexes).not.toHaveBeenCalled();
    expect(h.campaigns.claimForSend).not.toHaveBeenCalled();
    expect(h.campaigns.markSendNeedsReview).not.toHaveBeenCalled();
    expect(h.campaigns.markScheduleNeedsReview).not.toHaveBeenCalled();
    expect(h.outbox.enqueueBatch).not.toHaveBeenCalled();
    expect(h.enqueued).toHaveLength(0);
  }

  beforeEach(() => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
  });

  it('sends when the pinned version is the stored one, and starts against it', async () => {
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin(PUSH_ONLY),
    });

    await expect(send(h, SHOWN)).resolves.toMatchObject({ status: 'sending' });

    const [, , , version] = h.campaigns.claimForSend.mock
      .calls[0] as unknown as [unknown, unknown, unknown, Date];
    expect(version.toISOString()).toBe(SHOWN);
    expect(h.enqueued).toHaveLength(1);
  });

  it('409s CAMPAIGN_CHANGED for a stale pin, even when a second admin approved the newer save, and starts nothing', async () => {
    // The writer saved new copy at 00:05 and a second admin approved it; the
    // sender's screen still shows 00:00.
    const h = harness({ userCount: 3, campaign: approvedBySecondAdmin(LATER) });

    await expect(send(h, SHOWN)).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({
        statusCode: 409,
        code: 'CAMPAIGN_CHANGED',
        message:
          'This campaign changed while you were reviewing it. Reload it and try again.',
      }),
    });
    expectNothingStarted(h);
  });

  it('409s CAMPAIGN_CHANGED for a stale pin before the approval gate, when the newer save is not approved yet', async () => {
    const h = harness({ userCount: 3, campaign: LATER });

    await expectCode(send(h, SHOWN), 409, 'CAMPAIGN_CHANGED');
    expectNothingStarted(h);
  });

  it('keeps the behaviour from before the pin when none is sent', async () => {
    const h = harness({ userCount: 3, campaign: approvedBySecondAdmin(LATER) });

    await expect(send(h)).resolves.toMatchObject({ status: 'sending' });

    const [, , , version] = h.campaigns.claimForSend.mock
      .calls[0] as unknown as [unknown, unknown, unknown, Date];
    // Still pinned to the version this request loaded.
    expect(version).toBe(LATER.updatedAt);
    expect(h.enqueued).toHaveLength(1);
  });

  it('409s when an edit lands between the load and the transition', async () => {
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin(PUSH_ONLY),
    });
    // The load saw 00:00 (matching the pin); the writer's save then moved the
    // document to 00:05 before the transition ran.
    h.campaigns.claimForSend.mockImplementation(((
      _id: Types.ObjectId,
      _market: string,
      _statuses: readonly string[],
      version: Date | undefined,
    ) =>
      Promise.resolve(
        version instanceof Date &&
          version.getTime() === LATER.updatedAt.getTime()
          ? { ...LATER, _id: CAMPAIGN_ID, status: 'sending' }
          : null,
      )) as never);

    await expectCode(send(h, SHOWN), 409, 'CAMPAIGN_CHANGED');
    const [, , , version] = h.campaigns.claimForSend.mock
      .calls[0] as unknown as [unknown, unknown, unknown, Date];
    expect(version.toISOString()).toBe(SHOWN);
    expect(h.enqueued).toHaveLength(0);
  });

  it('fails closed when a pin is sent for a row that records no version', async () => {
    const { updatedAt: _updatedAt, ...legacy } = PUSH_ONLY;
    void _updatedAt;
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin(legacy),
    });

    await expectCode(send(h, SHOWN), 409, 'CAMPAIGN_CHANGED');
    expectNothingStarted(h);
  });

  it('400s a pin that is not a timestamp, before any read', async () => {
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin(PUSH_ONLY),
    });

    await expect(send(h, 'not-a-date')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.campaigns.findInMarket).not.toHaveBeenCalled();
    expectNothingStarted(h);
  });

  // Round 2 (the fresh review's L1): the compare is to the millisecond, by
  // instant, and sits after the status check and before the payload check.
  it('refuses a pin 1 ms older than the stored version', async () => {
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin({
        ...PUSH_ONLY,
        updatedAt: new Date('2026-10-30T00:00:00.001Z'),
      }),
    });

    await expectCode(send(h, SHOWN), 409, 'CAMPAIGN_CHANGED');
    expectNothingStarted(h);
  });

  it('takes the same instant written with a +07:00 offset or without milliseconds as the same version', async () => {
    for (const pin of ['2026-10-30T07:00:00+07:00', '2026-10-30T00:00:00Z']) {
      const h = harness({
        userCount: 3,
        campaign: approvedBySecondAdmin(PUSH_ONLY),
      });
      await expect(send(h, pin)).resolves.toMatchObject({ status: 'sending' });
    }
  });

  it('answers a stale pin on a campaign already sending with "already sending": the status check comes first', async () => {
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin({ ...LATER, status: 'sending' }),
    });

    await expect(send(h, SHOWN)).rejects.toMatchObject({
      status: 409,
      message: 'This campaign is already sending.',
    });
    expectNothingStarted(h);
  });

  it('answers a stale pin on a campaign with no usable English copy with CAMPAIGN_CHANGED, before the payload check', async () => {
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin({
        ...LATER,
        copy: { th: { title: 'TH', body: 'TH body' } },
      }),
    });

    await expectCode(send(h, SHOWN), 409, 'CAMPAIGN_CHANGED');
    expectNothingStarted(h);
  });
});

describe('approve', () => {
  it('refuses self-approval by the author or the last editor', async () => {
    for (const actor of ['author-1', 'editor-2']) {
      const h = harness({
        campaign: { ...SERVICE_UPDATE, updated_by: 'editor-2' },
      });
      await expectCode(
        h.service.approve(String(CAMPAIGN_ID), actor, undefined, 'TH'),
        403,
        'SELF_APPROVAL_FORBIDDEN',
      );
      expect(h.campaigns.approve).not.toHaveBeenCalled();
    }
  });

  /**
   * Review round 1, L4: authorship is stored only since 18 Oct 2026. A
   * campaign saved before then names no writer, so its writer could approve
   * it unseen. It must be saved once (recording the saver) first.
   */
  it('409s APPROVAL_NOT_ALLOWED for a campaign that records no writer or editor, before any write', async () => {
    const {
      created_by: _created,
      updated_by: _updated,
      ...legacy
    } = SERVICE_UPDATE;
    void _created;
    void _updated;
    const h = harness({ campaign: legacy });

    await expect(
      h.service.approve(String(CAMPAIGN_ID), 'approver-1', undefined, 'TH'),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({
        code: 'APPROVAL_NOT_ALLOWED',
        message:
          'This campaign was saved before its writer was recorded. Save it once, then ask another admin to approve it.',
      }),
    });
    expect(h.campaigns.approve).not.toHaveBeenCalled();
  });

  it.each([
    ['only a writer', { created_by: 'author-1', updated_by: undefined }],
    ['only a last editor', { created_by: undefined, updated_by: 'editor-2' }],
  ])('approves a campaign that records %s', async (_name, authorship) => {
    const h = harness({ campaign: { ...SERVICE_UPDATE, ...authorship } });
    await expect(
      h.service.approve(String(CAMPAIGN_ID), 'approver-1', undefined, 'TH'),
    ).resolves.toMatchObject({ changed: true });
  });

  it('records a second admin as the approver of the copy they saw', async () => {
    const h = harness({ campaign: SERVICE_UPDATE });

    const result = await h.service.approve(
      String(CAMPAIGN_ID),
      'approver-1',
      undefined,
      'TH',
    );

    expect(result.changed).toBe(true);
    expect(result.campaign.approved_by).toBe('approver-1');
    expect(h.campaigns.approve).toHaveBeenCalledTimes(1);
    expect(h.campaigns.approve).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      'TH',
      ['draft', 'scheduled', 'review_required'],
      SERVICE_UPDATE.updatedAt,
      {
        by: 'approver-1',
        at: expect.any(Date),
        // The approval covers exactly the content the approver loaded (the
        // harness stores market TH and a TH audience alongside it).
        contentHash: campaignApprovalHash({
          market: 'TH',
          audience: { markets: ['TH'] },
          ...SERVICE_UPDATE,
        }),
      },
    );
  });

  it('409s when the campaign changed under the approver', async () => {
    const h = harness({ campaign: SERVICE_UPDATE, claimWins: false });
    await expectCode(
      h.service.approve(String(CAMPAIGN_ID), 'approver-1', undefined, 'TH'),
      409,
      'CAMPAIGN_CHANGED',
    );
  });

  it('409s for a campaign that already sent', async () => {
    const h = harness({ campaign: { ...SERVICE_UPDATE, status: 'sent' } });
    await expectCode(
      h.service.approve(String(CAMPAIGN_ID), 'approver-1', undefined, 'TH'),
      409,
      'APPROVAL_NOT_ALLOWED',
    );
  });
});

/**
 * The approver pins the version on their screen (`expected_updated_at`). The
 * approve request reads the campaign itself, so without the pin a stale screen
 * would approve copy the author saved after the approver loaded it.
 */
describe('approve — pinned to the version the approver saw', () => {
  const SHOWN = SERVICE_UPDATE.updatedAt.toISOString();

  it('approves when the pinned version is the stored one, and writes against it', async () => {
    const h = harness({ campaign: SERVICE_UPDATE });

    const result = await h.service.approve(
      String(CAMPAIGN_ID),
      'approver-1',
      undefined,
      'TH',
      SHOWN,
    );

    expect(result.changed).toBe(true);
    expect(result.campaign.approved_by).toBe('approver-1');
    const [, , , version] = h.campaigns.approve.mock.calls[0];
    expect((version as Date).toISOString()).toBe(SHOWN);
  });

  it('409s CAMPAIGN_CHANGED for a stale pin and changes nothing', async () => {
    // The author saved new copy at 00:05; the approver's screen shows 00:00.
    const h = harness({
      campaign: {
        ...SERVICE_UPDATE,
        copy: { en: { title: 'Earn 50% back', body: 'This week' } },
        updatedAt: new Date('2026-09-26T00:05:00.000Z'),
      },
    });

    await expectCode(
      h.service.approve(
        String(CAMPAIGN_ID),
        'approver-1',
        undefined,
        'TH',
        SHOWN,
      ),
      409,
      'CAMPAIGN_CHANGED',
    );
    expect(h.campaigns.approve).not.toHaveBeenCalled();
    expect(h.campaigns.markScheduleNeedsReview).not.toHaveBeenCalled();
  });

  it('keeps today’s behaviour when no pin is sent', async () => {
    const h = harness({ campaign: SERVICE_UPDATE });

    const result = await h.service.approve(
      String(CAMPAIGN_ID),
      'approver-1',
      undefined,
      'TH',
      undefined,
    );

    expect(result.changed).toBe(true);
    const [, , , version] = h.campaigns.approve.mock.calls[0];
    // Still pinned to the version this request loaded.
    expect(version).toBe(SERVICE_UPDATE.updatedAt);
  });

  it('409s when an edit lands between the load and the approval write', async () => {
    const h = harness({ campaign: SERVICE_UPDATE });
    // The load saw 00:00 (matching the pin); the author's save then moved the
    // document to 00:05 before the conditional write ran.
    const live = {
      ...SERVICE_UPDATE,
      updatedAt: new Date('2026-09-26T00:05:00.000Z'),
    };
    h.campaigns.approve.mockImplementation(((
      _id: Types.ObjectId,
      _market: string,
      _statuses: readonly string[],
      version: Date | undefined,
    ) =>
      Promise.resolve(
        version instanceof Date &&
          version.getTime() === live.updatedAt.getTime()
          ? live
          : null,
      )) as never);

    await expectCode(
      h.service.approve(
        String(CAMPAIGN_ID),
        'approver-1',
        undefined,
        'TH',
        SHOWN,
      ),
      409,
      'CAMPAIGN_CHANGED',
    );
    const [, , , version] = h.campaigns.approve.mock.calls[0];
    expect((version as Date).toISOString()).toBe(SHOWN);
  });

  it('fails closed when a pin is sent for a row that records no version', async () => {
    const { updatedAt: _updatedAt, ...legacy } = SERVICE_UPDATE;
    void _updatedAt;
    const h = harness({ campaign: legacy });

    await expectCode(
      h.service.approve(
        String(CAMPAIGN_ID),
        'approver-1',
        undefined,
        'TH',
        SHOWN,
      ),
      409,
      'CAMPAIGN_CHANGED',
    );
    expect(h.campaigns.approve).not.toHaveBeenCalled();
  });

  it('400s a pin that is not a timestamp', async () => {
    const h = harness({ campaign: SERVICE_UPDATE });

    await expect(
      h.service.approve(
        String(CAMPAIGN_ID),
        'approver-1',
        undefined,
        'TH',
        'not-a-date',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.campaigns.approve).not.toHaveBeenCalled();
  });
});

/**
 * #4232 BE-18: a second admin sends a waiting campaign back to its writer
 * with a note. Same access as Approve; the campaign returns to draft, any
 * approval clears, and the writer reads the note, who and when.
 */
describe('send back (#4232)', () => {
  const VERSION = new Date('2026-10-30T09:00:00.000Z');
  const WAITING = {
    channels: ['push'],
    created_by: 'author-1',
    updated_by: 'editor-2',
    updatedAt: VERSION,
  };
  const REVIEWER = { id: 'approver-1', by: 'reviewer@gogocash.co' };
  const NOTE = 'Say which shops the offer covers.';

  const sendBack = (
    h: ReturnType<typeof harness>,
    note: string = NOTE,
    expectedUpdatedAt?: string,
    actor = REVIEWER,
  ) =>
    h.service.sendBack(
      String(CAMPAIGN_ID),
      note,
      actor,
      undefined,
      'TH',
      expectedUpdatedAt,
    );

  /** The arguments of the first send-back write the service handed the port. */
  const writeOf = (h: ReturnType<typeof harness>) =>
    h.campaigns.sendBack.mock.calls[0];

  it.each(['draft', 'scheduled', 'review_required'])(
    'returns a %s campaign to draft with the note, who and when, and clears its approval and schedule',
    async (status) => {
      const h = harness({
        campaign: {
          ...approvedBySecondAdmin(WAITING),
          status,
          scheduled_at: new Date('2026-11-05T02:00:00.000Z'),
          scheduled_recipient_count: 3,
          schedule_review_reason: 'approval_required',
        },
      });

      const result = await sendBack(h, `  ${NOTE}  `);

      expect(result.changed).toBe(true);
      expect(result.campaign.status).toBe('draft');
      expect(result.campaign.send_back).toEqual({
        note: NOTE,
        by: 'reviewer@gogocash.co',
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      });
      // The draft state, the null schedule and the removed approval and
      // schedule marks are the port method's own: the adapter spec and the
      // contract pin them.
      expect(h.campaigns.sendBack).toHaveBeenCalledTimes(1);
      expect(writeOf(h)).toEqual([
        CAMPAIGN_ID,
        'TH',
        ['draft', 'scheduled', 'review_required'],
        VERSION,
        {
          note: NOTE,
          by: 'reviewer@gogocash.co',
          at: expect.any(Date),
        },
      ]);
      // Sending back is not an edit: the writer stays the writer. The note
      // carries no editor, and the contract pins that `updated_by` is untouched.
      expect(writeOf(h)[4]).not.toHaveProperty('updated_by');
    },
  );

  it.each(['sending', 'sent', 'cancelled'])(
    '409s for a %s campaign with the contract words, and writes nothing',
    async (status) => {
      const h = harness({ campaign: { ...WAITING, status } });
      await expect(sendBack(h)).rejects.toMatchObject({
        status: 409,
        message: 'Only a campaign waiting for approval can be sent back.',
      });
      expect(h.campaigns.sendBack).not.toHaveBeenCalled();
    },
  );

  it('404s a campaign that is not in the market, with the contract words', async () => {
    const h = harness({ campaign: null });
    await expect(sendBack(h)).rejects.toMatchObject({
      status: 404,
      message: 'Campaign not found',
    });
    expect(h.campaigns.sendBack).not.toHaveBeenCalled();
  });

  it('refuses the writer and the last editor, as Approve does', async () => {
    for (const id of ['author-1', 'editor-2']) {
      const h = harness({ campaign: WAITING });
      await expectCode(
        sendBack(h, NOTE, undefined, { id, by: `${id}@gogocash.co` }),
        403,
        'SELF_APPROVAL_FORBIDDEN',
      );
      expect(h.campaigns.sendBack).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
  ])('400s an %s note with the contract words', async (_name, note) => {
    const h = harness({ campaign: WAITING });
    await expect(sendBack(h, note)).rejects.toMatchObject({
      status: 400,
      message: 'Say why the campaign is sent back.',
    });
    expect(h.campaigns.sendBack).not.toHaveBeenCalled();
  });

  it('400s a note over 200 characters, counted after the trim', async () => {
    const h = harness({ campaign: WAITING });
    await expect(sendBack(h, `  ${'a'.repeat(200)}  `)).resolves.toMatchObject({
      changed: true,
    });
    const tooLong = harness({ campaign: WAITING });
    await expect(sendBack(tooLong, 'a'.repeat(201))).rejects.toMatchObject({
      status: 400,
      message: 'note must be shorter than or equal to 200 characters',
    });
    expect(tooLong.campaigns.sendBack).not.toHaveBeenCalled();
  });

  it('409s CAMPAIGN_CHANGED when the campaign changed since the reviewer loaded it', async () => {
    const h = harness({ campaign: WAITING });
    await expectCode(
      sendBack(h, NOTE, '2026-10-30T08:00:00.000Z'),
      409,
      'CAMPAIGN_CHANGED',
    );
    expect(h.campaigns.sendBack).not.toHaveBeenCalled();
  });

  it('writes against the version the reviewer saw', async () => {
    const h = harness({ campaign: WAITING });
    await sendBack(h, NOTE, VERSION.toISOString());
    expect(writeOf(h)[3]).toEqual(VERSION);
  });

  it('409s CAMPAIGN_CHANGED when an edit lands between the read and the write', async () => {
    const h = harness({ campaign: WAITING, claimWins: false });
    await expectCode(sendBack(h), 409, 'CAMPAIGN_CHANGED');
  });

  it('treats the same reviewer sending the same note again as done, not a second send back', async () => {
    const h = harness({
      campaign: {
        ...WAITING,
        status: 'draft',
        send_back: {
          note: NOTE,
          by: 'reviewer@gogocash.co',
          at: new Date('2026-10-30T09:05:00.000Z'),
        },
      },
    });

    const result = await sendBack(h, NOTE, VERSION.toISOString());

    expect(result).toMatchObject({
      changed: false,
      campaign: {
        status: 'draft',
        send_back: {
          note: NOTE,
          by: 'reviewer@gogocash.co',
          at: '2026-10-30T09:05:00.000Z',
        },
      },
    });
    expect(h.campaigns.sendBack).not.toHaveBeenCalled();
  });

  /**
   * Review round 1, L1: a real retry carries the version the reviewer saw
   * BEFORE the first send-back, and that write moved `updatedAt` on. The
   * repeat must still read as done, not as a campaign changed underneath.
   */
  it('treats a retry that carries the version from before the first send-back as done', async () => {
    const h = harness({
      campaign: {
        ...WAITING,
        status: 'draft',
        // The first send-back's write, one second after the version shown.
        updatedAt: new Date(VERSION.getTime() + 1000),
        send_back: {
          note: NOTE,
          by: 'reviewer@gogocash.co',
          at: new Date(VERSION.getTime() + 1000),
        },
      },
    });

    await expect(
      sendBack(h, NOTE, VERSION.toISOString()),
    ).resolves.toMatchObject({ changed: false, campaign: { status: 'draft' } });
    expect(h.campaigns.sendBack).not.toHaveBeenCalled();
  });

  it('writes again, with the new reviewer, when another admin sends back the same note', async () => {
    const h = harness({
      campaign: {
        ...WAITING,
        status: 'draft',
        send_back: {
          note: NOTE,
          by: 'reviewer@gogocash.co',
          at: new Date('2026-10-30T09:05:00.000Z'),
        },
      },
    });

    const result = await sendBack(h, NOTE, VERSION.toISOString(), {
      id: 'approver-2',
      by: 'second@gogocash.co',
    });

    expect(result.changed).toBe(true);
    expect(result.campaign.send_back?.by).toBe('second@gogocash.co');
    expect(writeOf(h)[4]).toMatchObject({
      note: NOTE,
      by: 'second@gogocash.co',
      at: expect.any(Date),
    });
  });

  it('refuses a country team before any campaign is read', async () => {
    const h = harness({ campaign: WAITING });
    await expect(
      h.service.sendBack(
        String(CAMPAIGN_ID),
        NOTE,
        REVIEWER,
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        },
        'TH',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.campaigns.findInMarket).not.toHaveBeenCalled();
    expect(h.campaigns.sendBack).not.toHaveBeenCalled();
  });

  it('shows the writer the note on the campaign read', async () => {
    const h = harness({
      campaign: {
        ...WAITING,
        send_back: {
          note: NOTE,
          by: 'reviewer@gogocash.co',
          at: new Date('2026-10-30T09:05:00.000Z'),
        },
      },
    });
    await expect(
      h.service.get(String(CAMPAIGN_ID), 'TH'),
    ).resolves.toMatchObject({
      send_back: {
        note: NOTE,
        by: 'reviewer@gogocash.co',
        at: '2026-10-30T09:05:00.000Z',
      },
    });
  });

  it('clears the note when the writer edits the campaign', async () => {
    const h = harness({ campaign: WAITING });
    await h.service.update(
      String(CAMPAIGN_ID),
      {
        name: 'Edited',
        copy: { en: { title: 'News', body: 'Body' } },
        audience: {},
      } as never,
      undefined,
      'TH',
      'author-1',
    );
    // The edit goes through `saveEdits`, which removes `send_back` (pinned in
    // the adapter spec's `$unset` and in the contract).
    expect(h.campaigns.saveEdits).toHaveBeenCalledTimes(1);
  });

  it('clears the note when a second admin approves the campaign', async () => {
    const h = harness({ campaign: WAITING });
    await h.service.approve(String(CAMPAIGN_ID), 'approver-1', undefined, 'TH');
    // The approval goes through `approve`, which removes `send_back` (pinned in
    // the adapter spec's `$unset` and in the contract).
    expect(h.campaigns.approve).toHaveBeenCalledTimes(1);
  });
});

describe('retract', () => {
  it('hides a sent update and records who and why', async () => {
    const h = harness({ campaign: { ...SERVICE_UPDATE, status: 'sent' } });

    const result = await h.service.retract(
      String(CAMPAIGN_ID),
      ' Wrong shop list ',
      'admin-9',
      undefined,
      'TH',
    );

    expect(result.changed).toBe(true);
    // The filter (sent, not yet retracted) is the port method's own: the
    // adapter spec and the contract pin it.
    expect(h.campaigns.retract).toHaveBeenCalledTimes(1);
    expect(h.campaigns.retract).toHaveBeenCalledWith(CAMPAIGN_ID, 'TH', {
      at: expect.any(Date),
      by: 'admin-9',
      reason: 'Wrong shop list',
    });
  });

  it('is idempotent for an already retracted update', async () => {
    const h = harness({
      campaign: {
        ...SERVICE_UPDATE,
        status: 'sent',
        retracted_at: new Date(),
        retracted_by: 'admin-9',
      },
    });

    const result = await h.service.retract(
      String(CAMPAIGN_ID),
      'again',
      'admin-3',
      undefined,
      'TH',
    );

    expect(result.changed).toBe(false);
    expect(result.campaign.retracted_by).toBe('admin-9');
    expect(h.campaigns.retract).not.toHaveBeenCalled();
  });

  it('409s for a campaign still sending (cancel hides it) or never sent', async () => {
    for (const status of ['sending', 'draft']) {
      const h = harness({ campaign: { ...SERVICE_UPDATE, status } });
      await expectCode(
        h.service.retract(String(CAMPAIGN_ID), 'x', 'admin-9', undefined, 'TH'),
        409,
        'RETRACT_NOT_ALLOWED',
      );
    }
  });

  it('400s a blank reason', async () => {
    const h = harness({ campaign: { ...SERVICE_UPDATE, status: 'sent' } });
    await expectCode(
      h.service.retract(String(CAMPAIGN_ID), '   ', 'admin-9', undefined, 'TH'),
      400,
      'RETRACT_REASON_REQUIRED',
    );
  });
});

describe('scheduled send — inbox gates', () => {
  const now = new Date();

  beforeEach(() => {
    process.env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] = '1';
    process.env.CRON_ENABLED = 'true';
  });

  afterEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.CAMPAIGN_INBOX_ENABLED;
  });

  const scheduled = {
    ...SERVICE_UPDATE,
    status: 'scheduled',
    scheduled_at: now,
    scheduled_recipient_count: 3,
  };

  const reviewReason = (h: ReturnType<typeof harness>) => {
    const calls = h.campaigns.markScheduleNeedsReview.mock
      .calls as unknown as unknown[][];
    return calls[calls.length - 1]?.[2];
  };

  it('parks a due inbox schedule for review while the inbox flag is off', async () => {
    const h = harness({ userCount: 3, campaign: scheduled });
    await h.service.processDueSchedules(now);
    expect(h.enqueued).toHaveLength(0);
    expect(reviewReason(h)).toBe('inbox_disabled');
  });

  it('parks a due claim schedule with no second-admin approval', async () => {
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
    const h = harness({
      userCount: 3,
      campaign: {
        ...scheduled,
        copy: { en: { title: 'Earn 5% back', body: 'Now' } },
      },
    });
    await h.service.processDueSchedules(now);
    expect(h.enqueued).toHaveLength(0);
    expect(reviewReason(h)).toBe('approval_required');
  });

  it('starts a valid due inbox schedule', async () => {
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin(scheduled),
    });
    await h.service.processDueSchedules(now);
    expect(h.enqueued).toHaveLength(1);
  });

  it('marks a started send for review under its own send token when the first batch cannot be queued', async () => {
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
    const h = harness({
      userCount: 3,
      campaign: approvedBySecondAdmin(scheduled),
    });
    h.outbox.enqueueBatch.mockRejectedValueOnce(new Error('queue down'));
    await expect(h.service.processDueSchedules(now)).resolves.toBe(1);
    const [claimId, , , start] = h.campaigns.claimScheduledSend.mock
      .calls[0] as unknown as [
      Types.ObjectId,
      unknown,
      unknown,
      { sendToken: string },
    ];
    expect(h.campaigns.markSendNeedsReview).toHaveBeenCalledTimes(1);
    expect(h.campaigns.markSendNeedsReview).toHaveBeenCalledWith(
      claimId,
      start.sendToken,
      'scheduler_error',
      3,
    );
    expect(h.campaigns.markScheduleNeedsReview).not.toHaveBeenCalled();
  });
});

describe('preview — inbox reach', () => {
  afterEach(() => {
    delete process.env.PROMO_UPDATES_CONSENT_MODE;
  });

  it('counts promotional reach through the opt-in consent lookup', async () => {
    const h = harness({ userCount: 10, reachableCount: 2 });
    h.userModel.aggregate.mockResolvedValue([
      { push: [{ count: 2 }], email: [], inbox_promo: [{ count: 4 }] },
    ]);

    const preview = await h.service.previewAudience({}, 'TH', {
      category: 'promotional',
    });

    expect(preview.inbox_reachable_count).toBe(4);
    const pipeline = JSON.stringify(h.userModel.aggregate.mock.calls[0][0]);
    expect(pipeline).toContain('marketing_in_app_enabled');
  });
});
