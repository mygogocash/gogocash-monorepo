import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Logger,
  Module,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  type Provider,
  type Type,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { resolveAccessFromUser } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql } from 'src/data-access/postgres/pg-sql';
import { NotificationPreferenceService } from 'src/notification/notification-preference.service';
import { PushDispatcherService } from 'src/notification/push-dispatcher.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { restoreProcessEnv } from 'src/test-support/restore-process-env';

import { SupportCampaignInboxPurgePort } from '../support-campaign-inbox-purge.port';
import { PostgresSupportCampaignInboxPurgeAdapter } from '../support-campaign-inbox-purge.postgres.adapter';
import { SupportChatContextService } from '../support-chat-context.service';
import { SupportChatPort } from '../support-chat.port';
import { PostgresSupportChatAdapter } from '../support-chat.postgres.adapter';
import { SupportChatService } from '../support-chat.service';
import { SupportInboxListPort } from '../support-inbox-list.port';
import { PostgresSupportInboxListAdapter } from '../support-inbox-list.postgres.adapter';
import { SupportInboxMemberRecordsPort } from '../support-inbox-member-records.port';
import { PostgresSupportInboxMemberRecordsAdapter } from '../support-inbox-member-records.postgres.adapter';
import { SupportInboxMemberPort } from '../support-inbox-member.port';
import { PostgresSupportInboxMemberAdapter } from '../support-inbox-member.postgres.adapter';
import { SupportInboxNotesPort } from '../support-inbox-notes.port';
import { PostgresSupportInboxNotesAdapter } from '../support-inbox-notes.postgres.adapter';
import { SupportInboxNotesService } from '../support-inbox-notes.service';
import { SupportInboxSendPort } from '../support-inbox-send.port';
import { PostgresSupportInboxSendAdapter } from '../support-inbox-send.postgres.adapter';
import { SupportInboxStorePort } from '../support-inbox-store.port';
import { PostgresSupportInboxStoreAdapter } from '../support-inbox-store.postgres.adapter';
import { SupportInboxThreadPort } from '../support-inbox-thread.port';
import { PostgresSupportInboxThreadAdapter } from '../support-inbox-thread.postgres.adapter';
import { SupportInboxService } from '../support-inbox.service';
import { SupportLineAutoAckPort } from '../support-line-auto-ack.port';
import { PostgresSupportLineAutoAckAdapter } from '../support-line-auto-ack.postgres.adapter';
import { SupportRetentionPort } from '../support-retention.port';
import { PostgresSupportRetentionAdapter } from '../support-retention.postgres.adapter';
import { SupportWakePushService } from '../support-wake-push';
import { SupportWakePushPort } from '../support-wake-push.port';
import { PostgresSupportWakePushAdapter } from '../support-wake-push.postgres.adapter';

const ALL_SUPPORT_RECORDED_TABLES = [
  'support_messages',
  'support_threads',
  'support_member_notes',
  'support_saved_replies',
  'admin_activity_events',
  'campaign_inbox_items',
  'campaign_inbox_cursors',
  'mission_orders',
  'withdraws',
  'conversions',
  'users',
] as const;

export function createSupportRecordedPgGate(label: string) {
  externalPostgresConfigured();
  const skipReason = postgresTestSkipReason();
  if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
    throw new Error(skipReason);
  }
  const describePostgres = skipReason === null ? describe : describe.skip;
  if (skipReason !== null) {
    console.warn(`[${label} recorded postgres spec] skipped: ${skipReason}`);
  }
  return { skipReason, describePostgres };
}

export type SupportRecordedPgEnv = {
  pg: TestPostgres;
  pool: Pool;
  schema: string;
  brokenSchema: string;
  reset: () => Promise<void>;
  close: () => Promise<void>;
};

