import path from 'node:path';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import {
  bootPgAdminApp,
  isoOrNull,
  loggerWarnLog,
  oidHex,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from './admin-f5-pg-recording-kit';
import { AdminActivityModule } from './activity/admin-activity.module';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import {
  pinMintedIds,
  STEP_BASE,
  type Row,
} from './activity/testing/activity-recording-kit';
import { asCaller, setStepClock } from './brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from './jwt-auth-admin.guard';

type Around = (go: () => Promise<void>) => Promise<void>;

export type PgActivityStepOptions = {
  as?: Row;
  world?: () => Row[];
  around?: Around;
};

export async function insertPgAdminActivityEvents(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  if (rows.length === 0) return;
  const CHUNK = 2000;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const ids: string[] = [];
    const occurredAt: string[] = [];
    const actorType: string[] = [];
    const actorId: (string | null)[] = [];
    const actorLabel: (string | null)[] = [];
    const action: string[] = [];
    const entityType: string[] = [];
    const entityId: (string | null)[] = [];
    const summary: string[] = [];
    const metadata: (string | null)[] = [];
    const accessKind: (string | null)[] = [];
    const via: (string | null)[] = [];
    const expireAt: (string | null)[] = [];

    for (const doc of slice) {
      ids.push(doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString());
      occurredAt.push(isoOrNull(doc.occurred_at) ?? new Date().toISOString());
      actorType.push(String(doc.actor_type ?? 'admin'));
      actorId.push(
        doc.actor_id !== undefined ? (doc.actor_id as string | null) : null,
      );
      actorLabel.push(
        doc.actor_label !== undefined
          ? (doc.actor_label as string | null)
          : null,
      );
      action.push(String(doc.action));
      entityType.push(String(doc.entity_type));
      entityId.push(
        doc.entity_id !== undefined ? (doc.entity_id as string | null) : null,
      );
      summary.push(String(doc.summary));
      metadata.push(
        doc.metadata !== undefined &&
          doc.metadata !== null &&
          typeof doc.metadata === 'object' &&
          !Array.isArray(doc.metadata)
          ? JSON.stringify(doc.metadata)
          : null,
      );
      accessKind.push(
        doc.access_kind !== undefined
          ? (doc.access_kind as string | null)
          : null,
      );
      via.push(doc.via !== undefined ? (doc.via as string | null) : null);
      expireAt.push(isoOrNull(doc.expire_at));
    }

    await pool.query(
      `INSERT INTO "${schema}".admin_activity_events (
         id, occurred_at, actor_type, actor_id, actor_label,
         action, entity_type, entity_id, summary, metadata,
         access_kind, via, expire_at
       )
       SELECT * FROM unnest(
         $1::text[], $2::timestamptz[], $3::text[], $4::text[], $5::text[],
         $6::text[], $7::text[], $8::text[], $9::text[], $10::jsonb[],
         $11::text[], $12::text[], $13::timestamptz[]
       )`,
      [
        ids,
        occurredAt,
        actorType,
        actorId,
        actorLabel,
        action,
        entityType,
        entityId,
        summary,
        metadata,
        accessKind,
        via,
        expireAt,
      ],
    );
  }
}

