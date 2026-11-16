import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import sharp from 'sharp';
import request from 'supertest';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { OfferService } from 'src/offer/offer.service';
import { Quest } from 'src/point/schemas/quest.schema';

import { ShareController } from './share.controller';
import { MongoShareAdapter, SHARE_PORT_PROVIDER } from './share.mongo.adapter';
import { ShareService } from './share.service';

const QUEST_ID = '6716f0a1b2c3d4e5f6a7b8c9';
const OFFER_ID = '6716f0a1b2c3d4e5f6a7b8ca';
const UNKNOWN_ID = '6716f0a1b2c3d4e5f6a7b8cf';
const APP = 'https://app.example.test';

/** A stored quest row, including fields no share card may ever read. */
const QUEST_ROW = {
  _id: QUEST_ID,
  name: 'INTERNAL operator label',
  publication_status: 'published',
  end_date: new Date('2099-10-31T16:59:00.000Z'),
  rewards: [
    { rank: 1, reward: 1500, currency: 'THB', winner_user_id: 'u-1' },
    { rank: 2, reward: 1000, currency: 'THB' },
  ],
  participants: [{ email: 'member@example.test' }],
};

/** What GET /offer/:id would answer, plus a field it never should. */
const OFFER_ROW = {
  _id: OFFER_ID,
  offer_name: 'Shop <b>"One"</b>',
  commission_store: '6',
  logo_desktop: 'https://media.gogocash.co/brands/one.png',
  tracking_link: 'https://partner.example/track?aff=secret',
  created_by_email: 'ops@example.test',
};

function questModel(row: unknown) {
  const query = {
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(row),
  };
  return { findOne: jest.fn().mockReturnValue(query), query };
}

async function app(
  quest: ReturnType<typeof questModel>,
  findOne: jest.Mock,
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [ShareController],
    providers: [
      SHARE_PORT_PROVIDER,
      ShareService,
      RateLimitGuard,
      { provide: getModelToken(Quest.name), useValue: quest },
      { provide: OfferService, useValue: { findOne } },
    ],
  }).compile();
  const nest = moduleRef.createNestApplication();
  await nest.init();
  return nest;
}

describe('ShareController routes', () => {
  it('is public: every handler carries only the rate limiter, on a shared budget', () => {
    const handlers = Object.getOwnPropertyNames(ShareController.prototype)
      .filter((name) => name !== 'constructor' && !name.startsWith('send'))
      .map((name) => (ShareController.prototype as any)[name]);
    expect(handlers).toHaveLength(7);
    for (const handler of handlers) {
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        RateLimitGuard,
      ]);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toMatchObject({
        windowMs: 60_000,
        max: 300,
      });
    }
  });
});

