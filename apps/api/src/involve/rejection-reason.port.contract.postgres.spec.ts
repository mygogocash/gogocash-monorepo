import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeRejectionReasonPortContract } from './rejection-reason.port.contract';
import { PostgresRejectionReasonAdapter } from './rejection-reason.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[rejection-reason postgres spec] skipped: ${skipReason}`);
}

describeLive('PostgresRejectionReasonAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresRejectionReasonAdapter;
  let brokenAdapter: PostgresRejectionReasonAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('rejectionreason');
    brokenSchema = await server.createSchema('rejectionreasonbroken');
    await applyAllMigrations(pool, schema);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".unmapped_rejection_notes AS
      SELECT *
      FROM "${schema}".unmapped_rejection_notes
      WHERE (1 / 0) = 0
      WITH LOCAL CHECK OPTION;

      CREATE VIEW "${brokenSchema}".rejection_reason_note_maps AS
      SELECT *
      FROM "${schema}".rejection_reason_note_maps
      WHERE (1 / 0) = 0
      WITH LOCAL CHECK OPTION;
    `);
    adapter = new PostgresRejectionReasonAdapter(pool, schema);
    brokenAdapter = new PostgresRejectionReasonAdapter(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async (): Promise<void> => {
    await pool.query(
      `TRUNCATE "${schema}".unmapped_rejection_notes, "${schema}".rejection_reason_note_maps`,
    );
  };

  const seedUnmapped = async (
    rows: readonly Record<string, unknown>[],
  ): Promise<void> => {
    for (const row of rows) {
      const id =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString()
          : new Types.ObjectId().toHexString();
      const firstSeenAt =
        row.first_seen_at instanceof Date
          ? row.first_seen_at.toISOString()
          : new Date().toISOString();
      const lastSeenAt =
        row.last_seen_at instanceof Date
          ? row.last_seen_at.toISOString()
          : firstSeenAt;
      const mappedAt =
        row.mapped_at instanceof Date ? row.mapped_at.toISOString() : null;
      const exampleIds = Array.isArray(row.example_conversion_ids)
        ? row.example_conversion_ids.map(String)
        : null;

      await pool.query(
        `INSERT INTO "${schema}".unmapped_rejection_notes (
           id, note_key, sample_note, source, sightings,
           first_seen_at, last_seen_at, open,
           mapped_type, mapped_by, mapped_at, example_conversion_ids
         ) VALUES (
           $1, $2, $3, $4, $5::integer,
           $6::timestamptz, $7::timestamptz, $8::boolean,
           $9, $10, $11::timestamptz, $12::bigint[]
         )`,
        [
          id,
          String(row.note_key),
          String(row.sample_note ?? row.note_key),
          String(row.source ?? 'involve'),
          Number(row.sightings ?? 0),
          firstSeenAt,
          lastSeenAt,
          row.open !== false,
          row.mapped_type ?? null,
          row.mapped_by ?? null,
          mappedAt,
          exampleIds,
        ],
      );
    }
  };

  const seedMaps = async (
    rows: readonly Record<string, unknown>[],
  ): Promise<void> => {
    for (const row of rows) {
      const id =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString()
          : new Types.ObjectId().toHexString();
      const mappedAt =
        row.mapped_at instanceof Date
          ? row.mapped_at.toISOString()
          : new Date().toISOString();
      await pool.query(
        `INSERT INTO "${schema}".rejection_reason_note_maps (
           id, note_key, "type", mapped_by, mapped_at
         ) VALUES ($1, $2, $3, $4, $5::timestamptz)`,
        [
          id,
          String(row.note_key),
          String(row.type),
          String(row.mapped_by ?? 'seed-admin'),
          mappedAt,
        ],
      );
    }
  };

  const unmapped = async (): Promise<Record<string, unknown>[]> => {
    const res = await pool.query<{
      note_key: string;
      sample_note: string;
      source: string;
      sightings: number;
      first_seen_at: string;
      last_seen_at: string;
      open: boolean;
      mapped_type: string | null;
      mapped_by: string | null;
      mapped_at: string | null;
      example_conversion_ids: string[] | null;
    }>(`
      SELECT note_key, sample_note, source, sightings,
             to_char(first_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS first_seen_at,
             to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_seen_at,
             open, mapped_type, mapped_by,
             to_char(mapped_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS mapped_at,
             example_conversion_ids
      FROM "${schema}".unmapped_rejection_notes
    `);
    return res.rows.map((r) => ({
      note_key: r.note_key,
      sample_note: r.sample_note,
      source: r.source,
      sightings: r.sightings,
      first_seen_at: new Date(r.first_seen_at),
      last_seen_at: new Date(r.last_seen_at),
      open: r.open,
      ...(r.mapped_type !== null ? { mapped_type: r.mapped_type } : {}),
      ...(r.mapped_by !== null ? { mapped_by: r.mapped_by } : {}),
      ...(r.mapped_at !== null ? { mapped_at: new Date(r.mapped_at) } : {}),
      ...(r.example_conversion_ids !== null
        ? { example_conversion_ids: r.example_conversion_ids.map(Number) }
        : {}),
    }));
  };

  const maps = async (): Promise<Record<string, unknown>[]> => {
    const res = await pool.query<{
      note_key: string;
      type: string;
      mapped_by: string;
      mapped_at: string;
    }>(`
      SELECT note_key, "type", mapped_by,
             to_char(mapped_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS mapped_at
      FROM "${schema}".rejection_reason_note_maps
    `);
    return res.rows.map((r) => ({
      note_key: r.note_key,
      type: r.type,
      mapped_by: r.mapped_by,
      mapped_at: new Date(r.mapped_at),
    }));
  };

  describeRejectionReasonPortContract('PostgreSQL 19', () => ({
    port: () => adapter,
    reset,
    seedUnmapped,
    seedMaps,
    unmapped,
    maps,
    brokenPort: () => brokenAdapter,
  }));

  it('preserves exact UTC instants under non-UTC session time zone (America/New_York)', async () => {
    await reset();
    const mappedAt = new Date('2026-11-22T05:12:34.567Z');
    await withSessionTimeZone('America/New_York', async () => {
      const tzPool = server.newPool(1);
      try {
        const tzAdapter = new PostgresRejectionReasonAdapter(tzPool, schema);
        await tzAdapter.upsertMapping({
          noteKey: 'tz_key',
          type: 'other',
          actorId: 'admin-tz',
          mappedAt,
        });
        await tzAdapter.queueUnmapped({
          noteKey: 'tz_unmapped',
          sampleNote: 'TZ sample',
          source: 'involve',
          conversionId: 77,
          maxSampleLength: 100,
          exampleConversionLimit: 5,
        });
        await tzAdapter.queueUnmapped({
          noteKey: 'tz_unmapped',
          sampleNote: 'TZ sample duplicate',
          source: 'involve',
          conversionId: 77,
          maxSampleLength: 100,
          exampleConversionLimit: 5,
        });
        const saved = await tzAdapter.listSavedMappings(10);
        expect(saved[0]?.mapped_at.getTime()).toBe(mappedAt.getTime());
        const openRows = await tzAdapter.listOpenUnmapped(10);
        expect(openRows[0]?.sightings).toBe(1);
        expect(openRows[0]?.example_conversion_ids).toEqual([77]);
      } finally {
        await tzPool.end().catch(() => undefined);
      }
    });
  });

  it('upsertMapping returns previous mapping when overwriting an existing key', async () => {
    await reset();
    const t1 = new Date('2026-11-22T05:00:00.000Z');
    const t2 = new Date('2026-11-22T06:00:00.000Z');
    expect(
      await adapter.upsertMapping({
        noteKey: 'overwrite_me',
        type: 'other',
        actorId: 'a1',
        mappedAt: t1,
      }),
    ).toBeNull();
    expect(
      await adapter.upsertMapping({
        noteKey: 'overwrite_me',
        type: 'item_no_earn',
        actorId: 'a2',
        mappedAt: t2,
      }),
    ).toEqual({ note_key: 'overwrite_me', type: 'other' });
  });

  it('findUnmappedSummaries, listSavedMappings, queueUnmapped tail-slicing and broken write failures', async () => {
    await reset();
    expect(await adapter.findUnmappedSummaries([])).toEqual([]);

    for (const cid of [10, 20, 30, 40]) {
      await adapter.queueUnmapped({
        noteKey: 'slice_note',
        sampleNote: 'Slicing sample',
        source: 'involve',
        conversionId: cid,
        maxSampleLength: 50,
        exampleConversionLimit: 2,
      });
    }
    await adapter.queueUnmapped({
      noteKey: 'slice_note',
      sampleNote: 'Non-integer',
      source: 'involve',
      conversionId: 'not-a-number',
      maxSampleLength: 50,
      exampleConversionLimit: 2,
    });

    const summaries = await adapter.findUnmappedSummaries([
      'slice_note',
      'missing',
    ]);
    expect(summaries).toEqual([
      {
        note_key: 'slice_note',
        sample_note: 'Non-integer',
        source: 'involve',
        sightings: 5,
      },
    ]);
    const open = await adapter.listOpenUnmapped(10);
    expect(open[0]?.example_conversion_ids).toEqual([30, 40]);

    await expect(
      brokenAdapter.queueUnmapped({
        noteKey: 'fail',
        sampleNote: 'fail',
        source: 'involve',
        conversionId: 1,
        maxSampleLength: 50,
        exampleConversionLimit: 2,
      }),
    ).rejects.toThrow();
    await expect(
      brokenAdapter.upsertMapping({
        noteKey: 'fail',
        type: 'other',
        actorId: 'a1',
        mappedAt: new Date(),
      }),
    ).rejects.toThrow();
    await expect(
      brokenAdapter.closeUnmappedForNote({
        noteKey: 'fail',
        type: 'other',
        actorId: 'a1',
        mappedAt: new Date(),
      }),
    ).rejects.toThrow();
  });
});
