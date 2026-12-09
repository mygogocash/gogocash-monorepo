import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Global, HttpException, Module, ValidationPipe } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import {
  encodeIconKey,
  encodeLifecycleStatus,
  encodeNameNormalized,
  encodePurgeAfter,
  encodeRetiredAt,
  encodeRevision,
  jsonParam,
  toIdHex,
} from '../policy-postgres.helpers';
import { PolicyModule } from '../policy.module';

export const POLICY_RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');

export function describePgPolicyRecorded(name: string, fn: () => void): void {
  externalPostgresConfigured();
  const skipReason = postgresTestSkipReason();
  if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
    throw new Error(skipReason);
  }
  const suite = skipReason === null ? describe : describe.skip;
  if (skipReason !== null) {
    console.warn(`[${name}] skipped: ${skipReason}`);
  }
  suite(name, fn);
}

export async function bootPgPolicySchema(): Promise<{
  pool: Pool;
  postgresUrl: string;
  close: () => Promise<void>;
}> {
  const server = await startTestPostgres();
  const pool = server.newPool(4);
  await applyAllMigrations(pool, 'public');
  const rawUrl =
    (pool as unknown as { options?: { connectionString?: string } }).options
      ?.connectionString ?? 'postgresql://localhost:5432/postgres';
  const parsed = new URL(rawUrl);
  parsed.search = '?sslmode=require';
  const postgresUrl = parsed.toString();
  return {
    pool,
    postgresUrl,
    close: async () => {
      await pool.end().catch(() => undefined);
      await server.stop();
    },
  };
}

function fakeMongooseConnection() {
  const model = {
    findOne: () => ({ exec: async () => null, lean: async () => null }),
    find: () => ({ exec: async () => [], lean: async () => [] }),
    countDocuments: async () => 0,
    createIndexes: async () => undefined,
  };
  return {
    readyState: 1,
    models: {},
    collection: () => ({
      findOne: async () => null,
      find: () => ({ toArray: async () => [] }),
    }),
    model: () => model,
    startSession: async () => ({
      withTransaction: async (fn: () => Promise<unknown>) => fn(),
      endSession: async () => undefined,
      inTransaction: () => false,
    }),
    close: async () => undefined,
  };
}

@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(),
      useValue: fakeMongooseConnection(),
    },
  ],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

export interface PgPolicyAppOptions {
  user?: Record<string, unknown>;
  env?: Record<string, string | undefined>;
  mediaStandIn?: Record<string, unknown>;
}

