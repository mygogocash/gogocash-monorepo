import {
  Logger,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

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
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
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
import {
  LegalDocumentService,
  legalContentSha256,
} from './legal-document.service';
import { LegalDocumentsPort } from './legal-documents.port';
import { PostgresLegalDocumentsAdapter } from './legal-documents.postgres.adapter';

/**
 * #6396 Part 7. The draft and publish half of legal documents, recorded on
 * today's service before those calls move behind the data-access layer.
 *
 * Calls this file's routes and service methods reach (current main):
 * LegalDocument.find 316, LegalDocumentRevision.findOne 386,
 * LegalDocument.find 399, LegalDocumentRevision.find 400,
 * LegalDocument.create 420, LegalDocumentRevision.create 436,
 * LegalDocumentRevision.findOne 483, LegalDocumentRevision.create 492,
 * LegalDocumentRevision.findOneAndUpdate 561, LegalDocumentRevision.findOne 615,
 * LegalDocumentRevision.findOneAndUpdate 639, LegalDocumentRevision.findOneAndUpdate 703,
 * LegalDocument.findOneAndUpdate 757, LegalDocumentRevision.find 805,
 * LegalDocumentRevision.findOne 836.
 *
 * Left on the service for Part 8, and still reached by some of these routes:
 * User.findByIdAndUpdate 918, TermsAcceptance.updateOne 930,
 * TermsDecision.create 944, TermsDecision.create 971,
 * LegalDocumentRevision.findOne 1003 (findCurrentRow),
 * LegalDocument.findOne 1014 (assertActiveDefinition).
 *
 * There is no cron and no event consumer in this folder. Registration is
 * called by the auth module; this file records LegalDocumentService
 * .registrationTermsAcceptance, not the auth routes.
 *
 * Each step sets the clock before it seeds and pins ObjectId.index after the
 * seed, so the step is the same run alone as in the full file. Authorable
 * markdown is the Philippine variant (Latin script). Base rows that are only
 * read are seeded with Latin text; a base write still has to pass the Thai
 * script check and is recorded as that refusal.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const EARLIER = new Date('2026-08-01T05:00:00.000Z');
const PAST = new Date('2026-10-01T05:00:00.000Z');
const FUTURE = new Date('2026-12-01T05:00:00.000Z');
const LATER_CREATED = new Date('2026-06-01T05:00:00.000Z');
const EARLIER_CREATED = new Date('2026-01-01T05:00:00.000Z');

const DOCUMENTS = 'legal_documents';
const REVISIONS = 'legal_document_revisions';
const ACTIVITY = 'admin_activity_events';
const ACCEPTANCES = 'terms_acceptances';
const DECISIONS = 'terms_decisions';

const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/legal-documents-p7',
);
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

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

const NOT_POSTGRES = new Set(['99-indexes-unique-partial-and-no-expiry']);

type Row = Record<string, unknown>;

function oid(prefix: string, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`,
  );
}
const docId = (n: number) => oid('64b1', n);
const revisionId = (n: number) => oid('64b2', n);
const userId = (n: number) => oid('64b3', n);

const NAV = {
  profile: true,
  footer: false,
  label_en: 'Notes',
  label_th: 'Mga Tala',
  order: 1,
};

function phMarkdown(
  type: 'general' | 'terms_of_service' | 'privacy_notice',
  version: string,
): string {
  const lines = [
    'Synthetic English paragraph for a recorded legal document.',
    `**Version:** ${version}`,
    `**Bersyon:** ${version}`,
  ];
  if (type === 'terms_of_service') {
    lines.unshift('# Terms of Service', '# Mga Tuntunin ng Serbisyo');
  } else if (type === 'privacy_notice') {
    lines.unshift('# Privacy Notice', '# Paunawa sa Pagkapribado');
  } else {
    lines.unshift('# Programme notes');
  }
  return lines.join('\n\n');
}

const READ_MD = [
  '# Programme notes',
  'Synthetic English paragraph for a recorded legal document.',
].join('\n\n');
const READ_HASH = legalContentSha256(READ_MD);

function createBody(
  slug: string,
  type: 'general' | 'terms_of_service' | 'privacy_notice',
  version: string,
  effectiveAt = PAST.toISOString(),
  markdown = phMarkdown(type, version),
) {
  return {
    slug,
    type,
    title: 'Recorded document',
    version,
    effectiveAt,
    markdown,
    navigation: {
      profile: true,
      footer: false,
      labelEn: 'Notes',
      labelTh: 'Mga Tala',
      order: 1,
    },
  };
}

const HQ = {
  'x-recorded-sub': 'recorder-admin',
  'x-recorded-username': 'recorder@gogocash.co',
  'x-recorded-role': 'superadmin',
  'x-recorded-scope': JSON.stringify({ kind: 'hq' }),
};
const SUPPORT = { ...HQ, 'x-recorded-role': 'support' };
const VIEWER = { ...HQ, 'x-recorded-role': 'viewer' };
const COUNTRY = {
  ...HQ,
  'x-recorded-scope': JSON.stringify({
    kind: 'country',
    countryCodes: ['TH'],
  }),
};
const EMPTY_REGION = {
  ...HQ,
  'x-recorded-scope': JSON.stringify({
    kind: 'region',
    regionIds: ['missing-region'],
  }),
};
const MEMBER = { 'x-recorded-member': userId(1).toHexString() };
const OTHER_MEMBER = { 'x-recorded-member': userId(2).toHexString() };

const headerGuard: CanActivate = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<{
      header(name: string): string | undefined;
      user?: Record<string, unknown>;
    }>();
    const sub = req.header('x-recorded-sub');
    const member = req.header('x-recorded-member');
    const role = req.header('x-recorded-role');
    const scope = req.header('x-recorded-scope');
    if (sub || role) {
      req.user = {
        ...(sub ? { sub } : {}),
        username: req.header('x-recorded-username') ?? 'recorder@gogocash.co',
        role: role ?? 'superadmin',
        ...(scope ? { scope: JSON.parse(scope) as unknown } : {}),
      };
    } else if (member) {
      req.user = { sub: member };
    }
    return true;
  },
};

describePostgres(
  'legal documents draft and publish, recorded parity (Postgres)',
  () => {
    jest.setTimeout(180_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let app: INestApplication;
    let service: LegalDocumentService;
    let docsDown: LegalDocumentService;
    let revsDown: LegalDocumentService;
    let activityDown: LegalDocumentService;
    let revisionWritesDown: LegalDocumentService;
    const savedEnv = new Map<string, string | undefined>();
    const seenFiles = new Set<string>();

    function unreplayed(): string[] {
      if (!existsSync(RECORDING_DIR)) return [];
      return readdirSync(RECORDING_DIR)
        .filter(
          (f) =>
            f.endsWith('.json') &&
            !seenFiles.has(f) &&
            !NOT_POSTGRES.has(f.replace(/\.json$/, '')),
        )
        .sort();
    }

    function portableText(text: string): string {
      return text
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('at '))
        .join('\n')
        .replaceAll('\u2192', '->')
        .replaceAll(schema, 'recorded_db');
    }

    const logged: { level: string; text: string[] }[] = [];
    let captureSpies: jest.SpyInstance[] | undefined;
    const logs = {
      begin() {
        logged.length = 0;
        const wrap = (level: string, method: 'error' | 'warn' | 'log') => {
          const spy = jest
            .spyOn(Logger.prototype, method)
            .mockImplementation((...args: unknown[]) => {
              logged.push({
                level,
                text: args.map((part) => portableText(String(part))),
              });
            });
          captureSpies = [...(captureSpies ?? []), spy];
        };
        wrap('error', 'error');
        wrap('warn', 'warn');
        wrap('log', 'log');
      },
      end() {
        const lines = logged.splice(0);
        for (const spy of captureSpies ?? []) spy.mockRestore();
        captureSpies = undefined;
        return lines;
      },
    };

    function faultPool(
      faults: Partial<
        Record<
          | 'legal_documents'
          | 'legal_document_revisions'
          | 'admin_activity_events',
          'down' | 'readonly'
        >
      >,
    ): PgConnection {
      const checkFault = (sql: string) => {
        for (const [table, mode] of Object.entries(faults)) {
          if (
            sql.includes(`"${schema}"."${table}"`) ||
            sql.includes(`"${schema}".${table}`)
          ) {
            if (mode === 'down') {
              throw new Error(`store down on ${table}`);
            }
            if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
              throw new Error(`store readonly on ${table}`);
            }
          }
        }
      };
      return {
        query: async (sql: string, params?: unknown[]) => {
          checkFault(sql);
          return pool.query(sql, params);
        },
        connect: async () => {
          const client = await pool.connect();
          const origQuery = client.query.bind(client);
          return new Proxy(client, {
            get(target, prop, receiver) {
              if (prop === 'query') {
                return async (sqlOrCfg: unknown, params?: unknown[]) => {
                  const sqlText =
                    typeof sqlOrCfg === 'string'
                      ? sqlOrCfg
                      : ((sqlOrCfg as { text?: string })?.text ?? '');
                  checkFault(sqlText);
                  return (
                    origQuery as (a: unknown, b?: unknown) => Promise<unknown>
                  )(sqlOrCfg, params);
                };
              }
              const val = Reflect.get(target, prop, receiver);
              return typeof val === 'function' ? val.bind(target) : val;
            },
          });
        },
      } as unknown as PgConnection;
    }

    const documentModel = {
      create: async (row: Row) => {
        await putDocument(row);
      },
    };

    const connection = {
      collection: (name: string) => ({
        insertOne: async (row: Row) => {
          if (name === ACCEPTANCES) {
            await pool.query(
              `INSERT INTO "${schema}".terms_acceptances (
                id, user_id, version, content_sha256, accepted_at, source
              ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6)`,
              [
                (row._id instanceof Types.ObjectId
                  ? row._id
                  : new Types.ObjectId()
                ).toHexString(),
                (row.user_id instanceof Types.ObjectId
                  ? row.user_id.toHexString()
                  : String(row.user_id)
                ).toLowerCase(),
                row.version,
                row.content_sha256,
                (row.accepted_at as Date).toISOString(),
                row.source ?? 'registration',
              ],
            );
          } else if (name === DECISIONS) {
            await pool.query(
              `INSERT INTO "${schema}".terms_decisions (
                id, user_id, version, content_sha256, decision, decided_at, source
              ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7)`,
              [
                (row._id instanceof Types.ObjectId
                  ? row._id
                  : new Types.ObjectId()
                ).toHexString(),
                (row.user_id instanceof Types.ObjectId
                  ? row.user_id.toHexString()
                  : String(row.user_id)
                ).toLowerCase(),
                row.version,
                row.content_sha256,
                row.decision,
                (row.decided_at as Date).toISOString(),
                row.source ?? 'reauthentication_notice',
              ],
            );
          }
        },
        updateOne: async (filter: Row, update: { $set?: Row }) => {
          if (name === REVISIONS && update.$set) {
            const idHex =
              filter._id instanceof Types.ObjectId
                ? filter._id.toHexString()
                : String(filter._id);
            const cur = await pool.query<{
              navigation: Record<string, unknown>;
            }>(
              `SELECT navigation FROM "${schema}".legal_document_revisions WHERE id = $1`,
              [idHex],
            );
            const nav = { ...(cur.rows[0]?.navigation ?? {}) };
            for (const [k, v] of Object.entries(update.$set)) {
              if (k.startsWith('navigation.')) {
                nav[k.slice('navigation.'.length)] = v;
              }
            }
            const sets: string[] = ['navigation = $2::jsonb'];
            const params: unknown[] = [idHex, JSON.stringify(nav)];
            if (update.$set.title !== undefined) {
              if (typeof update.$set.title === 'number') {
                params.push(JSON.stringify(update.$set.title));
                sets.push(
                  `title = NULL, title_kind = 'number', title_number = $${params.length}::jsonb`,
                );
              } else {
                params.push(update.$set.title);
                sets.push(
                  `title = $${params.length}, title_kind = 'string', title_number = NULL`,
                );
              }
            }
            if (update.$set.version !== undefined) {
              params.push(update.$set.version);
              sets.push(`version = $${params.length}`);
            }
            if (update.$set.content_sha256 !== undefined) {
              params.push(update.$set.content_sha256);
              sets.push(`content_sha256 = $${params.length}`);
            }
            if (update.$set.effective_at !== undefined) {
              if (typeof update.$set.effective_at === 'string') {
                params.push(update.$set.effective_at);
                sets.push(
                  `effective_at = NULL, effective_at_kind = 'string', effective_at_text = $${params.length}`,
                );
              } else if (update.$set.effective_at instanceof Date) {
                params.push(update.$set.effective_at.toISOString());
                sets.push(
                  `effective_at = $${params.length}::timestamptz, effective_at_kind = 'date', effective_at_text = NULL`,
                );
              }
            }
            await pool.query(
              `UPDATE "${schema}".legal_document_revisions
               SET ${sets.join(', ')}
               WHERE id = $1`,
              params,
            );
          }
        },
        indexes: async () => [],
      }),
    };

    async function snapshotAll() {
      const docs = await pool.query<Row>(
        `SELECT * FROM "${schema}".legal_documents ORDER BY id ASC`,
      );
      const revs = await pool.query<Row>(
        `SELECT * FROM "${schema}".legal_document_revisions ORDER BY id ASC`,
      );
      const acts = await pool.query<Row>(
        `SELECT * FROM "${schema}".admin_activity_events ORDER BY id ASC`,
      );
      const users = await pool.query<Row>(
        `SELECT id, id_firebase, email, terms_version_accepted, terms_content_sha256_accepted, terms_accepted_at, created_at, updated_at FROM "${schema}".users ORDER BY id ASC`,
      );
      const accs = await pool.query<Row>(
        `SELECT * FROM "${schema}".terms_acceptances ORDER BY id ASC`,
      );
      const decs = await pool.query<Row>(
        `SELECT * FROM "${schema}".terms_decisions ORDER BY id ASC`,
      );
      const mapRows = (rows: Row[], fn: (r: Row) => Record<string, unknown>) =>
        new Map(rows.map((r) => [String(r.id), toEjson(fn(r)) as Row]));
      return {
        legal_documents: mapRows(docs.rows, (r) => ({
          _id: { $oid: String(r.id) },
          slug: r.slug,
          type: r.type,
          ...(r.singleton_key !== null
            ? { singleton_key: r.singleton_key }
            : {}),
          ...(r.market !== null ? { market: r.market } : {}),
          revision: Number(r.revision ?? 0),
          archived_at: r.archived_at ?? null,
          ...(r.archived_by !== null ? { archived_by: r.archived_by } : {}),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
        legal_document_revisions: mapRows(revs.rows, (r) => ({
          _id: { $oid: String(r.id) },
          slug: r.slug,
          type: r.type,
          title: r.title_kind === 'number' ? Number(r.title_number) : r.title,
          version: r.version,
          effective_at:
            r.effective_at_kind === 'string'
              ? r.effective_at_text
              : r.effective_at,
          markdown: r.markdown,
          content_sha256: r.content_sha256,
          publication_status: r.publication_status,
          revision: Number(r.revision ?? 0),
          navigation: r.navigation,
          ...(r.created_by !== null ? { created_by: r.created_by } : {}),
          ...(r.updated_by !== null ? { updated_by: r.updated_by } : {}),
          ...(r.published_at !== null ? { published_at: r.published_at } : {}),
          ...(r.published_by !== null ? { published_by: r.published_by } : {}),
          ...(r.publish_request_key !== null
            ? { publish_request_key: r.publish_request_key }
            : {}),
          ...(r.publish_payload_hash !== null
            ? { publish_payload_hash: r.publish_payload_hash }
            : {}),
          ...(r.cancelled_at !== null ? { cancelled_at: r.cancelled_at } : {}),
          ...(r.cancelled_by !== null ? { cancelled_by: r.cancelled_by } : {}),
          ...(r.cancellation_reason !== null
            ? { cancellation_reason: r.cancellation_reason }
            : {}),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
        admin_activity_events: mapRows(acts.rows, (r) => ({
          _id: { $oid: String(r.id) },
          actor_type: r.actor_type ?? 'admin',
          actor_id: r.actor_id,
          actor_label: r.actor_label,
          action: r.action,
          entity_type: r.entity_type,
          entity_id: r.entity_id,
          ...(r.summary !== null ? { summary: r.summary } : {}),
          ...(r.metadata !== null ? { metadata: r.metadata } : {}),
          occurred_at: r.occurred_at ?? r.created_at,
        })),
        users: mapRows(users.rows, (r) => ({
          _id: { $oid: String(r.id) },
          id_firebase: r.id_firebase,
          email: r.email,
          terms_version_accepted: r.terms_version_accepted,
          ...(r.terms_content_sha256_accepted !== null
            ? { terms_content_sha256_accepted: r.terms_content_sha256_accepted }
            : {}),
          terms_accepted_at: r.terms_accepted_at,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
        terms_acceptances: mapRows(accs.rows, (r) => ({
          _id: { $oid: String(r.id) },
          user_id: { $oid: String(r.user_id) },
          version: r.version,
          content_sha256: r.content_sha256,
          accepted_at: r.accepted_at,
          source: r.source,
        })),
        terms_decisions: mapRows(decs.rows, (r) => ({
          _id: { $oid: String(r.id) },
          user_id: { $oid: String(r.user_id) },
          version: r.version,
          content_sha256: r.content_sha256,
          decision: r.decision,
          decided_at: r.decided_at,
          source: r.source,
        })),
      };
    }

    function diffTable(
      before: Map<string, Row>,
      after: Map<string, Row>,
      omitInsertedId = false,
    ) {
      const out: Array<{ op: string; row: Row }> = [];
      for (const [k, row] of after) {
        const prev = before.get(k);
        if (!prev) {
          const copy = { ...row };
          if (omitInsertedId) delete copy._id;
          out.push({ op: 'inserted', row: copy });
        } else if (JSON.stringify(prev) !== JSON.stringify(row)) {
          out.push({ op: 'updated', row });
        }
      }
      for (const [k, row] of before) {
        if (!after.has(k)) out.push({ op: 'deleted', row });
      }
      return out;
    }

    async function replay(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      setup?: () => Promise<void>,
    ) {
      seenFiles.add(`${name}.json`);
      if (setup) await setup();
      const before = await snapshotAll();
      logs.begin();
      const rawOut = await run();
      const logsOut = logs.end();
      const after = await snapshotAll();
      const recorded = JSON.parse(
        readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: Record<string, unknown>;
      };
      const normOut = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(normOut);
        if (v && typeof v === 'object') {
          const obj = { ...(v as Row) };
          if (obj.status === 'error') {
            const err = obj.error as { kind?: string } | undefined;
            if (err?.kind === 'store') {
              return { status: 'error', storeError: true };
            }
          }
          if (
            typeof obj.id === 'string' &&
            /^[a-f0-9]{24}$/i.test(obj.id) &&
            !obj.id.startsWith('64b')
          ) {
            obj.id = 'generated_id';
          }
          if (
            obj.headers &&
            typeof obj.headers === 'object' &&
            obj.body &&
            typeof obj.body === 'object' &&
            typeof (obj.body as Row).id === 'string' &&
            /^[a-f0-9]{24}$/i.test(String((obj.body as Row).id)) &&
            !String((obj.body as Row).id).startsWith('64b')
          ) {
            const headers = { ...(obj.headers as Row) };
            delete headers.etag;
            delete headers['content-length'];
            obj.headers = headers;
          }
          for (const [k, inner] of Object.entries(obj)) {
            obj[k] = normOut(inner);
          }
          return obj;
        }
        return v;
      };
      expect(JSON.parse(JSON.stringify(call))).toStrictEqual(recorded.call);
      expect(normOut(JSON.parse(JSON.stringify(rawOut)))).toStrictEqual(
        normOut(recorded.output),
      );
      const normLogs = (v: unknown) =>
        Array.isArray(v)
          ? v.map((e) =>
              e && typeof e === 'object' && 'level' in e
                ? { level: (e as { level: string }).level, storeError: true }
                : e,
            )
          : v;
      expect(normLogs(logsOut)).toStrictEqual(normLogs(recorded.effects.logs));

      const stripDynInsert = (
        live: Array<{ op: string; row: Row }>,
        rec: Array<{ op: string; row: Row }>,
      ) => {
        const clean = (list: Array<{ op: string; row: Row }>) =>
          list.map((c) => {
            if (c.op !== 'inserted') return c;
            const row = { ...c.row };
            delete row._id;
            delete row.__v;
            return { ...c, row };
          });
        return [clean(live), clean(rec)] as const;
      };

      for (const table of [
        'legal_documents',
        'legal_document_revisions',
        'admin_activity_events',
        'users',
        'terms_acceptances',
        'terms_decisions',
      ] as const) {
        const liveDiff = diffTable(
          before[table],
          after[table],
          table === 'terms_acceptances',
        );
        const recList = (recorded.effects[table] ?? []) as Array<{
          op: string;
          row: Row;
        }>;
        const [a, b] = stripDynInsert(liveDiff, recList);
        const alignedA = a.map((c, idx) => {
          const r = b[idx];
          if (!r || c.op !== r.op) return c;
          const row = { ...c.row };
          for (const k of Object.keys(row)) {
            if (!(k in r.row) && (row[k] === null || k === '__v')) {
              delete row[k];
            }
          }
          if (
            typeof row.entity_id === 'string' &&
            /^[a-f0-9]{24}$/i.test(row.entity_id) &&
            !row.entity_id.startsWith('64b')
          ) {
            row.entity_id = 'generated_id';
          }
          return { ...c, row };
        });
        const alignedB = b.map((c) => {
          const row = { ...c.row };
          delete row.__v;
          if (
            typeof row.entity_id === 'string' &&
            /^[a-f0-9]{24}$/i.test(row.entity_id) &&
            !row.entity_id.startsWith('64b')
          ) {
            row.entity_id = 'generated_id';
          }
          return { ...c, row };
        });
        expect(alignedA).toStrictEqual(alignedB);
      }
    }

    beforeAll(async () => {
      for (const [key, fallback] of [
        ['JWT_SECRET', 'recorded-legal-jwt'],
        ['JWT_ADMIN_SECRET', 'recorded-admin-jwt'],
      ] as const) {
        savedEnv.set(key, process.env[key]);
        if (!process.env[key]) {
          process.env[key] = fallback;
        }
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
      pg = await startTestPostgres();
      schema = await pg.createSchema('legalp7');
      pool = pg.newPool(6);
      await applyAllMigrations(pool, schema);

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
        .overrideGuard(AuthAdminGuard)
        .useValue(headerGuard)
        .overrideGuard(FirebaseAuthGuard)
        .useValue(headerGuard)
        .compile();
      app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();

      service = app.get(LegalDocumentService);
      const userRead = app.get(UserReadPort);
      const build = (
        faults: Partial<
          Record<
            | 'legal_documents'
            | 'legal_document_revisions'
            | 'admin_activity_events',
            'down' | 'readonly'
          >
        >,
      ) => {
        const fp = faultPool(faults);
        return new LegalDocumentService(
          new AdminActivityService(
            new PostgresAdminActivityAdapter(fp, schema),
          ),
          userRead,
          new PostgresLegalDocumentsAdapter(fp, schema),
          new PostgresTransactionAdapter(fp as unknown as Pool),
        );
      };
      docsDown = build({ legal_documents: 'down' });
      revsDown = build({ legal_document_revisions: 'down' });
      activityDown = build({ admin_activity_events: 'down' });
      revisionWritesDown = build({ legal_document_revisions: 'readonly' });
    }, 120_000);

    afterAll(async () => {
      try {
        await app?.close().catch(() => undefined);
        await pool?.end().catch(() => undefined);
        await pg?.stop().catch(() => undefined);
      } finally {
        for (const [key, value] of savedEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        savedEnv.clear();
        jest.restoreAllMocks();
        jest.useRealTimers();
      }
      if (app) {
        checkEveryStepReplayed(unreplayed(), RECORDING_DIR, jestRunFilter());
      }
    });

    function arm(_index: number): void {
      jest.setSystemTime(NOW);
    }

    async function clearAll(): Promise<void> {
      await pool.query(
        `TRUNCATE "${schema}".legal_documents, "${schema}".legal_document_revisions, "${schema}".admin_activity_events, "${schema}".users, "${schema}".terms_acceptances, "${schema}".terms_decisions RESTART IDENTITY CASCADE`,
      );
    }

    async function putDocument(row: Row): Promise<void> {
      const idHex =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString()
          : typeof row._id === 'string'
            ? row._id.toLowerCase()
            : new Types.ObjectId().toHexString();
      const hasArchivedAt = Object.prototype.hasOwnProperty.call(
        row,
        'archived_at',
      );
      const archivedAt =
        row.archived_at instanceof Date || typeof row.archived_at === 'string'
          ? row.archived_at instanceof Date
            ? row.archived_at.toISOString()
            : row.archived_at
          : null;
      const archivedAtIsNull =
        hasArchivedAt && row.archived_at === null ? true : null;
      await pool.query(
        `INSERT INTO "${schema}".legal_documents (
          id, slug, type, singleton_key, market, revision,
          archived_at, archived_at_is_null, archived_by,
          created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10::timestamptz, $11::timestamptz)`,
        [
          idHex,
          row.slug,
          row.type,
          row.singleton_key ?? null,
          row.market ?? null,
          row.revision ?? 0,
          archivedAt,
          archivedAtIsNull,
          row.archived_by ?? null,
          ((row.createdAt as Date | undefined) ?? NOW).toISOString(),
          ((row.updatedAt as Date | undefined) ?? NOW).toISOString(),
        ],
      );
    }

    async function putRevision(row: Row): Promise<void> {
      const idHex =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString()
          : typeof row._id === 'string'
            ? row._id.toLowerCase()
            : new Types.ObjectId().toHexString();
      const title = row.title ?? 'Recorded document';
      const isNumTitle = typeof title === 'number';
      const eff = row.effective_at ?? PAST;
      const isStrEff = typeof eff === 'string';
      const pubStatus =
        (row.publication_status as string | undefined) ?? 'published';
      await pool.query(
        `INSERT INTO "${schema}".legal_document_revisions (
          id, slug, type, title, title_kind, title_number,
          version, effective_at, effective_at_kind, effective_at_text,
          markdown, content_sha256, publication_status, revision,
          navigation, created_by, updated_by,
          published_at, published_by, publish_request_key, publish_payload_hash,
          cancelled_at, cancelled_by, cancellation_reason,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6::jsonb,
          $7, $8::timestamptz, $9, $10,
          $11, $12, $13, $14,
          $15::jsonb, $16, $17,
          $18::timestamptz, $19, $20, $21,
          $22::timestamptz, $23, $24,
          $25::timestamptz, $26::timestamptz
        )`,
        [
          idHex,
          row.slug,
          row.type,
          isNumTitle ? null : title,
          isNumTitle ? 'number' : 'string',
          isNumTitle ? JSON.stringify(title) : null,
          row.version,
          isStrEff ? null : (eff as Date).toISOString(),
          isStrEff ? 'string' : 'date',
          isStrEff ? eff : null,
          row.markdown ?? READ_MD,
          row.content_sha256 ?? READ_HASH,
          pubStatus,
          row.revision ?? 0,
          JSON.stringify(row.navigation ?? { ...NAV }),
          row.created_by ?? 'recorder-admin',
          row.updated_by ?? 'recorder-admin',
          row.published_at instanceof Date
            ? row.published_at.toISOString()
            : row.published_at === null
              ? null
              : PAST.toISOString(),
          row.published_by ?? null,
          row.publish_request_key ?? null,
          row.publish_payload_hash ?? null,
          row.cancelled_at instanceof Date
            ? row.cancelled_at.toISOString()
            : null,
          row.cancelled_by ?? null,
          row.cancellation_reason ?? null,
          ((row.createdAt as Date | undefined) ?? PAST).toISOString(),
          ((row.updatedAt as Date | undefined) ?? PAST).toISOString(),
        ],
      );
    }

    async function putUser(
      n: number,
      version: string,
      hash: string | null,
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".users (
          id, id_firebase, email, terms_version_accepted,
          terms_content_sha256_accepted, terms_accepted_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $6::timestamptz, $6::timestamptz)`,
        [
          userId(n).toHexString(),
          `synthetic-firebase-${n}`,
          `member-${n}@example.com`,
          version,
          hash,
          PAST.toISOString(),
        ],
      );
    }

    function step(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      seed?: () => Promise<void>,
      index = 0,
    ): void {
      if (NOT_POSTGRES.has(name)) {
        return;
      }
      it(name, () =>
        replay(name, call, run, async () => {
          arm(index);
          await clearAll();
          jest.setSystemTime(NOW);
          if (seed) await seed();
        }),
      );
    }

    async function http(
      method: 'GET' | 'POST' | 'PATCH',
      url: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) {
      let call = request(app.getHttpServer())[method.toLowerCase() as 'get'](
        url,
      );
      for (const [header, value] of Object.entries(headers ?? {})) {
        call = call.set(header, value);
      }
      const res =
        body === undefined ? await call : await call.send(body as object);
      const json = /\bjson\b/.test(String(res.headers['content-type']));
      return {
        status: res.status,
        headers: Object.fromEntries(
          Object.keys(res.headers)
            .filter((header) => !TRANSPORT_HEADERS.has(header))
            .sort()
            .map((header) => [header, res.headers[header]]),
        ),
        body: json ? JSON.parse(res.text) : res.text,
      };
    }

    async function settle(run: () => Promise<unknown>) {
      try {
        return { status: 'ok' as const, value: await run() };
      } catch (error) {
        return { status: 'error' as const, error: describeFailure(error) };
      }
    }

    function describeFailure(error: unknown): Record<string, unknown> {
      if (
        error &&
        typeof error === 'object' &&
        'getStatus' in error &&
        'getResponse' in error
      ) {
        const httpError = error as {
          name?: string;
          getStatus(): number;
          getResponse(): unknown;
        };
        return {
          kind: 'http',
          name: httpError.name ?? 'HttpException',
          status: httpError.getStatus(),
          response: httpError.getResponse(),
        };
      }
      const err = error as {
        name?: string;
        code?: unknown;
        codeName?: string;
        message?: string;
      };
      return {
        kind: 'store',
        name: err.name ?? 'Error',
        code: err.code ?? null,
        codeName: err.codeName ?? null,
        message: portableText(String(err.message ?? error)),
      };
    }

    step(
      '01-list-public-orders-by-navigation-and-skips-an-archived-document',
      { method: 'GET', path: '/legal-documents' },
      () => http('GET', '/legal-documents'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'z-programme-ph',
          type: 'general',
          market: 'PH',
        });
        await putDocument({
          _id: docId(2),
          slug: 'a-programme-ph',
          type: 'general',
          market: 'PH',
        });
        await putDocument({
          _id: docId(3),
          slug: 'm-programme-ph',
          type: 'general',
          market: 'PH',
        });
        await putDocument({
          _id: docId(4),
          slug: 'archived-programme-ph',
          type: 'general',
          market: 'PH',
          archived_at: PAST,
        });
        await putDocument({
          _id: docId(5),
          slug: 'missing-archive-field',
          type: 'general',
        });
        for (const [id, slug, order] of [
          [1, 'z-programme-ph', 1],
          [2, 'a-programme-ph', 2],
          [3, 'm-programme-ph', 2],
          [4, 'archived-programme-ph', 0],
          [5, 'missing-archive-field', 3],
        ] as const) {
          await putRevision({
            _id: revisionId(id),
            slug,
            type: 'general',
            version: '9.9',
            navigation: { ...NAV, order },
          });
        }
        await putRevision({
          _id: revisionId(6),
          slug: 'z-programme-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'draft',
          effective_at: FUTURE,
        });
      },
    );

    step(
      '02-list-public-when-nothing-is-stored',
      { method: 'GET', path: '/legal-documents' },
      () => http('GET', '/legal-documents'),
    );

    step(
      '03-get-version-returns-the-public-row',
      { method: 'GET', path: '/legal-documents/terms-of-service/versions/9.9' },
      () => http('GET', '/legal-documents/terms-of-service/versions/9.9'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'other-programme',
          type: 'general',
          version: '9.9',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
      },
    );

    step(
      '04-get-version-missing',
      { method: 'GET', path: '/legal-documents/terms-of-service/versions/8.8' },
      () => http('GET', '/legal-documents/terms-of-service/versions/8.8'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'other-programme',
          type: 'general',
          version: '8.8',
        });
      },
    );

    step(
      '05-get-version-draft-is-not-public',
      { method: 'GET', path: '/legal-documents/terms-of-service/versions/1.0' },
      () => http('GET', '/legal-documents/terms-of-service/versions/1.0'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '1.0',
          publication_status: 'draft',
        });
      },
    );

    step(
      '06-get-version-future-effective-is-not-current',
      { method: 'GET', path: '/legal-documents/terms-of-service/versions/8.0' },
      () => http('GET', '/legal-documents/terms-of-service/versions/8.0'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '8.0',
          effective_at: FUTURE,
          publication_status: 'scheduled',
        });
      },
    );

    step(
      '07-get-version-cancelled-is-not-public',
      { method: 'GET', path: '/legal-documents/terms-of-service/versions/7.0' },
      () => http('GET', '/legal-documents/terms-of-service/versions/7.0'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '7.0',
          publication_status: 'cancelled',
        });
      },
    );

    step(
      '08-get-version-unknown-slug',
      {
        method: 'GET',
        path: '/legal-documents/missing-programme/versions/9.9',
      },
      () => http('GET', '/legal-documents/missing-programme/versions/9.9'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
      },
    );

    step(
      '09-get-version-invalid-slug',
      { method: 'GET', path: '/legal-documents/Bad_Slug/versions/9.9' },
      () => http('GET', '/legal-documents/Bad_Slug/versions/9.9'),
    );

    step(
      '10-get-version-invalid-version',
      {
        method: 'GET',
        path: '/legal-documents/terms-of-service/versions/next',
      },
      () => http('GET', '/legal-documents/terms-of-service/versions/next'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
      },
    );

    step(
      '11-get-version-archived-definition',
      { method: 'GET', path: '/legal-documents/terms-of-service/versions/9.9' },
      () => http('GET', '/legal-documents/terms-of-service/versions/9.9'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
          archived_at: PAST,
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
      },
    );

    step(
      '12-admin-list-sorts-slug-then-created-at',
      { method: 'GET', path: '/admin/legal-documents' },
      () => http('GET', '/admin/legal-documents', undefined, HQ),
      async () => {
        await putDocument({
          _id: docId(3),
          slug: 'z-programme-ph',
          type: 'general',
          market: 'PH',
        });
        await putDocument({
          _id: docId(1),
          slug: 'a-programme-ph',
          type: 'general',
          market: 'PH',
        });
        await putDocument({
          _id: docId(2),
          slug: 'm-programme-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'a-programme-ph',
          type: 'general',
          version: '1.0',
          createdAt: EARLIER_CREATED,
          updatedAt: EARLIER_CREATED,
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'a-programme-ph',
          type: 'general',
          version: '2.0',
          createdAt: LATER_CREATED,
          updatedAt: LATER_CREATED,
        });
        await putRevision({
          _id: revisionId(3),
          slug: 'z-programme-ph',
          type: 'general',
          version: '1.0',
          createdAt: NOW,
          updatedAt: NOW,
        });
      },
    );

    step(
      '13-admin-list-refuses-a-viewer',
      { method: 'GET', path: '/admin/legal-documents' },
      () => http('GET', '/admin/legal-documents', undefined, VIEWER),
    );

    step(
      '14-create-without-a-subject-is-unauthorized',
      { method: 'POST', path: '/admin/legal-documents' },
      () =>
        http(
          'POST',
          '/admin/legal-documents',
          createBody('programme-notes-ph', 'general', '1.0'),
          {
            'x-recorded-role': 'superadmin',
            'x-recorded-username': 'recorder@gogocash.co',
            'x-recorded-scope': JSON.stringify({ kind: 'hq' }),
          },
        ),
    );

    step(
      '15-readiness-ready-ignores-a-variant-and-a-general-row',
      { method: 'GET', path: '/legal-documents/readiness' },
      () => http('GET', '/legal-documents/readiness'),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
          markdown: 'terms body that readiness does not return',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.9',
        });
        await putRevision({
          _id: revisionId(3),
          slug: 'terms-of-service-ph',
          type: 'terms_of_service',
          version: '1.0',
          effective_at: FUTURE,
        });
        await putRevision({
          _id: revisionId(4),
          slug: 'programme-notes',
          type: 'general',
          version: '1.0',
        });
      },
    );

    step(
      '16-readiness-terms-missing',
      { method: 'GET', path: '/legal-documents/readiness' },
      () => http('GET', '/legal-documents/readiness'),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.9',
        });
      },
    );

    step(
      '17-readiness-terms-not-published',
      { method: 'GET', path: '/legal-documents/readiness' },
      () => http('GET', '/legal-documents/readiness'),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
          publication_status: 'draft',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.9',
        });
      },
    );

    step(
      '18-readiness-terms-not-yet-effective',
      { method: 'GET', path: '/legal-documents/readiness' },
      () => http('GET', '/legal-documents/readiness'),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
          effective_at: FUTURE,
          publication_status: 'scheduled',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.9',
        });
      },
    );

    step(
      '19-readiness-terms-baseline-hash-drift',
      { method: 'GET', path: '/legal-documents/readiness' },
      () => http('GET', '/legal-documents/readiness'),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '2.2',
          content_sha256: 'ab'.repeat(32),
          effective_at: EARLIER,
        });
        await putRevision({
          _id: revisionId(3),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.9',
        });
      },
    );

    step(
      '20-readiness-privacy-missing',
      { method: 'GET', path: '/legal-documents/readiness' },
      () => http('GET', '/legal-documents/readiness'),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
      },
    );

    step(
      '21-readiness-privacy-baseline-hash-drift',
      { method: 'GET', path: '/legal-documents/readiness' },
      () => http('GET', '/legal-documents/readiness'),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.9',
        });
        await putRevision({
          _id: revisionId(3),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '3.1',
          content_sha256: 'cd'.repeat(32),
          effective_at: EARLIER,
        });
      },
    );

    step(
      '22-current-terms-picks-the-latest-base-and-skips-decoys',
      { call: 'currentTermsTarget' },
      () => settle(() => service.currentTermsTarget(NOW)),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '8.0',
          effective_at: EARLIER,
        });
        await putRevision({
          _id: revisionId(20),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.1',
          effective_at: PAST,
        });
        await putRevision({
          _id: revisionId(10),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.0',
          effective_at: PAST,
        });
        await putRevision({
          _id: revisionId(3),
          slug: 'terms-of-service-ph',
          type: 'terms_of_service',
          version: '9.8',
          effective_at: FUTURE,
        });
        await putRevision({
          _id: revisionId(4),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.7',
          effective_at: FUTURE,
        });
        await putRevision({
          _id: revisionId(5),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '0.1',
          publication_status: 'draft',
          effective_at: FUTURE,
        });
        await putRevision({
          _id: revisionId(6),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '8.8',
          publication_status: 'scheduled',
          effective_at: FUTURE,
        });
      },
    );

    step(
      '23-current-terms-missing',
      { call: 'currentTermsTarget' },
      () => settle(() => service.currentTermsTarget(NOW)),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.9',
        });
      },
    );

    step(
      '24-registration-accepts-the-current-terms',
      { call: 'registrationTermsAcceptance' },
      () =>
        settle(() =>
          service.registrationTermsAcceptance({
            terms_version: '9.9',
            terms_content_sha256: READ_HASH,
          }),
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
      },
    );

    step(
      '25-registration-refuses-a-stale-hash',
      { call: 'registrationTermsAcceptance' },
      () =>
        settle(() =>
          service.registrationTermsAcceptance({
            terms_version: '9.9',
            terms_content_sha256: 'ab'.repeat(32),
          }),
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
      },
    );

    step(
      '26-registration-refuses-when-both-fields-are-missing-and-the-version-is-not-2-2',
      { call: 'registrationTermsAcceptance' },
      () => settle(() => service.registrationTermsAcceptance({})),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
      },
    );

    step(
      '27-registration-accepts-a-legacy-2-2-with-both-fields-missing',
      { call: 'registrationTermsAcceptance' },
      () => settle(() => service.registrationTermsAcceptance({})),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '2.2',
        });
      },
    );

    step(
      '28-acceptance-status-is-the-caller-not-the-other-member',
      { method: 'GET', path: '/legal-documents/terms/acceptance-status' },
      () =>
        http(
          'GET',
          '/legal-documents/terms/acceptance-status',
          undefined,
          MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putUser(1, '9.9', READ_HASH);
        await putUser(2, '1.0', 'cd'.repeat(32));
      },
    );

    step(
      '29-acceptance-status-required-when-the-hash-differs',
      { method: 'GET', path: '/legal-documents/terms/acceptance-status' },
      () =>
        http(
          'GET',
          '/legal-documents/terms/acceptance-status',
          undefined,
          MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putUser(1, '8.0', 'ab'.repeat(32));
        await putUser(2, '9.9', READ_HASH);
      },
    );

    step(
      '30-acceptance-status-grandfathers-2-2-without-a-hash',
      { method: 'GET', path: '/legal-documents/terms/acceptance-status' },
      () =>
        http(
          'GET',
          '/legal-documents/terms/acceptance-status',
          undefined,
          MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '2.2',
        });
        await putUser(1, '2.2', null);
        await putUser(2, '9.9', READ_HASH);
      },
    );

    step(
      '31-acceptance-status-missing-member',
      { method: 'GET', path: '/legal-documents/terms/acceptance-status' },
      () =>
        http(
          'GET',
          '/legal-documents/terms/acceptance-status',
          undefined,
          MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putUser(2, '9.9', READ_HASH);
      },
    );

    step(
      '32-acceptance-status-invalid-member-id',
      { method: 'GET', path: '/legal-documents/terms/acceptance-status' },
      () =>
        http('GET', '/legal-documents/terms/acceptance-status', undefined, {
          'x-recorded-member': 'not-an-object-id',
        }),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
      },
    );

    step(
      '33-create-a-philippine-general-document',
      { method: 'POST', path: '/admin/legal-documents' },
      () =>
        http(
          'POST',
          '/admin/legal-documents',
          createBody('programme-notes-ph', 'general', '1.0'),
          HQ,
        ),
      undefined,
      10,
    );

    step(
      '34-create-refuses-an-empty-body',
      { method: 'POST', path: '/admin/legal-documents' },
      () => http('POST', '/admin/legal-documents', {}, HQ),
    );

    step(
      '35-create-refuses-a-viewer',
      { method: 'POST', path: '/admin/legal-documents' },
      () =>
        http(
          'POST',
          '/admin/legal-documents',
          createBody('programme-notes-ph', 'general', '1.0'),
          VIEWER,
        ),
    );

    step(
      '36-create-refuses-a-country-team',
      { method: 'POST', path: '/admin/legal-documents' },
      () =>
        http(
          'POST',
          '/admin/legal-documents',
          createBody('programme-notes-ph', 'general', '1.0'),
          COUNTRY,
        ),
    );

    step(
      '37-create-refuses-an-empty-region',
      { method: 'POST', path: '/admin/legal-documents' },
      () =>
        http(
          'POST',
          '/admin/legal-documents',
          createBody('programme-notes-ph', 'general', '1.0'),
          EMPTY_REGION,
        ),
    );

    step(
      '38-create-refuses-a-thai-variant-slug',
      { method: 'POST', path: '/admin/legal-documents' },
      () =>
        http(
          'POST',
          '/admin/legal-documents',
          createBody('programme-notes-th', 'general', '1.0'),
          HQ,
        ),
    );

    step(
      '39-create-refuses-base-markdown-without-thai',
      { method: 'POST', path: '/admin/legal-documents' },
      () =>
        http(
          'POST',
          '/admin/legal-documents',
          createBody(
            'programme-notes',
            'general',
            '1.0',
            PAST.toISOString(),
            'English only',
          ),
          HQ,
        ),
    );

    step(
      '40-create-refuses-a-duplicate-slug',
      { method: 'POST', path: '/admin/legal-documents' },
      async () => {
        return {
          first: await http(
            'POST',
            '/admin/legal-documents',
            createBody('programme-notes-ph', 'general', '1.0'),
            HQ,
          ),
          second: await http(
            'POST',
            '/admin/legal-documents',
            createBody('programme-notes-ph', 'general', '1.1'),
            HQ,
          ),
        };
      },
      undefined,
      20,
    );

    step(
      '41-create-terms-variant-then-a-second-terms-variant-hits-the-singleton-index',
      { method: 'POST', path: '/admin/legal-documents' },
      async () => ({
        first: await http(
          'POST',
          '/admin/legal-documents',
          createBody('terms-of-service-ph', 'terms_of_service', '1.0'),
          HQ,
        ),
        second: await http(
          'POST',
          '/admin/legal-documents',
          createBody('terms-ph', 'terms_of_service', '1.1'),
          HQ,
        ),
      }),
      undefined,
      30,
    );

    step(
      '42-create-refuses-markdown-constructs',
      { method: 'POST', path: '/admin/legal-documents' },
      async () => {
        const bad = async (markdown: string) =>
          http(
            'POST',
            '/admin/legal-documents',
            createBody(
              'programme-notes-ph',
              'general',
              '1.0',
              PAST.toISOString(),
              markdown,
            ),
            HQ,
          );
        return {
          empty: await bad('   '),
          control: await bad(`hello\u0001 ${phMarkdown('general', '1.0')}`),
          html: await bad(`${phMarkdown('general', '1.0')}\n\n<div>no</div>`),
          image: await bad(
            `${phMarkdown('general', '1.0')}\n\n![x](https://example.com/a.png)`,
          ),
          heading: await bad(`${phMarkdown('general', '1.0')}\n\n#### No`),
          quote: await bad(`${phMarkdown('general', '1.0')}\n\n> quoted`),
          fence: await bad(
            `${phMarkdown('general', '1.0')}\n\n\`\`\`\ncode\n\`\`\``,
          ),
          strike: await bad(`${phMarkdown('general', '1.0')}\n\n~~gone~~`),
          checkbox: await bad(`${phMarkdown('general', '1.0')}\n\n- [ ] item`),
          star: await bad(`${phMarkdown('general', '1.0')}\n\n* item`),
          credentialLink: await bad(
            `${phMarkdown('general', '1.0')}\n\n[site](https://user:pass@example.com/a)`,
          ),
          badProtocol: await bad(
            `${phMarkdown('general', '1.0')}\n\n[site](javascript:alert(1))`,
          ),
          parity: await bad(
            '# Programme notes\n\nSynthetic English paragraph for a recorded legal document.',
          ),
          oversized: await bad(`${'x'.repeat(150 * 1024 + 1)}`),
        };
      },
    );

    step(
      '43-base-singleton-index-refuses-a-second-base-terms-row',
      { call: 'documentModel.create singleton' },
      () =>
        settle(async () => {
          const row = {
            slug: 'terms-of-service',
            type: 'terms_of_service',
            singleton_key: 'terms_of_service',
            revision: 0,
            archived_at: null,
          };
          await documentModel.create(row);
          await documentModel.create({
            ...row,
            slug: 'terms-of-service-base-2',
          });
        }),
      undefined,
      40,
    );

    step(
      '44-create-document-store-down',
      { call: 'createDocument documents down' },
      () =>
        settle(() =>
          docsDown.createDocument(
            createBody('programme-notes-ph', 'general', '1.0') as never,
            {
              id: 'recorder-admin',
              label: 'recorder@gogocash.co',
            },
          ),
        ),
      undefined,
      50,
    );

    step(
      '45-create-revision-store-down-rolls-the-document-back',
      { call: 'createDocument revisions down' },
      () =>
        settle(() =>
          revsDown.createDocument(
            createBody('programme-notes-ph', 'general', '1.0') as never,
            {
              id: 'recorder-admin',
              label: 'recorder@gogocash.co',
            },
          ),
        ),
      undefined,
      60,
    );

    step(
      '46-create-activity-store-down-rolls-both-writes-back',
      { call: 'createDocument activity down' },
      () =>
        settle(() =>
          activityDown.createDocument(
            createBody('programme-notes-ph', 'general', '1.0') as never,
            {
              id: 'recorder-admin',
              label: 'recorder@gogocash.co',
            },
          ),
        ),
      undefined,
      70,
    );

    step(
      '47-create-next-draft-from-the-latest-public-source',
      {
        method: 'POST',
        path: '/admin/legal-documents/programme-notes-ph/drafts',
      },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/drafts',
          { version: '2.0', effectiveAt: FUTURE.toISOString() },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          effective_at: EARLIER,
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.2',
          effective_at: PAST,
          markdown: phMarkdown('general', '1.2'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.2')),
        });
        await putRevision({
          _id: revisionId(3),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.5',
          effective_at: PAST,
          markdown: phMarkdown('general', '1.5'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.5')),
        });
        await putRevision({
          _id: revisionId(9),
          slug: 'other-programme-ph',
          type: 'general',
          version: '9.0',
          effective_at: FUTURE,
        });
      },
      80,
    );

    step(
      '48-create-next-draft-without-a-public-source',
      {
        method: 'POST',
        path: '/admin/legal-documents/programme-notes-ph/drafts',
      },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/drafts',
          { version: '2.0', effectiveAt: FUTURE.toISOString() },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'draft',
        });
      },
    );

    step(
      '49-create-next-draft-archived-definition',
      {
        method: 'POST',
        path: '/admin/legal-documents/programme-notes-ph/drafts',
      },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/drafts',
          { version: '2.0', effectiveAt: FUTURE.toISOString() },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
          archived_at: PAST,
        });
      },
    );

    step(
      '50-create-next-draft-second-draft-conflicts',
      {
        method: 'POST',
        path: '/admin/legal-documents/programme-notes-ph/drafts',
      },
      async () => {
        const body = { version: '2.0', effectiveAt: FUTURE.toISOString() };
        return {
          first: await http(
            'POST',
            '/admin/legal-documents/programme-notes-ph/drafts',
            body,
            HQ,
          ),
          second: await http(
            'POST',
            '/admin/legal-documents/programme-notes-ph/drafts',
            { version: '2.1', effectiveAt: FUTURE.toISOString() },
            HQ,
          ),
        };
      },
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
        });
      },
      90,
    );

    step(
      '51-create-next-draft-duplicate-version',
      {
        method: 'POST',
        path: '/admin/legal-documents/programme-notes-ph/drafts',
      },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/drafts',
          { version: '1.0', effectiveAt: FUTURE.toISOString() },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
        });
      },
    );

    step(
      '52-create-next-draft-invalid-version',
      {
        method: 'POST',
        path: '/admin/legal-documents/programme-notes-ph/drafts',
      },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/drafts',
          { version: 'next', effectiveAt: FUTURE.toISOString() },
          HQ,
        ),
    );

    step(
      '53-update-draft',
      {
        method: 'PATCH',
        path: '/admin/legal-documents/programme-notes-ph/drafts/',
      },
      () =>
        http(
          'PATCH',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}`,
          {
            expectedRevision: 0,
            title: 'Updated title',
            markdown: phMarkdown('general', '1.0'),
          },
          HQ,
        ),
      () => seedDraft(),
      100,
    );

    step('54-update-draft-invalid-id', { method: 'PATCH' }, () =>
      http(
        'PATCH',
        '/admin/legal-documents/programme-notes-ph/drafts/not-an-id',
        { expectedRevision: 0, title: 'Updated title' },
        HQ,
      ),
    );

    step(
      '55-update-draft-stale-revision',
      { method: 'PATCH' },
      () =>
        http(
          'PATCH',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}`,
          { expectedRevision: 5, title: 'Updated title' },
          HQ,
        ),
      () => seedDraft(),
    );

    step(
      '56-update-draft-not-a-draft',
      { method: 'PATCH' },
      () =>
        http(
          'PATCH',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}`,
          { expectedRevision: 0, title: 'Updated title' },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'published',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'other-programme-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'draft',
        });
      },
    );

    step(
      '57-update-draft-wrong-slug',
      { method: 'PATCH' },
      () =>
        http(
          'PATCH',
          `/admin/legal-documents/other-programme-ph/drafts/${revisionId(1).toHexString()}`,
          { expectedRevision: 0, title: 'Updated title' },
          HQ,
        ),
      () => seedDraft(),
    );

    step(
      '58-update-draft-bad-markdown-rolls-back',
      { method: 'PATCH' },
      () =>
        http(
          'PATCH',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}`,
          { expectedRevision: 0, markdown: 'English only' },
          HQ,
        ),
      () => seedDraft(),
    );

    step(
      '59-update-draft-write-refused',
      { call: 'updateDraft write refused' },
      () =>
        settle(() =>
          revisionWritesDown.updateDraft(
            'programme-notes-ph',
            revisionId(1).toHexString(),
            { expectedRevision: 0, title: 'Updated title' } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      () => seedDraft(),
    );

    step(
      '60-update-draft-activity-down-rolls-back',
      { call: 'updateDraft activity down' },
      () =>
        settle(() =>
          activityDown.updateDraft(
            'programme-notes-ph',
            revisionId(1).toHexString(),
            { expectedRevision: 0, title: 'Updated title' } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      () => seedDraft(),
    );

    step(
      '61-publish-an-effective-draft',
      { method: 'POST', path: 'publish' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-1' },
          HQ,
        ),
      () => seedDraft(),
      110,
    );

    step(
      '62-publish-schedules-a-future-draft',
      { method: 'POST', path: 'publish future' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-future' },
          HQ,
        ),
      async () => {
        await seedDraft(FUTURE);
      },
      120,
    );

    step(
      '63-publish-invalid-id',
      { method: 'POST', path: 'publish bad id' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/drafts/not-an-id/publish',
          { expectedRevision: 0, requestKey: 'publish-key-1' },
          HQ,
        ),
    );

    step(
      '64-publish-missing-draft',
      { method: 'POST', path: 'publish missing' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(9).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-1' },
          HQ,
        ),
      () => seedDraft(),
    );

    step(
      '65-publish-not-a-draft',
      { method: 'POST', path: 'publish not draft' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'other-key' },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
          publish_request_key: 'publish-key-1',
          publish_payload_hash: 'ab'.repeat(32),
        });
      },
    );

    step(
      '66-publish-same-key-again-returns-the-row',
      { method: 'POST', path: 'publish idempotent' },
      async () => {
        const url = `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`;
        const first = await http(
          'POST',
          url,
          { expectedRevision: 0, requestKey: 'publish-key-1' },
          HQ,
        );
        const second = await http(
          'POST',
          url,
          { expectedRevision: 0, requestKey: '  publish-key-1  ' },
          HQ,
        );
        return { first, second };
      },
      () => seedDraft(),
      130,
    );

    step(
      '67-publish-stale-revision',
      { method: 'POST', path: 'publish stale' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 4, requestKey: 'publish-key-1' },
          HQ,
        ),
      () => seedDraft(),
    );

    step(
      '68-publish-bad-snapshot',
      { method: 'POST', path: 'publish bad snapshot' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/terms-of-service/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-1' },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '1.0',
          publication_status: 'draft',
          markdown: 'English only',
          content_sha256: legalContentSha256('English only'),
        });
      },
    );

    step(
      '69-publish-reused-request-key',
      { method: 'POST', path: 'publish reused key' },
      async () => {
        const key = { expectedRevision: 0, requestKey: 'shared-key' };
        return {
          first: await http(
            'POST',
            `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
            key,
            HQ,
          ),
          second: await http(
            'POST',
            `/admin/legal-documents/other-programme-ph/drafts/${revisionId(2).toHexString()}/publish`,
            key,
            HQ,
          ),
        };
      },
      async () => {
        await seedDraft();
        await putDocument({
          _id: docId(2),
          slug: 'other-programme-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'other-programme-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'draft',
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
        });
      },
      140,
    );

    step(
      '70-publish-refuses-support',
      { method: 'POST', path: 'publish support' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-1' },
          SUPPORT,
        ),
      () => seedDraft(),
    );

    step(
      '71-publish-write-refused',
      { call: 'publishDraft write refused' },
      () =>
        settle(() =>
          revisionWritesDown.publishDraft(
            'programme-notes-ph',
            revisionId(1).toHexString(),
            { expectedRevision: 0, requestKey: 'publish-key-1' } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      () => seedDraft(),
    );

    step(
      '72-publish-activity-down-rolls-back',
      { call: 'publishDraft activity down' },
      () =>
        settle(() =>
          activityDown.publishDraft(
            'programme-notes-ph',
            revisionId(1).toHexString(),
            { expectedRevision: 0, requestKey: 'publish-key-1' } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      () => seedDraft(),
    );

    step(
      '73-cancel-a-scheduled-version',
      { method: 'POST', path: 'cancel' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/versions/1.0/cancel',
          { expectedRevision: 0, reason: 'Recorded cancellation' },
          HQ,
        ),
      () => seedScheduled(),
      150,
    );

    step(
      '74-cancel-already-effective',
      { method: 'POST', path: 'cancel past' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/versions/1.0/cancel',
          { expectedRevision: 0, reason: 'Recorded cancellation' },
          HQ,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'scheduled',
          effective_at: PAST,
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '2.0',
          publication_status: 'scheduled',
          effective_at: FUTURE,
        });
      },
    );

    step(
      '75-cancel-not-scheduled',
      { method: 'POST', path: 'cancel published' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/versions/1.0/cancel',
          { expectedRevision: 0, reason: 'Recorded cancellation' },
          HQ,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'published',
          effective_at: FUTURE,
        });
      },
    );

    step(
      '76-cancel-stale-revision',
      { method: 'POST', path: 'cancel stale' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/versions/1.0/cancel',
          { expectedRevision: 3, reason: 'Recorded cancellation' },
          HQ,
        ),
      () => seedScheduled(),
    );

    step(
      '77-cancel-refuses-support',
      { method: 'POST', path: 'cancel support' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/versions/1.0/cancel',
          { expectedRevision: 0, reason: 'Recorded cancellation' },
          SUPPORT,
        ),
    );

    step(
      '78-cancel-write-refused',
      { call: 'cancelScheduled write refused' },
      () =>
        settle(() =>
          revisionWritesDown.cancelScheduled(
            'programme-notes-ph',
            '1.0',
            { expectedRevision: 0, reason: 'Recorded cancellation' } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      () => seedScheduled(),
    );

    step(
      '79-cancel-activity-down-rolls-back',
      { call: 'cancelScheduled activity down' },
      () =>
        settle(() =>
          activityDown.cancelScheduled(
            'programme-notes-ph',
            '1.0',
            { expectedRevision: 0, reason: 'Recorded cancellation' } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      () => seedScheduled(),
    );

    step(
      '80-archive-a-general-document',
      { method: 'POST', path: 'archive' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/archive',
          { expectedRevision: 0, reason: 'Recorded archive' },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putDocument({
          _id: docId(2),
          slug: 'other-programme-ph',
          type: 'general',
          market: 'PH',
          revision: 0,
        });
      },
      160,
    );

    step(
      '81-archive-refuses-terms',
      { method: 'POST', path: 'archive terms' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/terms-of-service/archive',
          { expectedRevision: 0, reason: 'Recorded archive' },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
      },
    );

    step(
      '82-archive-already-archived',
      { method: 'POST', path: 'archive again' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/archive',
          { expectedRevision: 1, reason: 'Recorded archive' },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
          archived_at: PAST,
          revision: 1,
        });
      },
    );

    step(
      '83-archive-stale-revision',
      { method: 'POST', path: 'archive stale' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/archive',
          { expectedRevision: 4, reason: 'Recorded archive' },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
      },
    );

    step(
      '84-archive-missing',
      { method: 'POST', path: 'archive missing' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/missing-programme-ph/archive',
          { expectedRevision: 0, reason: 'Recorded archive' },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
      },
    );

    step(
      '85-archive-refuses-support',
      { method: 'POST', path: 'archive support' },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/archive',
          { expectedRevision: 0, reason: 'Recorded archive' },
          SUPPORT,
        ),
    );

    step(
      '86-archive-store-down',
      { call: 'archiveDocument store down' },
      () =>
        settle(() =>
          docsDown.archiveDocument(
            'programme-notes-ph',
            { expectedRevision: 0, reason: 'Recorded archive' } as never,
            {
              id: 'recorder-admin',
              label: 'recorder@gogocash.co',
            },
          ),
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
      },
    );

    step(
      '87-archive-activity-down-rolls-back',
      { call: 'archiveDocument activity down' },
      () =>
        settle(() =>
          activityDown.archiveDocument(
            'programme-notes-ph',
            { expectedRevision: 0, reason: 'Recorded archive' } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
      },
    );

    step('88-list-store-down', { call: 'listPublic store down' }, () =>
      settle(() => docsDown.listPublic(NOW)),
    );

    step(
      '89-get-version-revision-store-down',
      { call: 'getVersion store down' },
      () => settle(() => revsDown.getVersion('terms-of-service', '9.9', NOW)),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
        });
      },
    );

    step(
      '90-admin-list-store-down',
      { call: 'getAdminDocuments store down' },
      () => settle(() => docsDown.getAdminDocuments()),
    );

    step(
      '91-readiness-store-down',
      { call: 'availabilityReadiness store down' },
      () => settle(() => revsDown.availabilityReadiness(NOW)),
    );

    step(
      '92-current-terms-store-down',
      { call: 'currentTermsTarget store down' },
      () => settle(() => revsDown.currentTermsTarget(NOW)),
    );

    step(
      '93-accept-terms-writes-the-caller-and-leaves-the-other-member',
      { method: 'POST', path: '/legal-documents/terms/acceptances' },
      () =>
        http(
          'POST',
          '/legal-documents/terms/acceptances',
          { version: '9.9', contentSha256: READ_HASH },
          MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putUser(1, '1.0', 'ab'.repeat(32));
        await putUser(2, '1.0', 'ab'.repeat(32));
        await connection.collection(ACCEPTANCES).insertOne({
          _id: oid('64b4', 2),
          user_id: userId(2),
          version: '9.9',
          content_sha256: READ_HASH,
          accepted_at: EARLIER,
          source: 'registration',
        });
        await connection.collection(DECISIONS).insertOne({
          _id: oid('64b5', 2),
          user_id: userId(2),
          version: '9.9',
          content_sha256: READ_HASH,
          decision: 'not_now',
          decided_at: EARLIER,
          source: 'reauthentication_notice',
        });
      },
      170,
    );

    step(
      '94-accept-terms-missing-member',
      { method: 'POST', path: '/legal-documents/terms/acceptances' },
      () =>
        http(
          'POST',
          '/legal-documents/terms/acceptances',
          { version: '9.9', contentSha256: READ_HASH },
          MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putUser(2, '9.9', READ_HASH);
      },
    );

    step(
      '95-accept-terms-stale-version',
      { method: 'POST', path: '/legal-documents/terms/acceptances' },
      () =>
        http(
          'POST',
          '/legal-documents/terms/acceptances',
          { version: '1.0', contentSha256: READ_HASH },
          MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putUser(1, '1.0', 'ab'.repeat(32));
        await putUser(2, '9.9', READ_HASH);
      },
    );

    step(
      '96-decline-terms-records-the-caller-and-leaves-the-other-member',
      { method: 'POST', path: '/legal-documents/terms/declines' },
      () =>
        http(
          'POST',
          '/legal-documents/terms/declines',
          { version: '9.9', contentSha256: READ_HASH },
          MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putUser(1, '1.0', 'ab'.repeat(32));
        await putUser(2, '9.9', READ_HASH);
        await connection.collection(DECISIONS).insertOne({
          _id: oid('64b5', 2),
          user_id: userId(2),
          version: '9.9',
          content_sha256: READ_HASH,
          decision: 'accepted',
          decided_at: EARLIER,
          source: 'reauthentication_notice',
        });
      },
      180,
    );

    step(
      '97-decline-terms-missing-member',
      { method: 'POST', path: '/legal-documents/terms/declines' },
      () =>
        http(
          'POST',
          '/legal-documents/terms/declines',
          { version: '9.9', contentSha256: READ_HASH },
          OTHER_MEMBER,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
        });
        await putUser(1, '9.9', READ_HASH);
      },
    );

    step(
      '98-decision-rate-limit',
      { method: 'POST', path: '/legal-documents/terms/declines' },
      async () => {
        const principal = {
          'x-recorded-member': userId(9).toHexString(),
        };
        const statuses: number[] = [];
        for (let n = 0; n < 31; n += 1) {
          const res = await http(
            'POST',
            '/legal-documents/terms/declines',
            {},
            principal,
          );
          statuses.push(res.status);
        }
        return statuses;
      },
    );

    step(
      '100-create-hits-the-editable-draft-index',
      { method: 'POST', path: '/admin/legal-documents' },
      () =>
        http(
          'POST',
          '/admin/legal-documents',
          createBody('programme-notes-ph', 'general', '1.0'),
          HQ,
        ),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '0.1',
          publication_status: 'draft',
          markdown: phMarkdown('general', '0.1'),
          content_sha256: legalContentSha256(phMarkdown('general', '0.1')),
        });
      },
      190,
    );

    step(
      '101-update-draft-version-date-and-navigation',
      { method: 'PATCH' },
      () =>
        http(
          'PATCH',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}`,
          {
            expectedRevision: 0,
            version: '1.1',
            effectiveAt: FUTURE.toISOString(),
            markdown: phMarkdown('general', '1.1'),
            navigation: {
              profile: false,
              footer: true,
              labelEn: 'Updated notes',
              labelTh: 'Mga Tala',
              order: 4,
            },
          },
          HQ,
        ),
      () => seedDraft(),
      200,
    );

    step(
      '102-publish-refuses-a-blank-title',
      { method: 'POST', path: 'publish blank title' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-blank' },
          HQ,
        ),
      async () => {
        await seedDraft();
        await connection
          .collection(REVISIONS)
          .updateOne({ _id: revisionId(1) }, { $set: { title: '   ' } });
      },
    );

    step(
      '103-publish-refuses-a-bad-effective-date',
      { method: 'POST', path: 'publish bad date' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-date' },
          HQ,
        ),
      async () => {
        await seedDraft();
        await connection
          .collection(REVISIONS)
          .updateOne(
            { _id: revisionId(1) },
            { $set: { effective_at: 'not-a-date' } },
          );
      },
    );

    step(
      '104-publish-refuses-a-hash-mismatch',
      { method: 'POST', path: 'publish hash' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-hash' },
          HQ,
        ),
      async () => {
        await seedDraft();
        await connection
          .collection(REVISIONS)
          .updateOne(
            { _id: revisionId(1) },
            { $set: { content_sha256: 'ab'.repeat(32) } },
          );
      },
    );

    step(
      '105-publish-refuses-bad-navigation',
      { method: 'POST', path: 'publish navigation' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-nav' },
          HQ,
        ),
      async () => {
        await seedDraft();
        await connection
          .collection(REVISIONS)
          .updateOne(
            { _id: revisionId(1) },
            { $set: { 'navigation.label_en': '' } },
          );
      },
    );

    step(
      '106-create-refuses-heading-and-link-gates',
      { method: 'POST', path: '/admin/legal-documents' },
      async () => {
        const bad = async (
          type: 'general' | 'terms_of_service' | 'privacy_notice',
          slug: string,
          markdown: string,
        ) =>
          http(
            'POST',
            '/admin/legal-documents',
            createBody(slug, type, '1.0', PAST.toISOString(), markdown),
            HQ,
          );
        const versionLines = '**Version:** 1.0\n\n**Bersyon:** 1.0';
        const english =
          'Synthetic English paragraph for a recorded legal document.';
        return {
          termsHeadings: await bad(
            'terms_of_service',
            'terms-of-service-ph',
            `# Mga Tuntunin ng Serbisyo\n\n${english}\n\n${versionLines}`,
          ),
          privacyHeadings: await bad(
            'privacy_notice',
            'privacy-notice-ph',
            `# Privacy Notice\n\n${english}\n\n${versionLines}`,
          ),
          spacedLink: await bad(
            'general',
            'programme-notes-ph',
            `${phMarkdown('general', '1.0')}\n\n[site](https://example.com/a b)`,
          ),
          relativeLink: await bad(
            'general',
            'programme-notes-ph',
            `${phMarkdown('general', '1.0')}\n\n[site](/local)`,
          ),
        };
      },
    );

    step(
      '107-create-next-draft-store-down',
      { call: 'createNextDraft revisions down' },
      () =>
        settle(() =>
          revsDown.createNextDraft(
            'programme-notes-ph',
            { version: '2.0', effectiveAt: FUTURE.toISOString() } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
      },
    );

    step(
      '108-create-next-draft-write-refused',
      { call: 'createNextDraft revision write refused' },
      () =>
        settle(() =>
          revisionWritesDown.createNextDraft(
            'programme-notes-ph',
            { version: '2.0', effectiveAt: FUTURE.toISOString() } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
        });
      },
      210,
    );

    step(
      '109-create-next-draft-activity-down-rolls-back',
      { call: 'createNextDraft activity down' },
      () =>
        settle(() =>
          activityDown.createNextDraft(
            'programme-notes-ph',
            { version: '2.0', effectiveAt: FUTURE.toISOString() } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
        });
      },
      220,
    );

    step(
      '110-admin-list-revisions-store-down',
      { call: 'getAdminDocuments revisions down' },
      () => settle(() => revsDown.getAdminDocuments()),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
      },
    );

    step(
      '111-publish-pre-read-store-down',
      { call: 'publishDraft pre-read down' },
      () =>
        settle(() =>
          revsDown.publishDraft(
            'programme-notes-ph',
            revisionId(1).toHexString(),
            { expectedRevision: 0, requestKey: 'publish-key-1' } as never,
            { id: 'recorder-admin', label: 'recorder@gogocash.co' },
          ),
        ),
    );

    step(
      '112-list-public-includes-scheduled-effective-row',
      { method: 'GET', path: '/legal-documents (scheduled effective)' },
      () => http('GET', '/legal-documents'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'scheduled',
          effective_at: PAST,
        });
      },
    );

    step(
      '113-get-version-returns-scheduled-effective-row-at-now',
      {
        method: 'GET',
        path: '/legal-documents/programme-notes-ph/versions/1.0',
      },
      () => http('GET', '/legal-documents/programme-notes-ph/versions/1.0'),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'scheduled',
          effective_at: NOW,
        });
      },
    );

    step(
      '114-readiness-accepts-scheduled-effective-terms-and-privacy',
      { method: 'GET', path: '/legal-documents/readiness (scheduled)' },
      () => http('GET', '/legal-documents/readiness'),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
          publication_status: 'scheduled',
          effective_at: NOW,
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '9.9',
          publication_status: 'scheduled',
          effective_at: PAST,
        });
      },
    );

    step(
      '115-current-terms-accepts-scheduled-at-now',
      { call: 'currentTermsTarget (scheduled at NOW)' },
      () => settle(() => service.currentTermsTarget(NOW)),
      async () => {
        await putRevision({
          _id: revisionId(1),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '9.9',
          publication_status: 'scheduled',
          effective_at: NOW,
        });
      },
    );

    step(
      '116-create-next-draft-accepts-scheduled-source',
      {
        method: 'POST',
        path: '/admin/legal-documents/programme-notes-ph/drafts (scheduled)',
      },
      () =>
        http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/drafts',
          { version: '2.0', effectiveAt: FUTURE.toISOString() },
          HQ,
        ),
      async () => {
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'scheduled',
          effective_at: FUTURE,
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
        });
      },
      230,
    );

    step(
      '117-create-base-document-omits-market-and-two-generals-share-no-singleton',
      { method: 'POST', path: '/admin/legal-documents (base + two generals)' },
      async () => {
        const baseMd = [
          '# Programme notes',
          'Synthetic English paragraph for a recorded legal document.',
          '**Version:** 1.0',
          '**เวอร์ชัน:** 1.0',
          'ข้อความภาษาไทยสำหรับทดสอบ',
        ].join('\n\n');
        return {
          base: await http(
            'POST',
            '/admin/legal-documents',
            createBody(
              'programme-notes',
              'general',
              '1.0',
              PAST.toISOString(),
              baseMd,
            ),
            HQ,
          ),
          firstGeneralPh: await http(
            'POST',
            '/admin/legal-documents',
            createBody('programme-notes-ph', 'general', '1.0'),
            HQ,
          ),
          secondGeneralPh: await http(
            'POST',
            '/admin/legal-documents',
            createBody('other-programme-ph', 'general', '1.0'),
            HQ,
          ),
        };
      },
      undefined,
      240,
    );

    step(
      '118-markdown-utf8-byte-limit-boundary-and-refusal',
      { call: 'createDocument UTF-8 150KB byte check' },
      async () => {
        const prefix =
          '# Programme notes\n\nSynthetic English paragraph.\n\n**Version:** 1.0\n\n**เวอร์ชัน:** 1.0\n\n';
        const prefixBytes = Buffer.byteLength(prefix, 'utf8');
        const remaining = 150 * 1024 - prefixBytes;
        const overMaxMd = `${prefix}${'ก'.repeat(Math.floor(remaining / 3) + 1)}`;
        const exactMaxMd = `${prefix}${'a'.repeat(remaining)}`;
        const actor = { id: 'recorder-admin', label: 'recorder@gogocash.co' };
        const overMax = await settle(() =>
          service.createDocument(
            createBody(
              'programme-notes',
              'general',
              '1.0',
              PAST.toISOString(),
              overMaxMd,
            ) as never,
            actor,
          ),
        );
        const exactMax = await settle(() =>
          service.createDocument(
            createBody(
              'programme-notes',
              'general',
              '1.0',
              PAST.toISOString(),
              exactMaxMd,
            ) as never,
            actor,
          ),
        );
        return {
          overMaxUtf16Length: overMaxMd.length,
          overMaxUtf8Bytes: Buffer.byteLength(overMaxMd, 'utf8'),
          overMax,
          exactMaxUtf8Bytes: Buffer.byteLength(exactMaxMd, 'utf8'),
          exactMaxStatus: exactMax.status,
          exactMaxSlug:
            exactMax.status === 'ok'
              ? (exactMax.value as { slug?: string }).slug
              : null,
        };
      },
      undefined,
      270,
    );

    step(
      '119-markdown-scrubbed-and-single-credential-links-refused',
      { method: 'POST', path: '/admin/legal-documents (link gates)' },
      async () => {
        const bad = async (markdown: string) =>
          http(
            'POST',
            '/admin/legal-documents',
            createBody(
              'programme-notes-ph',
              'general',
              '1.0',
              PAST.toISOString(),
              markdown,
            ),
            HQ,
          );
        const base = phMarkdown('general', '1.0');
        return {
          emptyLabelLink: await bad(`${base}\n\n[](https://example.com/a)`),
          oversizedLabelLink: await bad(
            `${base}\n\n[${'a'.repeat(501)}](https://example.com/a)`,
          ),
          oversizedHrefLink: await bad(
            `${base}\n\n[site](https://example.com/${'a'.repeat(2049)})`,
          ),
          usernameOnlyLink: await bad(
            `${base}\n\n[site](https://user@example.com/a)`,
          ),
          passwordOnlyLink: await bad(
            `${base}\n\n[site](https://:pass@example.com/a)`,
          ),
        };
      },
    );

    step(
      '120-update-draft-missing-id-and-publish-wrong-slug',
      { call: 'updateDraft missing id + publishDraft wrong slug' },
      async () => ({
        updateMissingId: await http(
          'PATCH',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(9).toHexString()}`,
          { expectedRevision: 0, title: 'Updated title' },
          HQ,
        ),
        publishWrongSlug: await http(
          'POST',
          `/admin/legal-documents/other-programme-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-wrong-slug' },
          HQ,
        ),
      }),
      () => seedDraft(),
    );

    step(
      '121-publish-same-key-mismatched-payload-hash-refused',
      { method: 'POST', path: 'publish same key mismatched payload hash' },
      () =>
        http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 1, requestKey: 'publish-key-1' },
          HQ,
        ),
      async () => {
        const md = phMarkdown('general', '1.0');
        const contentSha256 = legalContentSha256(md);
        const payloadHash = createHash('sha256')
          .update(
            `programme-notes-ph\n${revisionId(1).toHexString()}\n0\n${contentSha256}\npublish-key-1`,
          )
          .digest('hex');
        await putDocument({
          _id: docId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(1),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'published',
          revision: 1,
          markdown: md,
          content_sha256: contentSha256,
          publish_request_key: 'publish-key-1',
          publish_payload_hash: payloadHash,
        });
      },
    );

    step(
      '122-publish-at-now-is-published-and-cancel-at-now-or-wrong-slug-refused',
      { call: 'exact NOW boundaries and cancel wrong slug' },
      async () => ({
        publishAtNow: await http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-now' },
          HQ,
        ),
        cancelAtNow: await http(
          'POST',
          '/admin/legal-documents/programme-notes-ph/versions/2.0/cancel',
          { expectedRevision: 0, reason: 'Recorded cancellation' },
          HQ,
        ),
        cancelWrongSlug: await http(
          'POST',
          '/admin/legal-documents/missing-programme-ph/versions/3.0/cancel',
          { expectedRevision: 0, reason: 'Recorded cancellation' },
          HQ,
        ),
      }),
      async () => {
        await seedDraft(NOW);
        await putRevision({
          _id: revisionId(2),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '2.0',
          publication_status: 'scheduled',
          effective_at: NOW,
        });
        await putRevision({
          _id: revisionId(3),
          slug: 'programme-notes-ph',
          type: 'general',
          version: '3.0',
          publication_status: 'scheduled',
          effective_at: FUTURE,
        });
      },
      290,
    );

    step(
      '123-publish-refuses-snapshot-title-version-and-navigation-conjuncts',
      { method: 'POST', path: 'publish snapshot conjuncts' },
      async () => {
        const cases: Array<[string, number]> = [
          ['nonStringTitle', 1],
          ['overlongTitle', 2],
          ['invalidVersion', 3],
          ['nonBooleanProfile', 4],
          ['nonBooleanFooter', 5],
          ['nonStringLabelEn', 6],
          ['overlongLabelEn', 7],
          ['nonStringLabelTh', 8],
          ['blankLabelTh', 9],
          ['overlongLabelTh', 10],
          ['nonIntegerOrder', 11],
          ['negativeOrder', 12],
          ['overMaxOrder', 13],
        ];
        const out: Record<string, unknown> = {};
        for (const [label, n] of cases) {
          out[label] = await http(
            'POST',
            `/admin/legal-documents/snapshot-c${n}-ph/drafts/${revisionId(n).toHexString()}/publish`,
            { expectedRevision: 0, requestKey: `publish-key-c${n}` },
            HQ,
          );
        }
        return out;
      },
      async () => {
        const patches: Array<[number, Record<string, unknown>]> = [
          [1, { title: 123 }],
          [2, { title: 'a'.repeat(201) }],
          [3, { version: 'bad' }],
          [4, { 'navigation.profile': 'true' }],
          [5, { 'navigation.footer': 'false' }],
          [6, { 'navigation.label_en': 123 }],
          [7, { 'navigation.label_en': 'a'.repeat(121) }],
          [8, { 'navigation.label_th': 123 }],
          [9, { 'navigation.label_th': '   ' }],
          [10, { 'navigation.label_th': 'a'.repeat(121) }],
          [11, { 'navigation.order': 1.5 }],
          [12, { 'navigation.order': -1 }],
          [13, { 'navigation.order': 10001 }],
        ];
        const md = phMarkdown('general', '1.0');
        const hash = legalContentSha256(md);
        for (const [n, patch] of patches) {
          const slug = `snapshot-c${n}-ph`;
          await putDocument({
            _id: docId(n),
            slug,
            type: 'general',
            market: 'PH',
          });
          await putRevision({
            _id: revisionId(n),
            slug,
            type: 'general',
            version: '1.0',
            publication_status: 'draft',
            markdown: md,
            content_sha256: hash,
          });
          await connection
            .collection(REVISIONS)
            .updateOne({ _id: revisionId(n) }, { $set: patch });
        }
      },
    );

    step(
      '124-publish-accepts-exact-snapshot-boundaries',
      { method: 'POST', path: 'publish snapshot boundaries' },
      async () => ({
        minOrder: await http(
          'POST',
          `/admin/legal-documents/programme-notes-ph/drafts/${revisionId(1).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-min-bounds' },
          HQ,
        ),
        maxOrder: await http(
          'POST',
          `/admin/legal-documents/other-programme-ph/drafts/${revisionId(2).toHexString()}/publish`,
          { expectedRevision: 0, requestKey: 'publish-key-max-bounds' },
          HQ,
        ),
      }),
      async () => {
        await seedDraft();
        await connection.collection(REVISIONS).updateOne(
          { _id: revisionId(1) },
          {
            $set: {
              title: 'a'.repeat(200),
              'navigation.label_en': 'b'.repeat(120),
              'navigation.label_th': 'c'.repeat(120),
              'navigation.order': 0,
            },
          },
        );
        await putDocument({
          _id: docId(2),
          slug: 'other-programme-ph',
          type: 'general',
          market: 'PH',
        });
        await putRevision({
          _id: revisionId(2),
          slug: 'other-programme-ph',
          type: 'general',
          version: '1.0',
          publication_status: 'draft',
          markdown: phMarkdown('general', '1.0'),
          content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
          navigation: { ...NAV, order: 10000 },
        });
      },
      300,
    );

    step(
      '99-indexes-unique-partial-and-no-expiry',
      { call: 'listIndexes' },
      async () => {
        const names = [DOCUMENTS, REVISIONS, ACTIVITY];
        const indexes = [];
        for (const name of names) {
          const rows = await connection.collection(name).indexes();
          indexes.push({
            collection: name,
            indexes: rows.map((index) => ({
              name: index.name,
              key: index.key,
              unique: index.unique === true,
              sparse: index.sparse === true,
              partial:
                (index as { partialFilterExpression?: unknown })
                  .partialFilterExpression ?? null,
              expireAfterSeconds:
                (index as { expireAfterSeconds?: unknown })
                  .expireAfterSeconds ?? null,
            })),
          });
        }
        return indexes;
      },
    );

    async function seedDraft(effectiveAt: Date = PAST): Promise<void> {
      await putDocument({
        _id: docId(1),
        slug: 'programme-notes-ph',
        type: 'general',
        market: 'PH',
      });
      await putRevision({
        _id: revisionId(1),
        slug: 'programme-notes-ph',
        type: 'general',
        version: '1.0',
        publication_status: 'draft',
        effective_at: effectiveAt,
        markdown: phMarkdown('general', '1.0'),
        content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
      });
    }

    async function seedScheduled(): Promise<void> {
      await putRevision({
        _id: revisionId(1),
        slug: 'programme-notes-ph',
        type: 'general',
        version: '1.0',
        publication_status: 'scheduled',
        effective_at: FUTURE,
        markdown: phMarkdown('general', '1.0'),
        content_sha256: legalContentSha256(phMarkdown('general', '1.0')),
      });
      await putRevision({
        _id: revisionId(2),
        slug: 'other-programme-ph',
        type: 'general',
        version: '1.0',
        publication_status: 'scheduled',
        effective_at: FUTURE,
      });
    }
  },
);