export async function startSupportRecordedPgEnv(
  schemaPrefix: string,
): Promise<SupportRecordedPgEnv> {
  const savedEnv = {
    DATA_STORE: process.env.DATA_STORE,
  };

  const pg = await startTestPostgres();
  const pool = pg.newPool(6);
  try {
    await applyAllMigrations(pool, 'public');
  } catch (error) {
    await pool.end().catch(() => undefined);
    await pg.stop().catch(() => undefined);
    throw error;
  }
  process.env.DATA_STORE = 'postgres';

  const brokenSchema = `${schemaPrefix}_broken`;
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);

  return {
    pg,
    pool,
    schema: 'public',
    brokenSchema,
    reset: async () => {
      await pool.query(
        `TRUNCATE TABLE ${ALL_SUPPORT_RECORDED_TABLES.join(', ')} CASCADE`,
      );
    },
    close: async () => {
      await pool.end();
      await pg.stop();
      restoreProcessEnv(savedEnv);
    },
  };
}

export function assertAllStepsReplayed(
  recordingsDir: string,
  replayed: ReadonlySet<string>,
  notPostgres: ReadonlySet<string> = new Set(),
): void {
  const missing = existsSync(recordingsDir)
    ? readdirSync(recordingsDir)
        .filter(
          (file) =>
            file.endsWith('.json') &&
            !replayed.has(file) &&
            !notPostgres.has(file),
        )
        .sort()
    : [];
  checkEveryStepReplayed(missing, recordingsDir, jestRunFilter());
}

export function readRecordedJson<T = Record<string, unknown>>(
  recordingsDir: string,
  name: string,
): T {
  const fileName = name.endsWith('.json') ? name : `${name}.json`;
  return JSON.parse(
    readFileSync(path.join(recordingsDir, fileName), 'utf8'),
  ) as T;
}

export type SupportHttpActorRef = {
  current: Record<string, unknown>;
};

