import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, createHash } from 'node:crypto';
import { Types } from 'mongoose';

import {
  SPONSOR_MVP_S_ENABLED_ENV,
  SPONSOR_PARTNER_BEARER_TOKEN_ENV,
  SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV,
  SPONSOR_PARTNER_EVENTS_API_ENV,
  SPONSOR_PARTNER_HMAC_SECRET_ENV,
  SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV,
} from './sponsor-flags';
import { SponsorPartnerEventsService } from './sponsor-partner-events.service';
import { MongoSponsorPartnerEventsAdapter } from './sponsor-partner-events.mongo.adapter';

const LIVE_TOKEN = 'pk_live_test_token_2467';
const LIVE_SECRET = 'live_hmac_secret_2467';
const SANDBOX_TOKEN = 'pk_test_sandbox_token_2467';
const SANDBOX_SECRET = 'sandbox_hmac_secret_2467';

const missionId = new Types.ObjectId();
const campaignId = new Types.ObjectId();
const questId = 'quest-openquok-1';
const clickId = 'clk_openquok_1';

function enableFlags() {
  process.env[SPONSOR_MVP_S_ENABLED_ENV] = '1';
  process.env[SPONSOR_PARTNER_EVENTS_API_ENV] = '1';
  process.env[SPONSOR_PARTNER_BEARER_TOKEN_ENV] = LIVE_TOKEN;
  process.env[SPONSOR_PARTNER_HMAC_SECRET_ENV] = LIVE_SECRET;
  process.env[SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV] = SANDBOX_TOKEN;
  process.env[SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV] = SANDBOX_SECRET;
}

function clearFlags() {
  delete process.env[SPONSOR_MVP_S_ENABLED_ENV];
  delete process.env[SPONSOR_PARTNER_EVENTS_API_ENV];
  delete process.env[SPONSOR_PARTNER_BEARER_TOKEN_ENV];
  delete process.env[SPONSOR_PARTNER_HMAC_SECRET_ENV];
  delete process.env[SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV];
  delete process.env[SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV];
}

function sign(body: Buffer, secret = LIVE_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    event: 'activated',
    occurred_at: '2026-09-11T12:00:00.000Z',
    idempotency_key: 'idem-key-2467-aaaa',
    quest_id: questId,
    mission_id: String(missionId),
    sponsor_campaign_id: String(campaignId),
    click_id: clickId,
    ...overrides,
  };
}

