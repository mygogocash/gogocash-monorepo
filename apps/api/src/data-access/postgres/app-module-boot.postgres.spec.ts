import { readFileSync } from 'node:fs';
import tls from 'node:tls';

import { ModulesContainer } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { ClientSession, Connection } from 'mongoose';
import type { Pool } from 'pg';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import { PostgresAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.postgres.adapter';
import { PosthogPersonDeletionPort } from 'src/analytics/posthog-person-deletion.port';
import { PostgresPosthogPersonDeletionAdapter } from 'src/analytics/posthog-person-deletion.postgres.adapter';
import { AppController } from 'src/app.controller';
import { AppModule } from 'src/app.module';
import { PostgresRateLimitHitStore } from 'src/auth/postgres-rate-limit.store';
import { rateLimitStoreFor } from 'src/auth/rate-limit.store';
import { BrandWritePort } from 'src/brand/brand-write.port';
import { PostgresBrandWriteAdapter } from 'src/brand/brand-write.postgres.adapter';
import { DailyCheckinPort } from 'src/daily-checkin/daily-checkin.port';
import { DailyCheckinPostgresAdapter } from 'src/daily-checkin/daily-checkin.postgres.adapter';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { LeasePort } from 'src/data-access/lease.port';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { PostgresLeaseAdapter } from 'src/data-access/postgres/lease.postgres.adapter';
import { createPostgresPool } from 'src/data-access/postgres/postgres-pool';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { InvolveXtraPort } from 'src/involve-xtra/involve-xtra.port';
import { PostgresInvolveXtraAdapter } from 'src/involve-xtra/involve-xtra.postgres.adapter';
import { InvolveStorageIndexPort } from 'src/involve/involve-storage-index.port';
import { PostgresInvolveStorageIndexAdapter } from 'src/involve/involve-storage-index.postgres.adapter';
import { OfferStoragePort } from 'src/offer/offer-storage.port';
import { PostgresOfferStorageAdapter } from 'src/offer/offer-storage.postgres.adapter';
import { PolicyIntegrityFenceService } from 'src/policy/policy-integrity-fence.service';
import { QUEST_CONFIG_TRANSACTION_PORT } from 'src/quest-task-engine/quest-config-fence.port';
import { QUEST_OUTBOX_DRAIN_TRANSACTION_PORT } from 'src/quest-task-engine/quest-outbox-drain.port';
import {
  postgresTestBin,
  postgresTestSkipReason,
  startLocalServer,
  type LocalServer,
} from 'src/test-support/local-postgres';

const rawSkipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && rawSkipReason !== null) {
  throw new Error(rawSkipReason);
}
const hasBin =
  process.env.POSTGRES_TEST_BIN !== undefined &&
  process.env.POSTGRES_TEST_BIN !== '';
