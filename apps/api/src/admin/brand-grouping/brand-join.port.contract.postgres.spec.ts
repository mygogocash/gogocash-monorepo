import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  PgSqlFragment,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { utcCol } from '../admin-b2-pg.helpers';
import {
  describeBrandJoinPortContract,
  type BrandJoinContractHarness,
  type JoinStore,
} from './brand-join.port.contract';
import { PostgresBrandJoinAdapter } from './brand-join.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brand-join postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;
type PgQueryable = { query: Pool['query'] };

function hexOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

const TABLES = ['offers', 'brands', 'brand_joins', 'brand_routes'] as const;

describePostgres('BrandJoinPort on PostgreSQL', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('brandjoin');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    brokenSchema = await server.createSchema('brandjoinbroken');
    for (const table of TABLES) {
      await pool.query(`
        CREATE VIEW "${brokenSchema}".${table} AS
        SELECT * FROM "${schema}".${table} WHERE (1 / 0) = 1 OFFSET 0
      `);
    }
  }, 60_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (server) await server.stop();
  });

  async function insertRows(
    exec: PgQueryable,
    kind: JoinStore,
    rows: Row[],
  ): Promise<void> {
    for (const row of rows) {
      switch (kind) {
        case 'offers': {
          await exec.query(
            `INSERT INTO "${schema}".offers (
              id, source, offer_id, offer_name, offer_name_display,
              brand_id, countries, countries_iso, is_global, status,
              disabled, commission_store, tracking_link, created_at, updated_at
            ) VALUES (
              $1, $2, $3::bigint, $4, $5,
              $6, $7, $8::jsonb, $9, $10,
              $11, $12, $13, $14::timestamptz, $15::timestamptz
            )`,
            [
              hexOf(row._id),
              (row.source as string | null | undefined) ?? null,
              row.offer_id !== undefined && row.offer_id !== null
                ? String(row.offer_id)
                : null,
              (row.offer_name as string | null | undefined) ?? null,
              (row.offer_name_display as string | null | undefined) ?? null,
              hexOf(row.brand_id),
              (row.countries as string | null | undefined) ?? null,
              row.countries_iso !== undefined && row.countries_iso !== null
                ? JSON.stringify(row.countries_iso)
                : null,
              (row.is_global as boolean | null | undefined) ?? null,
              (row.status as string | null | undefined) ?? null,
              (row.disabled as boolean | null | undefined) ?? null,
              row.commission_store !== undefined &&
              row.commission_store !== null
                ? String(row.commission_store)
                : null,
              (row.tracking_link as string | null | undefined) ?? null,
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          break;
        }
        case 'brands': {
          await exec.query(
            `INSERT INTO "${schema}".brands (
              id, brand_name, is_global, default_country, disabled,
              switched_off, brand_slug, description, categories,
              created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5,
              $6::jsonb, $7, $8, $9::text[],
              $10::timestamptz, $11::timestamptz
            )`,
            [
              hexOf(row._id),
              (row.brand_name as string | null | undefined) ?? null,
              (row.is_global as boolean | null | undefined) ?? null,
              (row.default_country as string | null | undefined) ?? null,
              (row.disabled as boolean | null | undefined) ?? null,
              row.switched_off !== undefined && row.switched_off !== null
                ? JSON.stringify(row.switched_off)
                : null,
              (row.brand_slug as string | null | undefined) ?? null,
              (row.description as string | null | undefined) ?? null,
              Array.isArray(row.categories) ? row.categories : null,
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          break;
        }
        case 'joins': {
          await exec.query(
            `INSERT INTO "${schema}".brand_joins (
              id, request_id, payload_hash, partner, campaign_id,
              program_id, brand_id, brand_name, countries, program_before,
              status, joined_by, joined_at, undone_by, undone_at,
              created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5,
              $6, $7, $8, $9::text[], $10::jsonb,
              $11, $12::jsonb, $13::timestamptz, $14::jsonb, $15::timestamptz,
              $16::timestamptz, $17::timestamptz
            )`,
            [
              hexOf(row._id),
              String(row.request_id),
              String(row.payload_hash),
              String(row.partner),
              String(row.campaign_id),
              hexOf(row.program_id),
              hexOf(row.brand_id),
              String(row.brand_name),
              Array.isArray(row.countries) ? row.countries : [],
              JSON.stringify(row.program_before),
              String(row.status),
              JSON.stringify(row.joined_by),
              isoOrNull(row.joined_at),
              row.undone_by !== undefined && row.undone_by !== null
                ? JSON.stringify(row.undone_by)
                : null,
              isoOrNull(row.undone_at),
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          break;
        }
        case 'routes': {
          await exec.query(
            `INSERT INTO "${schema}".brand_routes (
              id, brand_id, integration_id, country, priority, enabled,
              created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz
            )`,
            [
              hexOf(row._id),
              hexOf(row.brand_id),
              hexOf(row.integration_id),
              String(row.country),
              (row.priority as number | null | undefined) ?? null,
              (row.enabled as boolean | null | undefined) ?? null,
              isoOrNull(row.createdAt),
              isoOrNull(row.updatedAt),
            ],
          );
          break;
        }
      }
    }
  }

  function makeHarness(): BrandJoinContractHarness {
    return {
      port: () => new PostgresBrandJoinAdapter(pool, schema),
      transactions: () => new DirectPgTransactionAdapter(pool),
      reset: async () => {
        await pool.query(
          `TRUNCATE ${TABLES.map((t) => `"${schema}".${t}`).join(', ')} CASCADE`,
        );
      },
      store: async (kind: JoinStore, ...rows: Row[]) => {
        await insertRows(pool, kind, rows);
      },
      storeIn: async (
        tx: TransactionToken,
        kind: JoinStore,
        ...rows: Row[]
      ) => {
        const exec = pgDirectExecutorOf(tx);
        await insertRows(
          {
            query: async (text: string, values?: unknown[]) => {
              const parts = text.split(/\$\d+/);
              const frag = new PgSqlFragment(parts, values ?? []);
              const rowsRes = await exec.query(frag);
              return { rows: rowsRes, rowCount: rowsRes.length } as never;
            },
          } as PgQueryable,
          kind,
          rows,
        );
      },
      stored: async (kind: JoinStore) => {
        switch (kind) {
          case 'offers': {
            const res = await pool.query<Record<string, unknown>>(
              `SELECT *, ${utcCol('created_at').sqlText},
                      ${utcCol('updated_at').sqlText}
               FROM "${schema}".offers
               ORDER BY seq ASC`,
            );
            return res.rows.map((r) => {
              const out: Row = { _id: r.id };
              const skip = new Set(['id', 'seq', 'created_at', 'updated_at']);
              for (const [k, v] of Object.entries(r)) {
                if (skip.has(k) || v === null || v === undefined) continue;
                if (k === 'offer_id' || k === 'commission_store') {
                  out[k] = Number(v);
                } else {
                  out[k] = v;
                }
              }
              if (r.created_at) out.createdAt = new Date(String(r.created_at));
              if (r.updated_at) out.updatedAt = new Date(String(r.updated_at));
              return out;
            });
          }
          case 'brands': {
            const res = await pool.query<Record<string, unknown>>(
              `SELECT *, ${utcCol('created_at').sqlText},
                      ${utcCol('updated_at').sqlText}
               FROM "${schema}".brands
               ORDER BY ctid`,
            );
            return res.rows.map((r) => {
              const out: Row = { _id: r.id };
              // seq is the insertion order the store keeps (0055), not a
              // field of the brand, as on offers above.
              const skip = new Set(['id', 'seq', 'created_at', 'updated_at']);
              for (const [k, v] of Object.entries(r)) {
                if (skip.has(k) || v === null || v === undefined) continue;
                out[k] = v;
              }
              if (r.created_at) out.createdAt = new Date(String(r.created_at));
              if (r.updated_at) out.updatedAt = new Date(String(r.updated_at));
              return out;
            });
          }
          case 'joins': {
            const res = await pool.query<Record<string, unknown>>(
              `SELECT *, ${utcCol('joined_at').sqlText},
                      ${utcCol('undone_at').sqlText},
                      ${utcCol('created_at').sqlText},
                      ${utcCol('updated_at').sqlText}
               FROM "${schema}".brand_joins
               ORDER BY ctid`,
            );
            return res.rows.map((r) => {
              const out: Row = {
                _id: r.id,
                request_id: r.request_id,
                payload_hash: r.payload_hash,
                partner: r.partner,
                campaign_id: r.campaign_id,
                program_id: r.program_id,
                brand_id: r.brand_id,
                brand_name: r.brand_name,
                countries: r.countries,
                program_before: r.program_before,
                status: r.status,
                joined_by: r.joined_by,
                joined_at: new Date(String(r.joined_at)),
              };
              if (r.undone_by !== null) out.undone_by = r.undone_by;
              if (r.undone_at !== null) {
                out.undone_at = new Date(String(r.undone_at));
              }
              if (r.created_at) out.createdAt = new Date(String(r.created_at));
              if (r.updated_at) out.updatedAt = new Date(String(r.updated_at));
              return out;
            });
          }
          case 'routes': {
            const res = await pool.query<Record<string, unknown>>(
              `SELECT *, ${utcCol('created_at').sqlText},
                      ${utcCol('updated_at').sqlText}
               FROM "${schema}".brand_routes
               ORDER BY ctid`,
            );
            return res.rows.map((r) => ({
              _id: r.id,
              brand_id: r.brand_id,
              integration_id: r.integration_id,
              country: r.country,
              ...(r.priority !== null ? { priority: r.priority } : {}),
              ...(r.enabled !== null ? { enabled: r.enabled } : {}),
              ...(r.created_at
                ? { createdAt: new Date(String(r.created_at)) }
                : {}),
              ...(r.updated_at
                ? { updatedAt: new Date(String(r.updated_at)) }
                : {}),
            }));
          }
        }
      },
      brokenPort: () => new PostgresBrandJoinAdapter(pool, brokenSchema),
      omitVersion: true,
      omitNullUndoneFields: true,
      supportsBsonMixedIdShapes: false,
      supportsExplicitNullSource: false,
    };
  }

  describeBrandJoinPortContract('postgres', makeHarness);

  describeZones('timezone parity (America/New_York)', () => {
    const prevTz = process.env.TZ;

    afterEach(() => {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    });

    it('preserves UTC joined_at and undone_at under America/New_York', async () => {
      await pool.query(
        `TRUNCATE ${TABLES.map((t) => `"${schema}".${t}`).join(', ')} CASCADE`,
      );
      process.env.TZ = 'America/New_York';
      const adapter = new PostgresBrandJoinAdapter(pool, schema);
      const joinedAt = new Date('2026-11-15T23:50:00.000Z');
      const undoneAt = new Date('2026-11-16T03:05:00.000Z');
      const jId = await adapter.createJoin(
        {
          request_id: 'tz-join-1',
          payload_hash: 'tz-hash-1',
          partner: 'involve',
          campaign_id: '9001',
          program_id: '6438a1000000000000000001',
          brand_id: '6438b2000000000000000001',
          brand_name: 'TZ Join Brand',
          countries: ['TH'],
          program_before: {
            brand_id: null,
            status: 'pending_review',
            disabled: true,
          },
          status: 'joined',
          joined_by: { id: 'a1', label: 'a@example.invalid' },
          joined_at: joinedAt,
        },
        null,
      );
      const undone = await adapter.markJoinUndone(
        jId,
        { id: 'a2', label: 'b@example.invalid' },
        undoneAt,
        null,
      );
      expect(undone?.joined_at.toISOString()).toBe(joinedAt.toISOString());
      expect(undone?.undone_at?.toISOString()).toBe(undoneAt.toISOString());
    });
  });

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(() => new PostgresBrandJoinAdapter(connection, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });
});