export async function createSupportInboxHttpApp(
  pool: Pool,
  options: {
    controllers: Type<unknown>[];
    actor?: SupportHttpActorRef;
    rawBody?: boolean;
    extraProviders?: Provider[];
  },
): Promise<INestApplication> {
  @Global()
  @Module({
    controllers: options.controllers,
    providers: [
      {
        provide: SupportInboxNotesPort,
        useValue: new PostgresSupportInboxNotesAdapter(pool),
      },
      {
        provide: SupportWakePushPort,
        useValue: new PostgresSupportWakePushAdapter(pool),
      },
      {
        provide: SupportRetentionPort,
        useValue: new PostgresSupportRetentionAdapter(pool),
      },
      {
        provide: SupportChatPort,
        useValue: new PostgresSupportChatAdapter(pool),
      },
      {
        provide: SupportLineAutoAckPort,
        useValue: new PostgresSupportLineAutoAckAdapter(pool),
      },
      {
        provide: SupportInboxListPort,
        useValue: new PostgresSupportInboxListAdapter(pool),
      },
      {
        provide: SupportInboxThreadPort,
        useValue: new PostgresSupportInboxThreadAdapter(pool),
      },
      {
        provide: SupportInboxSendPort,
        useValue: new PostgresSupportInboxSendAdapter(pool),
      },
      {
        provide: SupportInboxStorePort,
        useValue: new PostgresSupportInboxStoreAdapter(pool),
      },
      {
        provide: SupportInboxMemberPort,
        useValue: new PostgresSupportInboxMemberAdapter(pool),
      },
      {
        provide: SupportInboxMemberRecordsPort,
        useValue: new PostgresSupportInboxMemberRecordsAdapter(pool),
      },
      {
        provide: SupportCampaignInboxPurgePort,
        useValue: new PostgresSupportCampaignInboxPurgeAdapter(pool),
      },
      {
        provide: AdminActivityPort,
        useValue: new PostgresAdminActivityAdapter(pool),
      },
      {
        provide: AdminScopeService,
        useValue: {
          resolveFromRequest: async () =>
            resolveAccessFromUser(options.actor?.current ?? {}, null),
        },
      },
      {
        provide: NotificationPreferenceService,
        useValue: {
          getPreferences: async () => ({
            push: { enabled: false, available: true, comingSoon: false },
          }),
        },
      },
      {
        provide: PushDispatcherService,
        useValue: {
          dispatchToUser: async () => ({
            status: 'skipped_disabled',
            attempted: 0,
            sent: 0,
            retried: 0,
            pruned: 0,
            failed: 0,
          }),
        },
      },
      SupportInboxNotesService,
      SupportInboxService,
      SupportChatContextService,
      SupportChatService,
      SupportWakePushService,
      AdminActivityService,
      ...(options.extraProviders ?? []),
    ],
  })
  class SupportPgHttpModule {}

  const allowGuard: CanActivate = {
    canActivate(context: ExecutionContext) {
      if (options.actor) {
        const req = context.switchToHttp().getRequest<{ user?: unknown }>();
        req.user = options.actor.current;
      }
      return true;
    },
  };

  const moduleRef = await Test.createTestingModule({
    imports: [SupportPgHttpModule],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(allowGuard)
    .overrideGuard(RolesGuard)
    .useValue(allowGuard)
    .overrideGuard(RateLimitGuard)
    .useValue(allowGuard)
    .overrideGuard(FirebaseAuthGuard)
    .useValue(allowGuard)
    .overrideGuard(TermsAcceptanceGuard)
    .useValue(allowGuard)
    .compile();

  const app = moduleRef.createNestApplication({
    logger: false,
    ...(options.rawBody ? { rawBody: true } : {}),
  });
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return app;
}

const HTTP_TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

export async function replaySupportHttpStep(
  app: INestApplication,
  recordingsDir: string,
  name: string,
  req: RecordedRequest,
  replayed: Set<string>,
  options?: {
    ignoreErrorBodyOn500?: boolean;
    skipRequestCheck?: boolean;
  },
): Promise<{ status: number; body: unknown; logs: string[][] }> {
  replayed.add(`${name}.json`);
  const logs: string[][] = [];
  const logSpies = (['log', 'warn', 'error'] as const).map((level) =>
    jest
      .spyOn(Logger.prototype, level)
      .mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => String(a)));
      }),
  );

  let res: request.Response;
  try {
    const method = req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const call = request(app.getHttpServer())[method](req.path);
    for (const [header, value] of Object.entries(req.headers ?? {})) {
      call.set(header, value);
    }
    res = await (req.body === undefined ? call : call.send(req.body as object));
  } finally {
    for (const s of logSpies) s.mockRestore();
  }

  const json = /\bjson\b/.test(String(res.headers['content-type']));
  const liveResponse = {
    status: res.status,
    headers: Object.fromEntries(
      Object.keys(res.headers)
        .filter((h) => !HTTP_TRANSPORT_HEADERS.has(h))
        .sort()
        .map((h) => [h, res.headers[h]]),
    ),
    body: json ? JSON.parse(res.text) : res.text,
  };

  const recorded = readRecordedJson<{
    request: RecordedRequest;
    response: {
      status: number;
      headers: Record<string, unknown>;
      body: unknown;
    };
  }>(recordingsDir, name);

  if (!options?.skipRequestCheck) {
    expect(req).toStrictEqual(recorded.request);
  }
  if (!(options?.ignoreErrorBodyOn500 && recorded.response.status >= 500)) {
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(res.text).toBe(
      json ? JSON.stringify(recorded.response.body) : recorded.response.body,
    );
  } else {
    expect(liveResponse.status).toBe(recorded.response.status);
  }

  return { status: res.status, body: liveResponse.body, logs };
}

function encodePgUserLink(userId: string): {
  userId: string | null;
  kind: string | null;
  raw: unknown;
} {
  return {
    userId: userId.toLowerCase(),
    kind: 'objectid',
    raw: null,
  };
}

function encodePgDateMarker(value: Date | null | undefined): {
  date: string | null;
  kind: string | null;
  raw: unknown;
} {
  if (value === undefined) return { date: null, kind: null, raw: null };
  if (value === null) return { date: null, kind: 'null', raw: null };
  return { date: value.toISOString(), kind: 'date', raw: null };
}

