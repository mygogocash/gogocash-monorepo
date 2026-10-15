import { Logger, type INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection } from 'mongoose';

import {
  FENCEABLE_COLLECTIONS,
  uninstallLegacyWriteFences,
} from '../src/common/migration-write-fence';
import { AppChromeService } from '../src/app-chrome/app-chrome.service';
import { CountriesService } from '../src/countries/countries.service';
import { LandingRailMarketIndexReporter } from '../src/offer/landing-rail-market-index.reporter';
import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * Nest boots on a fenced clone (design test 42). Every W1 app_config collection
 * is set to enforce, then AppModule boots against a per-run e2e_* database. The
 * four gated boot writers must skip their seeds, and no write may be refused.
 * Skipped unless MONGO_URI is a loopback mongodb:// URI (describeLocalMongo).
 */
const SUITE_TIMEOUT_MS = 180_000;
const BOOT_WRITER_KEYS = [
  'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit',
  'app-chrome/app-chrome.service.ts#AppChromeService.onApplicationBootstrap',
  'countries/countries.service.ts#CountriesService.onApplicationBootstrap',
  'offer/landing-rail-market-index.reporter.ts#LandingRailMarketIndexReporter.onApplicationBootstrap',
];
const BOOT_COLLECTIONS = [
  'admin_regions',
  'countries',
  'landingrailconfigs',
  'market_app_chrome',
];

/** Nest Logger output as plain strings; the spies are restored in afterAll. */
function captureNestLines(): string[] {
  const messages: string[] = [];
  const record = (message: unknown): void => {
    messages.push(String(message));
  };
  jest.spyOn(Logger.prototype, 'log').mockImplementation(record);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(record);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(record);
  return messages;
}

describeLocalMongo(
  'write fence boot drill (AppModule on a fenced clone)',
  () => {
    const saved = {
      MONGO_URI: process.env.MONGO_URI,
      LEGACY_WRITE_FENCE: process.env.LEGACY_WRITE_FENCE,
      LEGACY_WRITE_FENCE_MODE: process.env.LEGACY_WRITE_FENCE_MODE,
    };
    const spies: Array<jest.SpyInstance> = [];
    let app: INestApplication;
    let lines: string[] = [];

    beforeAll(async () => {
      process.env.LEGACY_WRITE_FENCE = [...FENCEABLE_COLLECTIONS]
        .sort()
        .join(',');
      process.env.LEGACY_WRITE_FENCE_MODE = 'enforce';
      process.env.MONGO_URI = perRunDatabaseUri('write_fence_boot');
      lines = captureNestLines();
      // Spies call through; the seeds start with void, so the test awaits them.
      spies.push(
        jest.spyOn(AppChromeService.prototype, 'seedLaunchFavorites'),
        jest.spyOn(CountriesService.prototype, 'seedCompiledCountries'),
        jest.spyOn(
          LandingRailMarketIndexReporter.prototype,
          'ensureMarketUniqueIndex',
        ),
      );
      // Loaded only now: MongooseModule.forRoot reads MONGO_URI when AppModule loads.
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- AppModule must load after MONGO_URI is set; a static import would run first
      const { AppModule } =
        require('../src/app.module') as typeof import('../src/app.module');
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = moduleRef.createNestApplication();
    }, SUITE_TIMEOUT_MS);

    afterAll(async () => {
      uninstallLegacyWriteFences();
      jest.restoreAllMocks();
      if (app) {
        await dropPerRunDatabase(app.get<Connection>(getConnectionToken()));
        await app.close();
      }
      for (const key of Object.keys(saved) as Array<keyof typeof saved>) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }, SUITE_TIMEOUT_MS);

    it(
      'given enforce on all fenceable collections > then init resolves, nothing is refused, and exactly the four gated writers skip',
      async () => {
        await app.init();
        await Promise.allSettled(
          spies.flatMap((spy) =>
            spy.mock.results.map((result) => result.value),
          ),
        );
        const fenceLines = lines.filter((line) =>
          line.startsWith('write-fence '),
        );

        expect(
          fenceLines.filter((line) => line.startsWith('write-fence refused ')),
        ).toEqual([]);
        const skipped = fenceLines.filter((line) =>
          line.startsWith('write-fence boot-writer skipped '),
        );
        expect(skipped).toHaveLength(BOOT_WRITER_KEYS.length);
        for (const key of BOOT_WRITER_KEYS) {
          expect(skipped.some((line) => line.includes(`writer=${key} `))).toBe(
            true,
          );
        }
        expect(
          fenceLines.some((line) =>
            line.startsWith(
              `write-fence installed mode=enforce collections=${[...FENCEABLE_COLLECTIONS].sort().join(',')}`,
            ),
          ),
        ).toBe(true);

        const connection = app.get<Connection>(getConnectionToken());
        await connection.asPromise();
        for (const name of BOOT_COLLECTIONS) {
          await expect(
            connection.db.collection(name).countDocuments({}),
          ).resolves.toBe(0);
        }
      },
      SUITE_TIMEOUT_MS,
    );
  },
);
