import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { UserReadPort } from 'src/user/user-read.port';

import { AdminModule } from '../admin.module';
import {
  MongoTrackingLinksAdapter,
  TRACKING_LINKS_PORT_PROVIDER,
} from './tracking-links.mongo.adapter';
import { TrackingLinksPort } from './tracking-links.port';
import { PostgresTrackingLinksAdapter } from './tracking-links.postgres.adapter';
import { TrackingLinksService } from './tracking-links.service';

/**
 * #6402 Part 31: the tracking-links port is wired as production wires it.
 * `AdminModule` lists the service and the port's provider;
 * `TrackingLinksService` takes the port and the member read port, neither
 * optional, and injects no model; the adapter gets the Deeplink and Offer
 * models by their own tokens, in that order. The module here gives each
 * neighbouring model token a stand-in of its own that refuses every call, so
 * a crossed `@InjectModel` sends a call to another stand-in and fails here.
 */
const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

/** A model stand-in that refuses every call: the token was crossed. */
function crossed(model: string) {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        return () => {
          throw new Error(`the ${model} model was reached for ${key}`);
        };
      },
    },
  );
}

/** A model stand-in whose every query answers `answer` and logs its model. */
function answering(model: string, log: string[], answer: unknown) {
  const query: Record<string, unknown> = {};
  for (const step of ['populate', 'sort', 'skip', 'limit', 'select', 'lean']) {
    query[step] = () => query;
  }
  query.exec = async () => answer;
  return {
    find: () => {
      log.push(`${model}.find`);
      return query;
    },
    countDocuments: () => {
      log.push(`${model}.countDocuments`);
      return query;
    },
  };
}

describe("the tracking-links port's wiring (#6402 Part 31)", () => {
  it('lists the service and the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(TrackingLinksService);
    expect(providers).toContain(TRACKING_LINKS_PORT_PROVIDER);
  });

  it('gives TrackingLinksService the port and the member read port, neither optional, and no model', () => {
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, TrackingLinksService),
    ).toEqual([TrackingLinksPort, UserReadPort]);
    expect(declaredOf(TrackingLinksService)).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, TrackingLinksService),
    ).toBeUndefined();
  });

  it("injects the adapter's two models by their own tokens, Deeplink then Offer, not as optional", () => {
    expect(declaredOf(MongoTrackingLinksAdapter).map((d) => d.param)).toEqual([
      getModelToken(Deeplink.name),
      getModelToken(Offer.name),
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoTrackingLinksAdapter),
    ).toBeUndefined();
  });

  it('reaches the links through the Deeplink model and the names through the Offer model, never another', async () => {
    const log: string[] = [];
    const moduleRef = await Test.createTestingModule({
      providers: [
        TRACKING_LINKS_PORT_PROVIDER,
        {
          provide: getModelToken(Deeplink.name),
          useValue: answering('Deeplink', log, []),
        },
        {
          provide: getModelToken(Offer.name),
          useValue: answering('Offer', log, []),
        },
        { provide: getModelToken(User.name), useValue: crossed(User.name) },
      ],
    }).compile();
    const port = moduleRef.get(TrackingLinksPort);
    expect(port).toBeInstanceOf(MongoTrackingLinksAdapter);
    const all = { memberId: null, search: null, scopeMemberIds: null };
    await port.listLinks(all, 1, 20);
    await port.countLinks(all);
    await port.offerNames([5001]);
    expect(log).toEqual([
      'Deeplink.find',
      'Deeplink.countDocuments',
      'Offer.find',
    ]);
  });

  it('refuses to build TrackingLinksService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [TrackingLinksService] })
        .useMocker((token) => (token === TrackingLinksPort ? undefined : {}))
        .compile(),
    ).rejects.toThrow(/TrackingLinksPort/);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * outside the adapter again fails `lint:ci`; it has no named exception.
   * Read as the stage-1 audit reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists admin/tracking-links on the data-access layer's lint list, with no named exception", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/tracking-links');
    expect(lint).not.toMatch(/file: 'admin\/tracking-links\//);
  });

  describe('DATA_STORE=postgres switching', () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;

    afterEach(() => {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    });

    it('resolves PostgresTrackingLinksAdapter when DATA_STORE=postgres and pool is present', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      const moduleRef = await Test.createTestingModule({
        providers: [
          TRACKING_LINKS_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(moduleRef.get(TrackingLinksPort)).toBeInstanceOf(
        PostgresTrackingLinksAdapter,
      );
    });

    it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      await expect(
        Test.createTestingModule({
          providers: [TRACKING_LINKS_PORT_PROVIDER],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  });
});