describe('ShareController over HTTP', () => {
  const previous = process.env.CUSTOMER_FRONTEND_URL;
  let nest: INestApplication | undefined;
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env.CUSTOMER_FRONTEND_URL = `${APP}/`;
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('no network in tests'));
  });

  afterEach(async () => {
    fetchSpy.mockRestore();
    await nest?.close();
    nest = undefined;
    if (previous === undefined) delete process.env.CUSTOMER_FRONTEND_URL;
    else process.env.CUSTOMER_FRONTEND_URL = previous;
  });

  it('given a quest link > then the page carries its card, its CSP and the redirect with the ref', async () => {
    const quest = questModel(QUEST_ROW);
    nest = await app(quest, jest.fn());

    const res = await request(nest.getHttpServer())
      .get(`/share/q/${QUEST_ID}?ref=k7m2qx`)
      .set('Accept', 'text/html')
      .expect(200);

    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.headers['content-security-policy']).toMatch(
      /^default-src 'none'; script-src 'sha256-/,
    );
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.headers.vary).toMatch(/Accept/);
    expect(res.text).toContain(
      '<meta property="og:title" content="GoGoQuest · Shop &amp; Get Bonus">',
    );
    expect(res.text).toContain(
      `<meta http-equiv="refresh" content="0;url=${APP}/quest/${QUEST_ID}?ref=K7M2QX">`,
    );
    expect(res.text).not.toMatch(/INTERNAL|member@|u-1/);

    // Drafts are excluded and only named fields are selected.
    expect(quest.findOne).toHaveBeenCalledWith({
      _id: QUEST_ID,
      publication_status: { $ne: 'draft' },
    });
    const [select] = quest.query.select.mock.calls[0];
    expect(select.split(' ')).toEqual([
      '_id',
      'quest_type',
      'description_en',
      'description_th',
      'end_date',
      'rewards',
    ]);
  });

  it('given Accept: application/json > then the same card comes back as data, member fields absent', async () => {
    nest = await app(questModel(QUEST_ROW), jest.fn());

    const res = await request(nest.getHttpServer())
      .get(`/share/q/${QUEST_ID}`)
      .set('Accept', 'application/json')
      .expect(200);

    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body).toMatchObject({
      kind: 'quest',
      title: 'GoGoQuest · Shop & Get Bonus',
      redirect: `${APP}/quest/${QUEST_ID}`,
      quest: {
        id: QUEST_ID,
        prize_bands: [
          { from: 1, to: 1, amount: 1500, currency: 'THB' },
          { from: 2, to: 2, amount: 1000, currency: 'THB' },
        ],
      },
    });
    expect(JSON.stringify(res.body)).not.toMatch(
      /INTERNAL|member@|u-1|participants|publication_status/,
    );
  });

  it('given a shop link > then it reads GET /offer/:id and shows only card fields, escaped', async () => {
    const findOne = jest.fn().mockResolvedValue(OFFER_ROW);
    nest = await app(questModel(null), findOne);

    const html = await request(nest.getHttpServer())
      .get(`/share/s/${OFFER_ID}`)
      .expect(200);
    expect(findOne).toHaveBeenCalledWith(OFFER_ID);
    expect(html.text).toContain(
      'Shop &lt;b&gt;&quot;One&quot;&lt;/b&gt; · up to 6% cashback | GoGoCash',
    );
    expect(html.text).not.toContain('<b>');

    const json = await request(nest.getHttpServer())
      .get(`/share/s/${OFFER_ID}`)
      .set('Accept', 'application/json')
      .expect(200);
    expect(json.body.shop).toEqual({
      id: OFFER_ID,
      name: 'Shop <b>"One"</b>',
      cashback: '6%',
      logo: 'https://media.gogocash.co/brands/one.png',
    });
    expect(JSON.stringify(json.body)).not.toMatch(/tracking|aff=secret|ops@/);
  });

  it('given unknown, malformed or failing ids > then it is the generic card and the app home, never a 500', async () => {
    const quest = questModel(null);
    const findOne = jest.fn().mockRejectedValue(new Error('mongo down'));
    nest = await app(quest, findOne);
    const server = nest.getHttpServer();

    for (const path of [
      `/share/q/${UNKNOWN_ID}?ref=K7M2QX`,
      '/share/q/not-an-id?ref=K7M2QX',
      `/share/s/${UNKNOWN_ID}?ref=K7M2QX`,
    ]) {
      const res = await request(server)
        .get(path)
        .set('Accept', 'application/json')
        .expect(200);
      expect(res.body).toMatchObject({
        kind: 'generic',
        redirect: `${APP}/?ref=K7M2QX`,
      });
    }
    // The malformed id never reached the database.
    expect(quest.findOne).toHaveBeenCalledTimes(1);
  });

  it('given an invite code > then the card names nobody and the code is the ref', async () => {
    const quest = questModel(null);
    const findOne = jest.fn();
    nest = await app(quest, findOne);

    const ok = await request(nest.getHttpServer())
      .get('/share/i/k7m2qx')
      .set('Accept', 'application/json')
      .expect(200);
    expect(ok.body).toMatchObject({
      kind: 'invite',
      title: 'A friend invited you to GoGoCash',
      redirect: `${APP}/?ref=K7M2QX`,
      invite: { code: 'K7M2QX' },
    });

    const bad = await request(nest.getHttpServer())
      .get('/share/i/%3Cscript%3E')
      .set('Accept', 'application/json')
      .expect(200);
    expect(bad.body).toMatchObject({ kind: 'generic', redirect: `${APP}/` });
    expect(quest.findOne).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('given each image route > then a cacheable 1200×630 PNG', async () => {
    nest = await app(
      questModel(QUEST_ROW),
      jest.fn().mockResolvedValue(OFFER_ROW),
    );
    const server = nest.getHttpServer();

    for (const [path, cacheControl] of [
      [`/share/og/q/${QUEST_ID}.png`, /max-age=604800/],
      // The test network refuses the logo, so this render is degraded.
      [`/share/og/s/${OFFER_ID}.png`, /^public, max-age=300$/],
      ['/share/og/i.png', /max-age=604800/],
      ['/share/og/generic.png', /^public, max-age=300$/],
    ] as const) {
      const res = await request(server)
        .get(path)
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['cache-control']).toMatch(cacheControl);
      expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
      const meta = await sharp(res.body as Buffer).metadata();
      expect([meta.width, meta.height]).toEqual([1200, 630]);
    }
  });

  it('PIN: given the generic image itself fails to render > then a 500, not an image and not a hang', async () => {
    const render = jest
      .spyOn(ShareService.prototype, 'imagePng')
      .mockRejectedValue(new Error('renderer down'));
    try {
      nest = await app(questModel(null), jest.fn());
      const res = await request(nest.getHttpServer())
        .get('/share/og/generic.png')
        .expect(500);
      expect(res.headers['content-type']).not.toBe('image/png');
    } finally {
      render.mockRestore();
    }
  });

  it('given an unknown quest image or a name without .png > then the generic image with a short cache', async () => {
    const quest = questModel(null);
    nest = await app(quest, jest.fn());
    for (const path of [
      `/share/og/q/${UNKNOWN_ID}.png`,
      `/share/og/q/${QUEST_ID}`,
      `/share/og/s/${OFFER_ID}.jpg`,
    ]) {
      const res = await request(nest.getHttpServer()).get(path).expect(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['cache-control']).toBe('public, max-age=300');
    }
    expect(quest.findOne).toHaveBeenCalledTimes(1);
  });
});