export async function bootPgPolicyApp(
  options: PgPolicyAppOptions = {},
): Promise<{
  app: import('@nestjs/common').INestApplication;
  pool: Pool;
  close: () => Promise<void>;
}> {
  const prevEnv = new Map<string, string | undefined>();
  const setEnv = (key: string, val: string | undefined) => {
    if (!prevEnv.has(key)) prevEnv.set(key, process.env[key]);
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  };

  setEnv('DATA_STORE', 'postgres');
  setEnv('JWT_ADMIN_SECRET', 'recorded-secret');
  for (const [k, v] of Object.entries(options.env ?? {})) {
    setEnv(k, v);
  }

  const schemaBoot = await bootPgPolicySchema();
  setEnv('POSTGRES_URL', schemaBoot.postgresUrl);
  const user = options.user ?? { ...RECORDED_HQ_ADMIN };

  @Module({
    providers: [
      {
        provide: StoredMediaService,
        useValue: options.mediaStandIn ?? {
          prepareCommandOwned: async () => {
            throw new Error('Unexpected media upload in recorded spec');
          },
          putCommandOwned: async () => {
            throw new Error('Unexpected media upload in recorded spec');
          },
          deleteCommandOwnedStrict: async () => undefined,
          deleteStored: async () => undefined,
        },
      },
    ],
    exports: [StoredMediaService],
  })
  class StoredMediaStandInModule {}

  try {
    const moduleRef = await Test.createTestingModule({
      imports: [FakeConnectionModule, AdminGuardAccountsModule, PolicyModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(schemaBoot.pool)
      .overrideModule(MediaModule)
      .useModule(StoredMediaStandInModule)
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate: (ctx: import('@nestjs/common').ExecutionContext) => {
          const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
          req.user = { ...user };
          return true;
        },
      })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

    return {
      app,
      pool: schemaBoot.pool,
      close: async () => {
        try {
          await app.close();
        } finally {
          await schemaBoot.close();
          for (const [k, v] of prevEnv) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
        }
      },
    };
  } catch (err) {
    await schemaBoot.close();
    for (const [k, v] of prevEnv) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    throw err;
  }
}

interface HttpRecording {
  request: RecordedRequest;
  response: {
    status: number;
    headers: Record<string, unknown>;
    body: unknown;
  };
}

export interface PgHttpReplayOptions {
  normalizeBody?: (body: unknown, name: string) => unknown;
}

export function pgPolicyRecordedHttp(
  server: () => unknown,
  dir: string,
  options: PgHttpReplayOptions = {},
) {
  const replayed = new Set<string>();
  const filter = jestRunFilter();

  const replay = async (name: string, req: RecordedRequest): Promise<void> => {
    const file = path.join(dir, `${name}.json`);
    if (!existsSync(file)) {
      throw new Error(`Missing recording ${file}`);
    }
    replayed.add(`${name}.json`);

    let agent = request(server() as Parameters<typeof request>[0])[
      req.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'
    ](req.path);
    if (req.body !== undefined) {
      agent = agent.send(req.body as Record<string, unknown>);
    }
    const res = await agent;
    let json: unknown;
    try {
      json = JSON.parse(res.text);
    } catch {
      json = undefined;
    }
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as HttpRecording;

    expect(req).toStrictEqual(recorded.request);
    expect(res.status).toBe(recorded.response.status);

    const actualBody = json ?? res.text;
    if (options.normalizeBody) {
      expect(options.normalizeBody(actualBody, name)).toStrictEqual(
        options.normalizeBody(recorded.response.body, name),
      );
    } else {
      expect(actualBody).toStrictEqual(recorded.response.body);
    }

    const stripTransport = (headers: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(headers).filter(
          ([header]) =>
            header !== 'etag' &&
            header !== 'date' &&
            header !== 'connection' &&
            header !== 'content-length',
        ),
      );
    expect(
      stripTransport(res.headers as Record<string, unknown>),
    ).toStrictEqual(stripTransport(recorded.response.headers));
  };

  replay.unreplayed = () => {
    if (filter) return [];
    if (!existsSync(dir)) return [];
    const expected = readdirSync(dir)
      .filter((entry) => entry.endsWith('.json'))
      .sort();
    return expected.filter((entry) => !replayed.has(entry));
  };

  return replay;
}

export function pgPolicyRecordedServiceCalls(
  dir: string,
  options: {
    normalizeOutput?: (output: unknown, name: string) => unknown;
  } = {},
) {
  const replayed = new Set<string>();
  const filter = jestRunFilter();

  const replay = async (
    name: string,
    call: Record<string, unknown>,
    fn: () => Promise<unknown>,
    setup?: () => Promise<void>,
  ): Promise<void> => {
    const file = path.join(dir, `${name}.json`);
    if (!existsSync(file)) {
      throw new Error(`Missing recording ${file}`);
    }
    replayed.add(`${name}.json`);
    if (setup) await setup();

    const rawOutput = await fn();
    const output =
      typeof rawOutput === 'undefined'
        ? { $undefined: true }
        : JSON.parse(JSON.stringify(rawOutput));

    const recorded = JSON.parse(readFileSync(file, 'utf8')) as {
      call: Record<string, unknown>;
      output: unknown;
    };

    expect(JSON.parse(JSON.stringify(call))).toStrictEqual(recorded.call);
    if (options.normalizeOutput) {
      expect(options.normalizeOutput(output, name)).toStrictEqual(
        options.normalizeOutput(recorded.output, name),
      );
    } else {
      expect(output).toStrictEqual(recorded.output);
    }
  };

  replay.unreplayed = () => {
    if (filter) return [];
    if (!existsSync(dir)) return [];
    const expected = readdirSync(dir)
      .filter((entry) => entry.endsWith('.json'))
      .sort();
    return expected.filter((entry) => !replayed.has(entry));
  };

  return replay;
}

export function assertAllPolicyStepsReplayed(
  unreplayed: () => string[],
  dirName: string,
  notPostgres: readonly string[] = [],
): void {
  const remaining = unreplayed().filter(
    (entry) => !notPostgres.includes(entry),
  );
  checkEveryStepReplayed(remaining, dirName, undefined);
}

export function thrownHttpOrError(error: unknown): unknown {
  if (error instanceof HttpException) {
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

export type PolicyRow = Record<string, unknown>;

export async function insertPgCategory(
  pool: Pool,
  schema: string,
  row: PolicyRow,
): Promise<void> {
  const id = toIdHex(row._id as string | Types.ObjectId);
  const nameNorm = encodeNameNormalized(row.name_normalized);
  const icon = encodeIconKey(row.icon_key);
  const lifecycle = encodeLifecycleStatus(row.lifecycle_status);
  const rev = encodeRevision(row.revision);
  const retired = encodeRetiredAt(row.retired_at);
  const purge = encodePurgeAfter(row.purge_after);

  await pool.query(
    `
    INSERT INTO "${schema}".categories (
      id, name,
      name_normalized, name_normalized_kind,
      icon_key, icon_key_kind,
      lifecycle_status, lifecycle_status_kind,
      revision, revision_kind, revision_text,
      retired_at, retired_at_kind,
      purge_after, purge_after_kind, purge_after_text,
      image, banner, image_asset, banner_asset, extra,
      created_at, updated_at
    ) VALUES (
      $1, $2,
      $3, $4,
      $5, $6,
      $7, $8,
      $9, $10, $11,
      $12::timestamptz, $13,
      $14::timestamptz, $15, $16,
      $17::jsonb, $18::jsonb, $19::jsonb, $20::jsonb, $21::jsonb,
      $22::timestamptz, $23::timestamptz
    )
    `,
    [
      id,
      row.name ?? null,
      nameNorm.name_normalized,
      nameNorm.name_normalized_kind,
      icon.icon_key,
      icon.icon_key_kind,
      lifecycle.lifecycle_status,
      lifecycle.lifecycle_status_kind,
      rev.revision,
      rev.revision_kind,
      rev.revision_text,
      retired.retired_at,
      retired.retired_at_kind,
      purge.purge_after,
      purge.purge_after_kind,
      purge.purge_after_text,
      jsonParam(row.image),
      jsonParam(row.banner),
      jsonParam(row.image_asset),
      jsonParam(row.banner_asset),
      jsonParam(row.extra),
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? null),
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : (row.updatedAt ?? null),
    ],
  );
}

export async function insertPgPolicy(
  pool: Pool,
  schema: string,
  row: PolicyRow,
): Promise<void> {
  const id = toIdHex(row._id as string | Types.ObjectId);
  const categoryId = toIdHex(row.category_id as string | Types.ObjectId);
  await pool.query(
    `
    INSERT INTO "${schema}".policies (
      id, category_id, banner, terms, created_at, updated_at
    ) VALUES (
      $1, $2, $3::jsonb, $4::jsonb, $5::timestamptz, $6::timestamptz
    )
    `,
    [
      id,
      categoryId,
      jsonParam(row.banner),
      jsonParam(row.terms),
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? null),
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : (row.updatedAt ?? null),
    ],
  );
}

export async function insertPgPolicyCategorySource(
  pool: Pool,
  schema: string,
  row: PolicyRow,
): Promise<void> {
  const id = toIdHex(row._id as string | Types.ObjectId);
  const categoryId = toIdHex(row.category_id as string | Types.ObjectId);
  await pool.query(
    `
    INSERT INTO "${schema}".policy_category_sources (
      id, category_id, source, source_key, request_key,
      active, tombstoned, revision, retired_at, purged_at,
      created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6, $7, $8, $9::timestamptz, $10::timestamptz,
      $11::timestamptz, $12::timestamptz
    )
    `,
    [
      id,
      categoryId,
      row.source,
      row.source_key,
      row.request_key,
      row.active ?? true,
      row.tombstoned ?? false,
      row.revision ?? 1,
      row.retired_at instanceof Date
        ? row.retired_at.toISOString()
        : (row.retired_at ?? null),
      row.purged_at instanceof Date
        ? row.purged_at.toISOString()
        : (row.purged_at ?? null),
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? null),
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : (row.updatedAt ?? null),
    ],
  );
}

