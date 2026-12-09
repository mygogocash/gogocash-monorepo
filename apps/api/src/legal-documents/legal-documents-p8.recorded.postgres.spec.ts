import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { UserReadPort } from 'src/user/user-read.port';
import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';

import { LegalDocumentAdminController } from './legal-document-admin.controller';
import { LegalDocumentController } from './legal-document.controller';
import { LegalDocumentService } from './legal-document.service';
import { LegalDocumentsPort } from './legal-documents.port';
import { PostgresLegalDocumentsAdapter } from './legal-documents.postgres.adapter';

const NOW = new Date('2026-11-29T05:00:00.000Z');
const BEFORE = new Date('2026-10-01T05:00:00.000Z');
const ACCEPTANCES = 'terms_acceptances';
const DECISIONS = 'terms_decisions';
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/legal-documents-p8',
);
const ACCEPT = '/legal-documents/terms/acceptances';
const DECLINE = '/legal-documents/terms/declines';
const CURRENT = { version: '9.9', contentSha256: '1'.repeat(64) };
const OLD_HASH = '2'.repeat(64);

function id(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

const MEMBER = id(1);
const OTHER_MEMBER = id(2);

function toEjson(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(toEjson);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toEjson(v);
    }
    return out;
  }
  return value;
}

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