describe('SponsorPartnerEventsService (#2467)', () => {
  const createdDocs: Array<Record<string, unknown>> = [];
  const eventFindOne = jest.fn();
  const eventCreate = jest.fn(async (doc: Record<string, unknown>) => {
    const row = { _id: new Types.ObjectId(), ...doc };
    createdDocs.push(row);
    return row;
  });
  const campaignFindById = jest.fn();

  const eventModel = {
    findOne: (...args: unknown[]) => {
      const result = eventFindOne(...args);
      if (result && typeof result.sort === 'function') return result;
      return {
        exec: async () => result,
      };
    },
    create: eventCreate,
  };

  const campaignModel = {
    findById: (...args: unknown[]) => ({
      select: () => ({
        lean: () => ({
          exec: async () => campaignFindById(...args),
        }),
      }),
    }),
  };

  const service = new SponsorPartnerEventsService(
    new MongoSponsorPartnerEventsAdapter(
      eventModel as never,
      campaignModel as never,
    ),
  );

  beforeEach(() => {
    clearFlags();
    enableFlags();
    createdDocs.length = 0;
    eventFindOne.mockReset();
    eventCreate.mockClear();
    campaignFindById.mockReset();
    campaignFindById.mockResolvedValue({ attr_window_days: 7 });
  });

  afterEach(() => {
    clearFlags();
  });

  function mockNoExistingIdempotency() {
    // First findOne (idempotency) returns null via .exec(); click find uses sort chain.
    eventFindOne.mockImplementation((query: Record<string, unknown>) => {
      const typeFilter = query?.type as { $in?: unknown } | string | undefined;
      if (
        query?.idempotency_key ||
        (typeof typeFilter === 'object' && typeFilter?.$in)
      ) {
        return null;
      }
      if (query?.type === 'click') {
        return {
          sort: () => ({
            lean: () => ({
              exec: async () => ({
                type: 'click',
                click_id: clickId,
                quest_id: questId,
                mission_id: missionId,
                sponsor_campaign_id: campaignId,
                occurred_at: new Date('2026-09-10T12:00:00.000Z'),
                link_id: new Types.ObjectId(),
                user_id_internal: 'user-1',
              }),
            }),
          }),
        };
      }
      return null;
    });
  }

  function mockClickless() {
    eventFindOne.mockImplementation((query: Record<string, unknown>) => {
      const typeFilter = query?.type as { $in?: unknown } | string | undefined;
      if (
        query?.idempotency_key ||
        (typeof typeFilter === 'object' && typeFilter?.$in)
      ) {
        return null;
      }
      return {
        sort: () => ({
          lean: () => ({
            exec: async () => null,
          }),
        }),
      };
    });
  }

  it('returns 503 when either MVP-S flag is off', async () => {
    delete process.env[SPONSOR_MVP_S_ENABLED_ENV];
    const body = Buffer.from(JSON.stringify(payload()));
    await expect(
      service.handle({
        authorization: `Bearer ${LIVE_TOKEN}`,
        signature: sign(body),
        payload: payload(),
        rawBody: body,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    enableFlags();
    delete process.env[SPONSOR_PARTNER_EVENTS_API_ENV];
    await expect(
      service.handle({
        authorization: `Bearer ${LIVE_TOKEN}`,
        signature: sign(body),
        payload: payload(),
        rawBody: body,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('returns 401 on bad signature', async () => {
    const body = Buffer.from(JSON.stringify(payload()));
    await expect(
      service.handle({
        authorization: `Bearer ${LIVE_TOKEN}`,
        signature: 'sha256=' + '0'.repeat(64),
        payload: payload(),
        rawBody: body,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('returns 401 on bad bearer', async () => {
    const body = Buffer.from(JSON.stringify(payload()));
    await expect(
      service.handle({
        authorization: 'Bearer wrong',
        signature: sign(body),
        payload: payload(),
        rawBody: body,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts clickless trial_started as funnel-only billable=false', async () => {
    mockClickless();
    const p = payload({
      event: 'trial_started',
      click_id: undefined,
      idempotency_key: 'idem-trial-started-1',
    });
    delete (p as { click_id?: string }).click_id;
    const body = Buffer.from(JSON.stringify(p));
    const result = await service.handle({
      authorization: `Bearer ${LIVE_TOKEN}`,
      signature: sign(body),
      payload: p,
      rawBody: body,
    });
    expect(result.billable).toBe(false);
    expect(result.reason).toBe('funnel_trial');
    expect(result.sandbox).toBe(false);
    expect(eventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'trial_started',
        billable: false,
        signature_valid: true,
        sandbox: false,
      }),
    );
    const created = createdDocs[0];
    expect(created).not.toHaveProperty('gmv_satang');
  });

  it('rejects clickless activated with 400 (SY-7)', async () => {
    mockClickless();
    const p = payload({
      event: 'activated',
      click_id: undefined,
      idempotency_key: 'idem-activated-clickless',
    });
    delete (p as { click_id?: string }).click_id;
    const body = Buffer.from(JSON.stringify(p));
    await expect(
      service.handle({
        authorization: `Bearer ${LIVE_TOKEN}`,
        signature: sign(body),
        payload: p,
        rawBody: body,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(eventCreate).not.toHaveBeenCalled();
  });

  it('accepts activated with matching click as billable=true', async () => {
    mockNoExistingIdempotency();
    const p = payload({ idempotency_key: 'idem-activated-ok-1' });
    const body = Buffer.from(JSON.stringify(p));
    const result = await service.handle({
      authorization: `Bearer ${LIVE_TOKEN}`,
      signature: sign(body),
      payload: p,
      rawBody: body,
    });
    expect(result.billable).toBe(true);
    expect(result.reason).toBe('activated');
    expect(eventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'activated',
        billable: true,
        click_id: clickId,
        signature_valid: true,
      }),
    );
  });

  it('replays same idempotency_key + same body as 200 duplicate', async () => {
    const p = payload({ idempotency_key: 'idem-replay-1' });
    const body = Buffer.from(JSON.stringify(p));
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const existingId = new Types.ObjectId();
    eventFindOne.mockImplementation(() => ({
      _id: existingId,
      billable: true,
      billable_reason: 'activated',
      sandbox: false,
      meta_json: { body_sha256: bodyHash },
    }));
    const result = await service.handle({
      authorization: `Bearer ${LIVE_TOKEN}`,
      signature: sign(body),
      payload: p,
      rawBody: body,
    });
    expect(result).toEqual({
      event_id: String(existingId),
      billable: true,
      reason: 'activated',
      sandbox: false,
      duplicate: true,
    });
    expect(eventCreate).not.toHaveBeenCalled();
  });

  it('conflicts when same idempotency_key has a different body hash', async () => {
    const p = payload({ idempotency_key: 'idem-conflict-1' });
    const body = Buffer.from(JSON.stringify(p));
    eventFindOne.mockImplementation(() => ({
      _id: new Types.ObjectId(),
      billable: true,
      billable_reason: 'activated',
      sandbox: false,
      meta_json: { body_sha256: 'deadbeef'.repeat(8) },
    }));
    await expect(
      service.handle({
        authorization: `Bearer ${LIVE_TOKEN}`,
        signature: sign(body),
        payload: p,
        rawBody: body,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('marks sandbox=true when sandbox bearer + HMAC are used', async () => {
    mockNoExistingIdempotency();
    const p = payload({
      event: 'trial_started',
      click_id: undefined,
      idempotency_key: 'idem-sandbox-1',
    });
    delete (p as { click_id?: string }).click_id;
    const body = Buffer.from(JSON.stringify(p));
    const result = await service.handle({
      authorization: `Bearer ${SANDBOX_TOKEN}`,
      signature: sign(body, SANDBOX_SECRET),
      payload: p,
      rawBody: body,
    });
    expect(result.sandbox).toBe(true);
    expect(result.billable).toBe(false);
    expect(eventCreate).toHaveBeenCalledWith(
      expect.objectContaining({ sandbox: true, type: 'trial_started' }),
    );
  });
});