export async function insertPgPolicyIntegrityState(
  pool: Pool,
  schema: string,
  row: PolicyRow,
): Promise<void> {
  const id = toIdHex(row._id as string | Types.ObjectId);
  await pool.query(
    `
    INSERT INTO "${schema}".policy_integrity_states (
      id, key, migration_version, status, applied_at,
      migration_attempt_token, migration_lease_expires_at,
      counts, quarantine, last_error, write_epoch,
      created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5::timestamptz,
      $6, $7::timestamptz,
      $8::jsonb, $9::jsonb, $10, $11,
      $12::timestamptz, $13::timestamptz
    )
    `,
    [
      id,
      row.key,
      row.migration_version ?? 2,
      row.status,
      row.applied_at instanceof Date
        ? row.applied_at.toISOString()
        : (row.applied_at ?? null),
      row.migration_attempt_token ?? null,
      row.migration_lease_expires_at instanceof Date
        ? row.migration_lease_expires_at.toISOString()
        : (row.migration_lease_expires_at ?? null),
      jsonParam(row.counts),
      jsonParam(row.quarantine),
      row.last_error ?? null,
      row.write_epoch ?? 0,
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? null),
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : (row.updatedAt ?? null),
    ],
  );
}

export async function insertPgPolicyOffer(
  pool: Pool,
  schema: string,
  row: PolicyRow,
): Promise<void> {
  const id = toIdHex(row._id as string | Types.ObjectId);
  await pool.query(
    `
    INSERT INTO "${schema}".offers (
      id, offer_id, merchant_id, provider_offer_id, provider_merchant_id,
      offer_name, policy_category_id, categories_normalized, source,
      created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6, $7, $8, $9,
      $10::timestamptz, $11::timestamptz
    )
    `,
    [
      id,
      row.offer_id,
      row.merchant_id,
      String(row.offer_id),
      String(row.merchant_id),
      row.offer_name ?? null,
      row.policy_category_id ?? null,
      Array.isArray(row.categories_normalized)
        ? (row.categories_normalized[0] ?? null)
        : (row.categories_normalized ?? null),
      row.source ?? 'manual',
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? null),
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : (row.updatedAt ?? null),
    ],
  );
}