(skipReason ? describe.skip : describe)(
  'legal documents member decisions, recorded parity (Postgres)',
  () => {
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let app: INestApplication;
    const seenFiles = new Set<string>();

    function unreplayed(): string[] {
      if (!existsSync(RECORDING_DIR)) return [];
      return readdirSync(RECORDING_DIR)
        .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
        .sort();
    }

    async function snapshotRows() {
      const usersRes = await pool.query<Record<string, unknown>>(
        `SELECT id, id_firebase, terms_version_accepted, terms_content_sha256_accepted, terms_accepted_at, updated_at FROM "${schema}".users ORDER BY id ASC`,
      );
      const accRes = await pool.query<Record<string, unknown>>(
        `SELECT id, user_id, version, content_sha256, accepted_at, source FROM "${schema}".terms_acceptances ORDER BY id ASC`,
      );
      const decRes = await pool.query<Record<string, unknown>>(
        `SELECT id, user_id, version, content_sha256, decision, decided_at, source FROM "${schema}".terms_decisions ORDER BY id ASC`,
      );
      return {
        users: new Map(
          usersRes.rows.map((r) => [
            String(r.id),
            toEjson({
              _id: { $oid: String(r.id) },
              id_firebase: r.id_firebase,
              terms_version_accepted: r.terms_version_accepted,
              terms_content_sha256_accepted: r.terms_content_sha256_accepted,
              terms_accepted_at: r.terms_accepted_at,
              updatedAt: r.updated_at,
            }) as Record<string, unknown>,
          ]),
        ),
        terms_acceptances: new Map(
          accRes.rows.map((r) => [
            String(r.id),
            toEjson({
              _id: { $oid: String(r.id) },
              user_id: { $oid: String(r.user_id) },
              version: r.version,
              content_sha256: r.content_sha256,
              accepted_at: r.accepted_at,
              source: r.source,
            }) as Record<string, unknown>,
          ]),
        ),
        terms_decisions: new Map(
          decRes.rows.map((r) => [
            String(r.id),
            toEjson({
              _id: { $oid: String(r.id) },
              user_id: { $oid: String(r.user_id) },
              version: r.version,
              content_sha256: r.content_sha256,
              decision: r.decision,
              decided_at: r.decided_at,
              source: r.source,
            }) as Record<string, unknown>,
          ]),
        ),
      };
    }

    function diffMaps(
      before: Map<string, Record<string, unknown>>,
      after: Map<string, Record<string, unknown>>,
      omitInsertedId = false,
    ) {
      const out: Array<{ op: string; row: Record<string, unknown> }> = [];
      for (const [key, row] of after) {
        const prev = before.get(key);
        if (!prev) {
          const copy = { ...row };
          if (omitInsertedId) delete copy._id;
          out.push({ op: 'inserted', row: copy });
        } else if (JSON.stringify(prev) !== JSON.stringify(row)) {
          out.push({ op: 'updated', row });
        }
      }
      for (const [key, row] of before) {
        if (!after.has(key)) out.push({ op: 'deleted', row });
      }
      return out;
    }

    beforeAll(async () => {
      pg = await startTestPostgres();
      schema = await pg.createSchema('legalp8');
      pool = pg.newPool(6);
      await applyAllMigrations(pool, schema);

      await pool.query(`
        CREATE OR REPLACE FUNCTION "${schema}".refuse_write_fn()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'write refused by test trigger';
        END;
        $$;
      `);

      const moduleRef = await Test.createTestingModule({
        controllers: [LegalDocumentController, LegalDocumentAdminController],
        providers: [
          {
            provide: LegalDocumentsPort,
            useFactory: () => new PostgresLegalDocumentsAdapter(pool, schema),
          },
          {
            provide: TransactionPort,
            useFactory: () => new PostgresTransactionAdapter(pool),
          },
          {
            provide: UserReadPort,
            useFactory: () => new PostgresUserReadAdapter(pool, schema),
          },
          {
            provide: AdminActivityPort,
            useFactory: () => new PostgresAdminActivityAdapter(pool, schema),
          },
          {
            provide: AdminRolesPort,
            useFactory: () => new PostgresAdminRolesAdapter(pool, schema),
          },
          {
            provide: AdminScopePort,
            useFactory: () => new PostgresAdminScopeAdapter(pool, schema),
          },
          AdminActivityService,
          AdminRoleService,
          AdminScopeService,
          LegalDocumentService,
        ],
      })
        .overrideGuard(FirebaseAuthGuard)
        .useValue({
          canActivate(context: ExecutionContext) {
            const req = context.switchToHttp().getRequest<{
              header(name: string): string | undefined;
              user?: { sub: string };
            }>();
            req.user = { sub: req.header('x-recorded-member') ?? '' };
            return true;
          },
        })
        .overrideGuard(RateLimitGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(AuthAdminGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(RolesGuard)
        .useValue({ canActivate: () => true })
        .compile();

      app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();
    }, 120_000);

    afterAll(async () => {
      try {
        await app?.close();
      } finally {
        await pool?.end().catch(() => undefined);
        await pg?.stop().catch(() => undefined);
      }
      checkEveryStepReplayed(unreplayed(), RECORDING_DIR, jestRunFilter());
    });

    async function prepare(
      members: Types.ObjectId[],
      extra?: () => Promise<void>,
    ) {
      await pool.query(
        `TRUNCATE "${schema}".legal_document_revisions, "${schema}".users, "${schema}".terms_acceptances, "${schema}".terms_decisions RESTART IDENTITY CASCADE`,
      );
      await pool.query(
        `INSERT INTO "${schema}".legal_document_revisions (
          id, slug, type, title, title_kind, version, effective_at, effective_at_kind,
          markdown, content_sha256, publication_status, revision, navigation, created_at, updated_at
        ) VALUES (
          $1, 'terms-of-service', 'terms_of_service', 'Terms of Service', 'string', $2, $3::timestamptz, 'date',
          '# Terms', $4, 'published', 0, '{"profile":true,"footer":true,"label_en":"Terms","label_th":"Terms","order":1}'::jsonb, $3::timestamptz, $3::timestamptz
        )`,
        [
          id(3).toHexString(),
          CURRENT.version,
          BEFORE.toISOString(),
          CURRENT.contentSha256,
        ],
      );
      for (const member of members) {
        await pool.query(
          `INSERT INTO "${schema}".users (
            id, id_firebase, terms_version_accepted, terms_content_sha256_accepted,
            terms_accepted_at, created_at, updated_at
          ) VALUES ($1, $2, '1.0', $3, $4::timestamptz, $4::timestamptz, $4::timestamptz)`,
          [
            member.toHexString(),
            `synthetic-member-${member.toHexString()}`,
            OLD_HASH,
            BEFORE.toISOString(),
          ],
        );
      }
      await extra?.();
    }

    async function seedAcceptance(
      n: number,
      user: Types.ObjectId,
      version = CURRENT.version,
      hash = CURRENT.contentSha256,
    ) {
      await pool.query(
        `INSERT INTO "${schema}".terms_acceptances (
          id, user_id, version, content_sha256, accepted_at, source
        ) VALUES ($1, $2, $3, $4, $5::timestamptz, 'registration')`,
        [
          id(n).toHexString(),
          user.toHexString(),
          version,
          hash,
          BEFORE.toISOString(),
        ],
      );
    }

    async function seedDecision() {
      await pool.query(
        `INSERT INTO "${schema}".terms_decisions (
          id, user_id, version, content_sha256, decision, decided_at, source
        ) VALUES ($1, $2, $3, $4, 'not_now', $5::timestamptz, 'reauthentication_notice')`,
        [
          id(8).toHexString(),
          MEMBER.toHexString(),
          CURRENT.version,
          CURRENT.contentSha256,
          BEFORE.toISOString(),
        ],
      );
    }

    function step(
      name: string,
      route: typeof ACCEPT | typeof DECLINE,
      expectedStatus: number,
      {
        member = MEMBER.toHexString(),
        members = [OTHER_MEMBER, MEMBER],
        payload = CURRENT,
        seed,
        refuseWritesTo,
      }: {
        member?: string;
        members?: Types.ObjectId[];
        payload?: typeof CURRENT;
        seed?: () => Promise<void>;
        refuseWritesTo?: typeof ACCEPTANCES | typeof DECISIONS;
      } = {},
    ) {
      it(name, async () => {
        seenFiles.add(`${name}.json`);
        await prepare(members, seed);
        if (refuseWritesTo) {
          await pool.query(`
            CREATE TRIGGER refuse_write_trg
            BEFORE INSERT OR UPDATE ON "${schema}".${refuseWritesTo}
            FOR EACH ROW EXECUTE FUNCTION "${schema}".refuse_write_fn();
          `);
        }
        jest.useFakeTimers({
          now: NOW,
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
        try {
          const before = await snapshotRows();
          const response = await request(app.getHttpServer())
            .post(route)
            .set('x-recorded-member', member)
            .send(payload);
          expect(response.status).toBe(expectedStatus);
          const after = await snapshotRows();
          const recorded = JSON.parse(
            readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
          ) as {
            call: unknown;
            output: unknown;
            effects: {
              users: Array<{ op: string; row: Record<string, unknown> }>;
              terms_acceptances: Array<{
                op: string;
                row: Record<string, unknown>;
              }>;
              terms_decisions: Array<{
                op: string;
                row: Record<string, unknown>;
              }>;
            };
          };
          expect({
            method: 'POST',
            path: route,
            member,
            payload,
          }).toStrictEqual(recorded.call);
          expect({
            status: response.status,
            body: response.body,
          }).toStrictEqual(recorded.output);
          const usersDiff = diffMaps(before.users, after.users).map(
            (c, idx) => {
              const rec = recorded.effects.users[idx];
              if (c.op === 'updated' && rec?.op === 'updated') {
                const row = { ...c.row };
                if (!('id_firebase' in rec.row)) delete row.id_firebase;
                return { ...c, row };
              }
              return c;
            },
          );
          expect(usersDiff).toStrictEqual(recorded.effects.users);
          expect(
            diffMaps(before.terms_acceptances, after.terms_acceptances, true),
          ).toStrictEqual(recorded.effects.terms_acceptances);
          const decDiff = diffMaps(
            before.terms_decisions,
            after.terms_decisions,
            true,
          );
          const recDec = recorded.effects.terms_decisions.map((c) => {
            if (c.op !== 'inserted') return c;
            const row = { ...c.row };
            delete row._id;
            return { ...c, row };
          });
          expect(decDiff).toStrictEqual(recDec);
        } finally {
          jest.useRealTimers();
          if (refuseWritesTo) {
            await pool.query(
              `DROP TRIGGER IF EXISTS refuse_write_trg ON "${schema}".${refuseWritesTo}`,
            );
          }
        }
      });
    }

    step(
      '01-accept-inserts-for-the-caller-with-three-key-decoys',
      ACCEPT,
      201,
      {
        seed: async () => {
          await seedAcceptance(4, OTHER_MEMBER);
          await seedAcceptance(5, MEMBER, '1.0');
          await seedAcceptance(6, MEMBER, CURRENT.version, OLD_HASH);
        },
      },
    );
    step(
      '02-accept-keeps-the-matched-acceptance-and-appends-a-decision',
      ACCEPT,
      201,
      {
        seed: async () => {
          await seedAcceptance(7, MEMBER);
          await seedDecision();
        },
      },
    );
    step(
      '03-accept-missing-member-aborts-before-the-audit-writes',
      ACCEPT,
      404,
      {
        members: [OTHER_MEMBER],
      },
    );
    step('04-accept-stale-version-sends-no-write', ACCEPT, 409, {
      payload: { ...CURRENT, version: '1.0' },
    });
    step('05-accept-stale-hash-sends-no-write', ACCEPT, 409, {
      payload: { ...CURRENT, contentSha256: OLD_HASH },
    });
    step('06-accept-invalid-member-sends-no-command', ACCEPT, 400, {
      member: 'invalid-member',
    });
    step(
      '07-acceptance-write-refusal-rolls-back-the-member-update',
      ACCEPT,
      500,
      {
        refuseWritesTo: ACCEPTANCES,
      },
    );
    step(
      '08-decision-write-refusal-rolls-back-member-and-acceptance',
      ACCEPT,
      500,
      {
        refuseWritesTo: DECISIONS,
      },
    );
    step('09-decline-appends-a-decision-without-accepting', DECLINE, 201, {
      seed: seedDecision,
    });
    step('10-decline-missing-member-sends-no-write', DECLINE, 404, {
      members: [OTHER_MEMBER],
    });
    step('11-decline-stale-version-sends-no-write', DECLINE, 409, {
      payload: { ...CURRENT, version: '1.0' },
    });
    step('12-decline-stale-hash-sends-no-write', DECLINE, 409, {
      payload: { ...CURRENT, contentSha256: OLD_HASH },
    });
    step('13-decline-invalid-member-sends-no-command', DECLINE, 400, {
      member: 'invalid-member',
    });
    step('14-decline-decision-write-refusal-leaves-no-row', DECLINE, 500, {
      refuseWritesTo: DECISIONS,
    });
  },
);