describe('ShareService caching', () => {
  it('given a hot link > then the quest is read once a minute, and images are reused by content', async () => {
    const quest = questModel(QUEST_ROW);
    const service = new ShareService(new MongoShareAdapter(quest as any), {
      findOne: jest.fn(),
    } as any);

    const first = await service.questCard(QUEST_ID);
    const second = await service.questCard(QUEST_ID.toUpperCase());
    expect(second).toBe(first);
    expect(quest.findOne).toHaveBeenCalledTimes(1);

    const a = service.imagePng(first);
    const b = service.imagePng(first);
    expect(b).toBe(a);
    await expect(a).resolves.toMatchObject({ degraded: false });
  });

  it('given a shop whose allowlisted logo fails to load > then that render is served but not kept', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('cdn timeout'));
    try {
      const service = new ShareService(
        new MongoShareAdapter(questModel(null) as any),
        {
          findOne: jest.fn().mockResolvedValue(OFFER_ROW),
        } as any,
      );
      const card = await service.shopCard(OFFER_ID);

      const first = service.imagePng(card);
      await expect(first).resolves.toMatchObject({ degraded: true });
      const second = service.imagePng(card);
      expect(second).not.toBe(first);
      await second;
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const [url] = fetchSpy.mock.calls[0];
      expect(String(url)).toBe('https://media.gogocash.co/brands/one.png');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('given many unknown ids > then they share the one generic image entry', async () => {
    const service = new ShareService(
      new MongoShareAdapter(questModel(null) as any),
      {
        findOne: jest.fn().mockResolvedValue(null),
      } as any,
    );
    const one = service.imagePng(await service.shopCard(UNKNOWN_ID));
    const two = service.imagePng(
      await service.questCard('6716f0a1b2c3d4e5f6a7b8ce'),
    );
    expect(two).toBe(one);
    await one;
  });
});