const skipReason =
  rawSkipReason ??
  (!hasBin
    ? 'AppModule boot spec requires POSTGRES_TEST_BIN (throwaway local PG19 server)'
    : null);
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[app-module-boot postgres spec] skipped: ${skipReason}`);
}

const TOUCHED_ENV = [
  'DATA_STORE',
  'POSTGRES_URL',
  'POSTGRES_PRODUCTION_ENABLED',
  'MONGO_URI',
  'NODE_ENV',
  'CRON_ENABLED',
  'TELEGRAM_POLLER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
] as const;

function trustCertificate(ca: Buffer): () => void {
  const tlsModule = tls as unknown as {
    connect: (...args: unknown[]) => unknown;
  };
  const original = tlsModule.connect;
  tlsModule.connect = (options: unknown, ...rest: unknown[]) => {
    if (
      typeof options === 'object' &&
      options !== null &&
      !Array.isArray(options)
    ) {
      (options as { ca?: Buffer }).ca = ca;
    }
    return original(options, ...rest);
  };
  return () => {
    tlsModule.connect = original;
  };
}

function buildStrictPgUrl(parsed: URL): string {
  const url = new URL('postgres://localhost/db');
  url.hostname = parsed.hostname;
  url.port = parsed.port;
  url.username = decodeURIComponent(parsed.username);
  url.password = decodeURIComponent(parsed.password);
  url.pathname = `/${decodeURIComponent(parsed.pathname.replace(/^\//, ''))}`;
  url.searchParams.set('sslmode', 'verify-full');
  url.searchParams.set('channel_binding', 'require');
  return url.href;
}

describePostgres(
  'AppModule boot & readiness in PostgreSQL mode (#6440)',
  () => {
    jest.setTimeout(120_000);
    let server: LocalServer | undefined;
    let restoreTrust: (() => void) | undefined;
    let adminPool: Pool | undefined;
    let pgUrl = '';
    const savedEnv = Object.fromEntries(
      TOUCHED_ENV.map((k) => [k, process.env[k]]),
    );

    beforeAll(async () => {
      server = await startLocalServer(postgresTestBin());
      const parsed = new URL(server.url);
      const certificatePath = parsed.searchParams.get('sslrootcert');
      if (certificatePath === null) {
        throw new Error('the throwaway PG19 server has no sslrootcert');
      }
      restoreTrust = trustCertificate(readFileSync(certificatePath));
      pgUrl = buildStrictPgUrl(parsed);
      const pool = createPostgresPool({
        DATA_STORE: 'postgres',
        POSTGRES_URL: pgUrl,
        NODE_ENV: 'test',
      });
      if (pool === null) {
        throw new Error('createPostgresPool returned null in test setup');
      }
      adminPool = pool;
      await applyAllMigrations(adminPool, 'public');
    });

    afterAll(async () => {
      for (const key of TOUCHED_ENV) {
        const value = savedEnv[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await adminPool?.end();
      restoreTrust?.();
      await server?.stop();
    });

    it('boots full AppModule without MONGO_URI, serves /health/ready from PG19, installs PostgresRateLimitHitStore, and runs bridged transactions on PG19', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = pgUrl;
      delete process.env.POSTGRES_PRODUCTION_ENABLED;
      delete process.env.MONGO_URI;
      // Non-'test' so RateLimitSharedModule.onModuleInit executes.
      process.env.NODE_ENV = 'development';
      process.env.CRON_ENABLED = 'false';
      process.env.TELEGRAM_POLLER_ENABLED = 'false';
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS =
        '65a000000000000000000001';
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'false';

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      const app = moduleRef.createNestApplication();
      try {
        await app.init();

        const mongooseConnection = app.get<Connection>(getConnectionToken());
        expect(mongooseConnection.readyState).toBe(0);

        const appController = app.get(AppController);
        expect(appController.getHealth()).toEqual({ status: 'ok' });
        await expect(appController.getReadiness()).resolves.toEqual({
          status: 'ok',
          postgres: 'up',
        });

        const store = rateLimitStoreFor({});
        expect(store).toBeInstanceOf(PostgresRateLimitHitStore);
        const hitResult = await store.tryConsume(
          'boot-smoke-rate-limit-key',
          Date.now(),
          60_000,
          5,
        );
        expect(hitResult.allowed).toBe(true);
        expect(hitResult.recent).toHaveLength(1);
        const rateLimitRows = await adminPool!.query<{ cnt: string }>(
          "SELECT COUNT(*)::text AS cnt FROM public.rate_limit_hits WHERE id = 'boot-smoke-rate-limit-key'",
        );
        expect(Number(rateLimitRows.rows[0].cnt)).toBe(1);

        expect(app.get(OfferStoragePort)).toBeInstanceOf(
          PostgresOfferStorageAdapter,
        );
        await expect(
          app.get(OfferStoragePort).ensureLandingRailMarketIndex(),
        ).resolves.toEqual({
          dbName: 'postgres',
          droppedLegacyName: null,
        });
        await expect(
          app.get(OfferStoragePort).ensureSpecificPageBannerMarketIndex(),
        ).resolves.toEqual({
          dbName: 'postgres',
          droppedNames: [],
        });
        expect(app.get(InvolveStorageIndexPort)).toBeInstanceOf(
          PostgresInvolveStorageIndexAdapter,
        );
        await expect(
          app.get(InvolveStorageIndexPort).hasDestinationIdentityIndex(),
        ).resolves.toBe(true);
        await expect(
          app.get(InvolveStorageIndexPort).ensureDestinationIdentityIndex(),
        ).resolves.toBe('ready');
        expect(app.get<Pool | null>(POSTGRES_POOL)).not.toBeNull();

        // Prove PolicyIntegrityFenceService talks to PG19 (no marker in fresh DB -> 503),
        // and prove TransactionPort + mongoTokenFor(session) + AdminActivityService.appendRequired
        // rollback/commit atomically on PG19 without touching Mongo.
        const fence = app.get(PolicyIntegrityFenceService);
        await expect(
          fence.withIntegrityMutation(async () => undefined),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'POLICY_CATEGORY_INTEGRITY_NOT_READY',
          }),
        });

        const txPort = app.get(TransactionPort);
        const activity = app.get(AdminActivityService);

        await expect(
          txPort.run(async (tx) => {
            const session = tx as unknown as ClientSession;
            const bridged = mongoTokenFor(session);
            expect(bridged).toBe(tx);
            await activity.appendRequired(
              {
                actor_type: 'system',
                action: 'policy.boot_smoke_commit',
                entity_type: 'policy',
                summary: 'AppModule PG19 boot smoke atomic rollback',
              },
              bridged as unknown as ClientSession,
            );
            throw new Error('force-rollback');
          }),
        ).rejects.toThrow('force-rollback');

        const afterRollback = await adminPool!.query<{ cnt: string }>(
          "SELECT COUNT(*)::text AS cnt FROM public.admin_activity_events WHERE action = 'policy.boot_smoke_commit'",
        );
        expect(Number(afterRollback.rows[0].cnt)).toBe(0);

        await txPort.run(async (tx) => {
          const bridged = mongoTokenFor(tx as unknown as ClientSession);
          await activity.appendRequired(
            {
              actor_type: 'system',
              action: 'policy.boot_smoke_commit',
              entity_type: 'policy',
              summary: 'AppModule PG19 boot smoke atomic commit',
            },
            bridged as unknown as ClientSession,
          );
        });

        const afterCommit = await adminPool!.query<{ cnt: string }>(
          "SELECT COUNT(*)::text AS cnt FROM public.admin_activity_events WHERE action = 'policy.boot_smoke_commit'",
        );
        expect(Number(afterCommit.rows[0].cnt)).toBe(1);

        // Guard against any port/abstract provider resolving to a Mongo adapter when DATA_STORE=postgres.
        const ALLOWED_MONGO_CALLER_SESSION_TOKENS = new Set([
          'PolicyFenceCallerSession',
          'PolicyMediaRegistryCallerSession',
          'PolicyMediaCleanupCallerSession',
          'CategoryIntegrityCallerSession',
        ]);
        const container = app.get(ModulesContainer);
        const mongoBoundPorts: string[] = [];
        for (const [moduleName, mod] of container.entries()) {
          for (const [token, wrapper] of mod.providers.entries()) {
            const inst = wrapper?.instance as
              { constructor?: { name?: string } } | undefined;
            const ctorName = inst?.constructor?.name;
            const tokenName =
              typeof token === 'function' ? token.name : String(token);
            if (
              ctorName &&
              token !== inst.constructor &&
              /^Mongo.+Adapter$/.test(ctorName) &&
              !ALLOWED_MONGO_CALLER_SESSION_TOKENS.has(tokenName)
            ) {
              mongoBoundPorts.push(`${moduleName}:${tokenName}->${ctorName}`);
            }
          }
        }
        expect(mongoBoundPorts).toEqual([]);

        expect(app.get(LeasePort, { strict: false })).toBeInstanceOf(
          PostgresLeaseAdapter,
        );
        expect(
          app.get(AffiliateCataloguePort, { strict: false }),
        ).toBeInstanceOf(PostgresAffiliateCatalogueAdapter);
        expect(app.get(BrandWritePort, { strict: false })).toBeInstanceOf(
          PostgresBrandWriteAdapter,
        );
        expect(app.get(DailyCheckinPort, { strict: false })).toBeInstanceOf(
          DailyCheckinPostgresAdapter,
        );
        expect(app.get(InvolveXtraPort, { strict: false })).toBeInstanceOf(
          PostgresInvolveXtraAdapter,
        );
        expect(
          app.get(PosthogPersonDeletionPort, { strict: false }),
        ).toBeInstanceOf(PostgresPosthogPersonDeletionAdapter);
        expect(
          app.get(QUEST_CONFIG_TRANSACTION_PORT, { strict: false }),
        ).toBeInstanceOf(PostgresTransactionAdapter);
        expect(
          app.get(QUEST_OUTBOX_DRAIN_TRANSACTION_PORT, { strict: false }),
        ).toBeInstanceOf(PostgresTransactionAdapter);
      } finally {
        await app.close();
      }
    });
  },
);