export async function insertPgPolicyMediaAssetRegistry(
  pool: Pool,
  schema: string,
  row: PolicyRow,
): Promise<void> {
  const id = toIdHex(row._id as string | Types.ObjectId);
  await pool.query(
    `
    INSERT INTO "${schema}".policy_media_asset_registry (
      id, url_hash, url, state, revision, provider, ownership,
      owner_key, owner_attempt_token, bucket, object_key,
      content_sha256, original_name, content_type,
      delete_token, delete_lease_expires_at, deleting_at, deleted_at,
      last_failure_at, last_error, created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7,
      $8, $9, $10, $11,
      $12, $13, $14,
      $15, $16::timestamptz, $17::timestamptz, $18::timestamptz,
      $19::timestamptz, $20, $21::timestamptz, $22::timestamptz
    )
    `,
    [
      id,
      row.url_hash,
      row.url,
      row.state,
      row.revision ?? 1,
      row.provider ?? 'r2',
      row.ownership ?? 'command-owned',
      row.owner_key,
      row.owner_attempt_token,
      row.bucket ?? 'media',
      row.object_key,
      row.content_sha256 ?? row.sha256,
      row.original_name,
      row.content_type ?? null,
      row.delete_token ?? null,
      row.delete_lease_expires_at instanceof Date
        ? row.delete_lease_expires_at.toISOString()
        : (row.delete_lease_expires_at ?? null),
      row.deleting_at instanceof Date
        ? row.deleting_at.toISOString()
        : (row.deleting_at ?? null),
      row.deleted_at instanceof Date
        ? row.deleted_at.toISOString()
        : (row.deleted_at ?? null),
      row.last_failure_at instanceof Date
        ? row.last_failure_at.toISOString()
        : (row.last_failure_at ?? null),
      row.last_error ?? null,
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? null),
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : (row.updatedAt ?? null),
    ],
  );
}

export async function withBrokenPgTable<T>(
  pool: Pool,
  schema: string,
  table: string,
  selectColumns: string,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = `${table}__pg_broken_bak`;
  await pool.query(`ALTER TABLE "${schema}"."${table}" RENAME TO "${backup}"`);
  await pool.query(
    `CREATE VIEW "${schema}"."${table}" AS
     SELECT ${selectColumns} FROM "${schema}"."${backup}" WHERE (1 / 0) = 0`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(`DROP VIEW IF EXISTS "${schema}"."${table}"`);
    await pool.query(
      `ALTER TABLE "${schema}"."${backup}" RENAME TO "${table}"`,
    );
  }
}
