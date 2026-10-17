import 'reflect-metadata';

import { GUARDS_METADATA } from '@nestjs/common/constants';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TERMS_ACCESS_KEY } from 'src/legal-documents/terms-access.decorator';

import { CampaignUpdatesController } from './campaign-updates.controller';
import type { CampaignUpdatesService } from './campaign-updates.service';

const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';

const proto = CampaignUpdatesController.prototype as unknown as Record<
  string,
  unknown
>;

const HANDLERS = ['list', 'summary', 'getOne', 'markRead'];

function route(method: string) {
  const handler = proto[method] as object;
  return {
    path: Reflect.getMetadata(PATH_METADATA, handler) as string,
    // Nest's RequestMethod enum: 0 GET, 1 POST.
    method: Reflect.getMetadata(METHOD_METADATA, handler) as number,
  };
}

describe('CampaignUpdatesController wiring', () => {
  it('is mounted at notifications/updates with current Terms required', () => {
    expect(Reflect.getMetadata(PATH_METADATA, CampaignUpdatesController)).toBe(
      'notifications/updates',
    );
    expect(
      Reflect.getMetadata(TERMS_ACCESS_KEY, CampaignUpdatesController),
    ).toBe('current_required');
  });

  it('declares exactly the four member routes, summary before :campaignId', () => {
    const handlers = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== 'constructor' &&
        Reflect.getMetadata(PATH_METADATA, proto[name] as object) !== undefined,
    );
    expect(handlers).toEqual(HANDLERS);
    expect(route('list')).toEqual({ path: '/', method: 0 });
    expect(route('summary')).toEqual({ path: 'summary', method: 0 });
    expect(route('getOne')).toEqual({ path: ':campaignId', method: 0 });
    expect(route('markRead')).toEqual({ path: 'read', method: 1 });
  });

  it.each(HANDLERS)(
    '%s runs Firebase auth, then Terms, then the principal rate limit',
    (method) => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        proto[method] as object,
      ) as unknown[];
      expect(guards).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
      expect(
        Reflect.getMetadata(RATE_LIMIT_KEY, proto[method] as object),
      ).toMatchObject({
        windowMs: 60_000,
        max: 60,
        authenticatedPrincipal: expect.any(Object),
      });
    },
  );
});

describe('CampaignUpdatesController behaviour', () => {
  const service = {
    list: jest.fn().mockResolvedValue({ items: [], next_cursor: null }),
    summary: jest.fn().mockResolvedValue({
      unread_count: 2,
      has_more_unread: false,
      latest: null,
    }),
    getOne: jest.fn().mockResolvedValue({ id: 'c1' }),
    markRead: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new CampaignUpdatesController(
    service as unknown as CampaignUpdatesService,
  );
  const req = { user: { sub: 'member-1' } } as never;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.CAMPAIGN_INBOX_ENABLED;
  });

  it.each(['0', '', 'true', ' 1 ', undefined])(
    'answers 404 UPDATES_DISABLED on every route when the flag is %p',
    async (value) => {
      if (value === undefined) delete process.env.CAMPAIGN_INBOX_ENABLED;
      else process.env.CAMPAIGN_INBOX_ENABLED = value;
      const response = { setHeader: jest.fn() };

      const calls: Array<() => Promise<unknown>> = [
        () => controller.list(req, {}),
        () => controller.summary(req, {}, response as never),
        () => controller.getOne(req, 'c1', {}),
        () =>
          controller.markRead(req, {
            through_sent_at: '2026-09-27T00:00:00.000Z',
          }),
      ];
      for (const call of calls) {
        await expect(call()).rejects.toMatchObject({
          status: 404,
          response: expect.objectContaining({ code: 'UPDATES_DISABLED' }),
        });
      }
      expect(service.list).not.toHaveBeenCalled();
      expect(service.markRead).not.toHaveBeenCalled();
    },
  );

  it('takes identity only from the verified token', async () => {
    await controller.list(req, { limit: 5, locale: 'th', cursor: 'abc' });
    await controller.getOne(req, 'c1', { locale: 'vi' });
    await controller.markRead(req, {
      through_sent_at: '2026-09-27T00:00:00.000Z',
    });

    expect(service.list).toHaveBeenCalledWith('member-1', {
      limit: 5,
      locale: 'th',
      cursor: 'abc',
    });
    expect(service.getOne).toHaveBeenCalledWith('member-1', 'c1', {
      locale: 'vi',
    });
    expect(service.markRead).toHaveBeenCalledWith(
      'member-1',
      '2026-09-27T00:00:00.000Z',
    );
  });

  it('401s when the subject is missing', async () => {
    await expect(
      controller.list({ user: {} } as never, {}),
    ).rejects.toMatchObject({ status: 401 });
    expect(service.list).not.toHaveBeenCalled();
  });

  it('serves the summary privately with a content ETag', async () => {
    const response = { setHeader: jest.fn() };

    await expect(
      controller.summary(req, { locale: 'en' }, response as never),
    ).resolves.toEqual({
      unread_count: 2,
      has_more_unread: false,
      latest: null,
    });

    const headers = Object.fromEntries(
      response.setHeader.mock.calls.map(([name, value]) => [name, value]),
    );
    expect(headers['Cache-Control']).toBe('private, no-cache');
    expect(headers.ETag).toMatch(/^"[0-9a-f]{32}"$/);
  });
});