export function usePgActivityRoutes(
  name: string,
  caller: Row,
  seeds: () => Row[],
  options: { overrides?: Array<[unknown, unknown]> } = {},
) {
  const schema = 'public';
  let closeApp: () => Promise<void>;
  let pool: Pool;
  let bootedApp: { getHttpServer: () => Parameters<typeof request>[0] };
  let replay: (stepName: string, req: RecordedRequest) => Promise<void>;
  let unreplayed: (() => string[]) | undefined;

  beforeAll(async () => {
    const warnLog = loggerWarnLog();
    const booted = await bootPgAdminApp({
      modules: [AdminActivityModule, AdminGuardAccountsModule],
      guards: [AuthAdminGuard],
      overrides: options.overrides,
      user: caller,
      env: {
        JWT_ADMIN_SECRET: 'recorded-secret',
        NODE_ENV: 'test',
        E2E_DISABLE_RATE_LIMIT: undefined,
        CF_EDGE_SECRET: undefined,
        CF_EDGE_HEADER: undefined,
        MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
      },
      schema,
    });
    jest.useFakeTimers({
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    closeApp = booted.close;
    pool = booted.pool;
    bootedApp = booted.app;
    const runner = pgAdminRecordedHttp(
      () => booted.app.getHttpServer(),
      path.join(__dirname, `../test-support/recorded/${name}`),
      {
        pool: () => pool,
        schema,
        effects: { warnings: warnLog },
        compareResponse: (live, recorded) => {
          if (live.status !== 200 || recorded.status !== 200) return false;
          if (
            typeof live.body === 'string' &&
            typeof recorded.body === 'string'
          ) {
            // PG jsonb reorders metadata keys and admin_activity_events_metadata_object
            // forbids non-object legacy metadata (rows 33, 34 -> empty metadata on PG).
            const parseCsvLines = (csv: string) =>
              csv.split('\n').map((line) => {
                const cells: string[] = [];
                let cur = '';
                let inQuotes = false;
                for (let i = 0; i < line.length; i += 1) {
                  const ch = line[i];
                  if (ch === '"') {
                    if (inQuotes && line[i + 1] === '"') {
                      cur += '"';
                      i += 1;
                    } else {
                      inQuotes = !inQuotes;
                    }
                  } else if (ch === ',' && !inQuotes) {
                    cells.push(cur);
                    cur = '';
                  } else {
                    cur += ch;
                  }
                }
                cells.push(cur);
                return cells;
              });
            const liveLines = parseCsvLines(live.body);
            const recLines = parseCsvLines(recorded.body);
            expect(liveLines.length).toBe(recLines.length);
            for (let idx = 0; idx < recLines.length; idx += 1) {
              const lRow = liveLines[idx];
              const rRow = recLines[idx];
              if (idx === 0 || lRow.length < 13 || rRow.length < 13) {
                expect(lRow).toStrictEqual(rRow);
                continue;
              }
              expect(lRow.slice(0, 11)).toStrictEqual(rRow.slice(0, 11));
              expect(lRow[11].split('; ').sort()).toStrictEqual(
                rRow[11].split('; ').sort(),
              );
              expect(lRow.slice(13)).toStrictEqual(rRow.slice(13));
              const id = lRow[0];
              if (
                id === '640202010000000000000021' ||
                id === '640202010000000000000022'
              ) {
                // Rows 33 & 34 had non-object metadata ('legacy text' / ['legacy','list']).
                expect(lRow[12]).toBe('');
              } else if (lRow[12].startsWith('{') && rRow[12].startsWith('{')) {
                expect(JSON.parse(lRow[12])).toStrictEqual(
                  JSON.parse(rRow[12]),
                );
              } else {
                expect(lRow[12]).toBe(rRow[12]);
              }
            }
            const stripVarHeaders = (h: Record<string, unknown>) =>
              Object.fromEntries(
                Object.entries(h).filter(
                  ([k]) => k !== 'etag' && k !== 'content-length',
                ),
              );
            expect(stripVarHeaders(live.headers)).toStrictEqual(
              stripVarHeaders(recorded.headers),
            );
            return true;
          }
          if (
            live.body &&
            recorded.body &&
            typeof live.body === 'object' &&
            typeof recorded.body === 'object' &&
            'data' in live.body &&
            'data' in recorded.body
          ) {
            const sortRowChanges = (body: Record<string, unknown>) => ({
              ...body,
              data: (body.data as Array<Record<string, unknown>>).map((row) =>
                Array.isArray(row.changes)
                  ? {
                      ...row,
                      changes: [...row.changes].sort((a, b) =>
                        String(
                          (a as Record<string, unknown>).field,
                        ).localeCompare(
                          String((b as Record<string, unknown>).field),
                        ),
                      ),
                    }
                  : row,
              ),
            });
            expect(
              sortRowChanges(live.body as Record<string, unknown>),
            ).toStrictEqual(
              sortRowChanges(recorded.body as Record<string, unknown>),
            );
            const withoutEtag = (h: Record<string, unknown>) =>
              Object.fromEntries(
                Object.entries(h).filter(([k]) => k !== 'etag'),
              );
            expect(withoutEtag(live.headers)).toStrictEqual(
              withoutEtag(recorded.headers),
            );
            return true;
          }
          return false;
        },
      },
    );
    replay = runner;
    unreplayed = runner.unreplayed;
  });

  afterAll(async () => {
    jest.useRealTimers();
    try {
      if (unreplayed) {
        checkEveryStepReplayed(unreplayed(), name, undefined);
      }
    } finally {
      if (closeApp) await closeApp();
    }
  });

  let lastNumber = Number.NEGATIVE_INFINITY;
  const step = (
    stepName: string,
    req: RecordedRequest,
    opts: PgActivityStepOptions = {},
  ) => {
    const number = Number.parseInt(stepName, 10);
    if (Number.isNaN(number) || number <= lastNumber) {
      throw new Error(
        `Step "${stepName}" needs a number above the step before it: the number is its clock.`,
      );
    }
    lastNumber = number;
    it(stepName, async () => {
      await pool.query(`DELETE FROM "${schema}".admin_activity_events`);
      await insertPgAdminActivityEvents(pool, schema, (opts.world ?? seeds)());
      pinMintedIds();
      setStepClock(stepName, STEP_BASE);
      await asCaller(caller, opts.as ?? {}, async () => {
        const go = () => replay(stepName, req);
        await (opts.around ? opts.around(go) : go());
      });
    });
  };

  const failOn =
    (
      method: 'findEvents' | 'countEvents' | 'findEventsForExport',
      nth = 1,
    ): Around =>
    async (go) => {
      const proto = PostgresAdminActivityAdapter.prototype as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const original = proto[method];
      let calls = 0;
      const spy = jest.spyOn(proto, method).mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        calls += 1;
        if (calls === nth) {
          return Promise.reject(new Error('pg down'));
        }
        return original.apply(this, args);
      });
      try {
        await go();
      } finally {
        spy.mockRestore();
      }
    };

  const refusing = (): Around => async (go) =>
    withRefusedPgWrites(pool, schema, 'admin_activity_events', null, go);

  const after =
    (count: number, req: RecordedRequest): Around =>
    async (go) => {
      const method = req.method.toLowerCase() as
        'get' | 'post' | 'put' | 'patch' | 'delete';
      for (let i = 0; i < count; i += 1) {
        const call = request(bootedApp.getHttpServer())[method](req.path);
        for (const [header, value] of Object.entries(req.headers ?? {})) {
          call.set(header, value);
        }
        const res = await call;
        if (res.status >= 400) {
          throw new Error(
            `Request ${i + 1} of ${count} before the step answered ${res.status}.`,
          );
        }
      }
      await go();
    };

  const storedBefore =
    (method: 'findEventsForExport', rows: () => Row[]): Around =>
    async (go) => {
      const proto = PostgresAdminActivityAdapter.prototype as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const original = proto[method];
      let done = false;
      const spy = jest.spyOn(proto, method).mockImplementation(async function (
        this: unknown,
        ...args: unknown[]
      ) {
        if (!done) {
          done = true;
          await insertPgAdminActivityEvents(pool, schema, rows());
        }
        return original.apply(this, args);
      });
      try {
        await go();
      } finally {
        spy.mockRestore();
      }
    };

  return { step, failOn, refusing, after, storedBefore };
}