export async function seedMissionOrderRow(
  pool: Pool,
  row: {
    _id: string;
    user_id: string;
    user_id_is_string?: boolean;
    offer_snapshot?: { name?: string };
    status?: string | null;
    currency?: string | null;
    purchase_date?: Date | null;
    createdAt?: Date | null;
  },
): Promise<void> {
  const user = row.user_id_is_string
    ? { userId: row.user_id, kind: 'string', raw: null }
    : encodePgUserLink(row.user_id);
  const purchaseDate = encodePgDateMarker(row.purchase_date);
  const createdAt = encodePgDateMarker(row.createdAt);
  const nullKeys: string[] = [];
  let status: string | null = null;
  if ('status' in row) {
    if (row.status === null) nullKeys.push('status');
    else status = row.status ?? null;
  }
  let currency: string | null = null;
  if ('currency' in row) {
    if (row.currency === null) nullKeys.push('currency');
    else currency = row.currency ?? null;
  }
  const extraJson =
    nullKeys.length > 0 ? JSON.stringify({ __pg_null_keys: nullKeys }) : null;
  const q = pgSql`
    INSERT INTO mission_orders (
      id, user_id, user_id_kind, user_id_raw,
      status, currency,
      purchase_date, purchase_date_kind, purchase_date_raw,
      created_at, created_at_kind, created_at_raw,
      offer_snapshot, extra
    ) VALUES (
      ${row._id.toLowerCase()}, ${user.userId}, ${user.kind},
      ${user.raw === null ? null : JSON.stringify(user.raw)}::jsonb,
      ${status}, ${currency},
      ${purchaseDate.date}::timestamptz, ${purchaseDate.kind},
      ${purchaseDate.raw === null ? null : JSON.stringify(purchaseDate.raw)}::jsonb,
      ${createdAt.date}::timestamptz, ${createdAt.kind},
      ${createdAt.raw === null ? null : JSON.stringify(createdAt.raw)}::jsonb,
      ${row.offer_snapshot ? JSON.stringify(row.offer_snapshot) : null}::jsonb,
      ${extraJson}::jsonb
    )
  `.compile();
  await pool.query(q.text, q.values);
}

export async function seedFullUserRow(
  pool: Pool,
  row: {
    _id: string;
    id_firebase?: string;
    id_line?: string;
    market?: string | null;
    country?: unknown;
    locale?: string | null;
    username?: string | null;
    anonymized_at?: Date | null;
    merged_into_user_id?: string | null;
    merged_account_ids?: string[] | null;
  },
): Promise<void> {
  const id = row._id.toLowerCase();
  const nullKeys: string[] = [];
  if (row.anonymized_at === null) nullKeys.push('anonymized_at');
  let mergedInto: string | null = null;
  let mergedIntoRaw: unknown = null;
  if (
    row.merged_into_user_id !== undefined &&
    row.merged_into_user_id !== null
  ) {
    if (/^[0-9a-f]{24}$/i.test(row.merged_into_user_id)) {
      mergedInto = row.merged_into_user_id.toLowerCase();
    } else {
      mergedIntoRaw = row.merged_into_user_id;
    }
  }
  let country: string | null = null;
  let countryKind: string | null = null;
  let countryRaw: unknown = null;
  if ('country' in row) {
    if (row.country === null) {
      countryKind = 'null';
    } else if (typeof row.country === 'string') {
      country = row.country;
      countryKind = 'string';
    } else if (row.country !== undefined) {
      countryKind = 'json';
      countryRaw = row.country;
    }
  }
  const q = pgSql`
    INSERT INTO users (
      id, id_firebase, id_line, market, country, country_kind, country_raw,
      locale, username,
      anonymized_at, merged_into_user_id, merged_into_user_id_raw,
      merged_account_ids, stored_null_keys
    ) VALUES (
      ${id},
      ${row.id_firebase ?? id},
      ${row.id_line ?? null},
      ${row.market ?? null},
      ${country},
      ${countryKind},
      ${countryRaw === null ? null : JSON.stringify(countryRaw)}::jsonb,
      ${row.locale ?? null},
      ${row.username ?? null},
      ${row.anonymized_at instanceof Date ? row.anonymized_at.toISOString() : null}::timestamptz,
      ${mergedInto},
      ${mergedIntoRaw === null ? null : JSON.stringify(mergedIntoRaw)}::jsonb,
      ${row.merged_account_ids ? row.merged_account_ids.map((x) => x.toLowerCase()) : null}::text[],
      ${nullKeys.length > 0 ? nullKeys : null}::text[]
    )
  `.compile();
  await pool.query(q.text, q.values);
}

export async function seedConversionRow(
  pool: Pool,
  row: {
    _id: string;
    user_id: string;
    user_id_is_string?: boolean;
    conversion_status?: string | null;
    datetime_conversion?: Date | string | null;
    createdAt?: Date;
    seq?: number;
  },
): Promise<void> {
  const EPOCH_ISO = '1970-01-01T00:00:00.000Z';
  const userIdKind = row.user_id_is_string ? 'string' : 'objectid';
  const convUserId = row.user_id_is_string ? null : row.user_id.toLowerCase();
  const convUserIdRaw = row.user_id_is_string
    ? JSON.stringify(row.user_id)
    : null;
  const nullKeys: string[] = [];
  const absentKeys: string[] = [];

  let convStatus = 'approved';
  if (!('conversion_status' in row)) {
    absentKeys.push('conversion_status');
  } else if (row.conversion_status === null) {
    nullKeys.push('conversion_status');
  } else if (row.conversion_status !== undefined) {
    convStatus = row.conversion_status;
  }

  let dtDate = EPOCH_ISO;
  let dtKind: string = 'absent';
  let dtRaw: string | null = null;
  if (!('datetime_conversion' in row)) {
    absentKeys.push('datetime_conversion');
    dtKind = 'absent';
  } else if (row.datetime_conversion === null) {
    nullKeys.push('datetime_conversion');
    dtKind = 'null';
  } else if (row.datetime_conversion instanceof Date) {
    dtDate = row.datetime_conversion.toISOString();
    dtKind = 'date';
  } else if (typeof row.datetime_conversion === 'string') {
    dtKind = 'text';
    dtRaw = JSON.stringify(row.datetime_conversion);
  }

  const created = encodePgDateMarker(row.createdAt);
  const q = pgSql`
    INSERT INTO conversions (
      id, conversion_id, offer_id, offer_name, merchant_id,
      conversion_status,
      datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
      currency, sale_amount, payout,
      user_id, user_id_kind, user_id_raw,
      created_at, created_at_kind,
      stored_null_keys, stored_absent_keys
    ) VALUES (
      ${row._id.toLowerCase()}, ${row.seq ?? 1}, 1, 'Recorded Offer', 1,
      ${convStatus},
      ${dtDate}::timestamptz, ${dtKind}, ${dtRaw}::jsonb,
      'THB', 100, 10,
      ${convUserId}, ${userIdKind}, ${convUserIdRaw}::jsonb,
      ${created.date}::timestamptz, ${created.kind},
      ${nullKeys.length > 0 ? nullKeys : null}::text[],
      ${absentKeys.length > 0 ? absentKeys : null}::text[]
    )
  `.compile();
  await pool.query(q.text, q.values);
}

export async function seedWithdrawRow(
  pool: Pool,
  row: {
    _id: string;
    user_id: string;
    status?: string | null;
    currency?: string | null;
    createdAt?: Date | null;
  },
): Promise<void> {
  const user = encodePgUserLink(row.user_id);
  const createdAt = encodePgDateMarker(row.createdAt);
  const nullKeys: string[] = [];
  const absentKeys: string[] = [];
  let status = 'pending';
  if (!('status' in row)) absentKeys.push('status');
  else if (row.status === null) nullKeys.push('status');
  else status = row.status ?? 'pending';

  let currency = 'THB';
  if (!('currency' in row)) absentKeys.push('currency');
  else if (row.currency === null) nullKeys.push('currency');
  else currency = row.currency ?? 'THB';

  const q = pgSql`
    INSERT INTO withdraws (
      id, user_id, user_id_kind,
      amount_total, amount_net, percent_fee,
      status, method, conversion_id, currency,
      created_at, created_at_kind, created_at_raw,
      stored_null_keys, stored_absent_keys, extra
    ) VALUES (
      ${row._id.toLowerCase()}, ${user.userId}, ${user.kind},
      0, 0, 0,
      ${status}, 'bank', ${'{}'}::bigint[], ${currency},
      ${createdAt.date}::timestamptz, ${createdAt.kind},
      ${createdAt.raw === null ? null : JSON.stringify(createdAt.raw)}::jsonb,
      ${nullKeys.length > 0 ? nullKeys : null}::text[],
      ${absentKeys.length > 0 ? absentKeys : null}::text[],
      NULL::jsonb
    )
  `.compile();
  await pool.query(q.text, q.values);
}
