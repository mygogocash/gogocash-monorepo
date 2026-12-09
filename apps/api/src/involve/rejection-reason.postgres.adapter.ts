import { Types } from 'mongoose';

import type { ConversionRejectionReasonType } from 'src/common/conversion-rejection-reason';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  RejectionReasonPort,
  type RejectionMappingOverrideRow,
  type RejectionMappingStoreRow,
  type RejectionUnmappedStoreRow,
  type RejectionUnmappedSummaryRow,
} from './rejection-reason.port';

/**
 * `RejectionReasonPort` on PostgreSQL through direct `pg` (`pg-sql.ts`),
 * backed by `unmapped_rejection_notes` and `rejection_reason_note_maps`
 * (`0050_involve_offer_support_and_billing_gaps.sql`).
 */
export class PostgresRejectionReasonAdapter extends RejectionReasonPort {
  private readonly db: PgQueryExecutor;
  private readonly unmappedTable: PgRawSql;
  private readonly mapsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.unmappedTable = pgTable('unmapped_rejection_notes', schema);
    this.mapsTable = pgTable('rejection_reason_note_maps', schema);
    this.db = toPgExecutor(connection);
  }

  async loadMappingOverrideRows(): Promise<RejectionMappingOverrideRow[]> {
    const rows = await this.db.query<{ note_key: string; type: string }>(pgSql`
      SELECT note_key, "type"
      FROM ${this.mapsTable}
    `);
    return rows.map((row) => ({
      note_key: row.note_key,
      type: row.type,
    }));
  }

  async queueUnmapped(input: {
    noteKey: string;
    sampleNote: string;
    source: string;
    conversionId: unknown;
    maxSampleLength: number;
    exampleConversionLimit: number;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    const sampleNote =
      input.sampleNote.slice(0, input.maxSampleLength) || input.noteKey;
    const newId = new Types.ObjectId().toHexString();
    const conversionId = Number(input.conversionId);
    const hasConversionId =
      Number.isSafeInteger(conversionId) && conversionId > 0;

    if (!hasConversionId) {
      await this.db.query(pgSql`
        INSERT INTO ${this.unmappedTable} (
          id, note_key, sample_note, source, sightings,
          first_seen_at, last_seen_at, open, example_conversion_ids,
          created_at, updated_at
        ) VALUES (
          ${newId}, ${input.noteKey}, ${sampleNote}, ${input.source}, 1,
          ${nowIso}::timestamptz, ${nowIso}::timestamptz, true, ARRAY[]::bigint[],
          ${nowIso}::timestamptz, ${nowIso}::timestamptz
        )
        ON CONFLICT (note_key) DO UPDATE SET
          sample_note = EXCLUDED.sample_note,
          source = EXCLUDED.source,
          last_seen_at = EXCLUDED.last_seen_at,
          updated_at = EXCLUDED.updated_at,
          sightings = ${this.unmappedTable}.sightings + 1
      `);
      return;
    }

    const limit = Math.max(0, Math.trunc(input.exampleConversionLimit));
    const conversionIdStr = String(conversionId);
    const initialIds = limit > 0 ? [conversionIdStr] : [];

    await this.db.query(pgSql`
      INSERT INTO ${this.unmappedTable} (
        id, note_key, sample_note, source, sightings,
        first_seen_at, last_seen_at, open, example_conversion_ids,
        created_at, updated_at
      ) VALUES (
        ${newId}, ${input.noteKey}, ${sampleNote}, ${input.source}, 1,
        ${nowIso}::timestamptz, ${nowIso}::timestamptz, true,
        ${initialIds}::bigint[],
        ${nowIso}::timestamptz, ${nowIso}::timestamptz
      )
      ON CONFLICT (note_key) DO UPDATE SET
        sample_note = EXCLUDED.sample_note,
        source = EXCLUDED.source,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = EXCLUDED.updated_at,
        sightings = CASE
          WHEN ${conversionIdStr}::bigint = ANY(
            COALESCE(${this.unmappedTable}.example_conversion_ids, ARRAY[]::bigint[])
          )
          THEN ${this.unmappedTable}.sightings
          ELSE ${this.unmappedTable}.sightings + 1
        END,
        example_conversion_ids = CASE
          WHEN ${conversionIdStr}::bigint = ANY(
            COALESCE(${this.unmappedTable}.example_conversion_ids, ARRAY[]::bigint[])
          )
          THEN ${this.unmappedTable}.example_conversion_ids
          ELSE (
            SELECT COALESCE(array_agg(v ORDER BY ord), ARRAY[]::bigint[])
            FROM (
              SELECT v, ord
              FROM unnest(
                COALESCE(${this.unmappedTable}.example_conversion_ids, ARRAY[]::bigint[])
                || ARRAY[${conversionIdStr}::bigint]
              ) WITH ORDINALITY AS u(v, ord)
              ORDER BY ord DESC
              LIMIT ${limit}
            ) AS tail
          )
        END
    `);
  }

  async listOpenUnmapped(limit: number): Promise<RejectionUnmappedStoreRow[]> {
    const safeLimit = Math.max(0, Math.trunc(limit));
    const rows = await this.db.query<{
      note_key: string;
      sample_note: string;
      source: string;
      sightings: number;
      first_seen_at: string;
      last_seen_at: string;
      example_conversion_ids: string[] | null;
    }>(pgSql`
      SELECT note_key,
             sample_note,
             source,
             sightings,
             to_char(first_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS first_seen_at,
             to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_seen_at,
             example_conversion_ids
      FROM ${this.unmappedTable}
      WHERE open = true
      ORDER BY last_seen_at DESC
      LIMIT ${safeLimit}
    `);

    return rows.map((row) => ({
      note_key: row.note_key,
      sample_note: row.sample_note,
      source: row.source,
      sightings: row.sightings,
      first_seen_at: new Date(row.first_seen_at),
      last_seen_at: new Date(row.last_seen_at),
      ...(row.example_conversion_ids !== null
        ? { example_conversion_ids: row.example_conversion_ids.map(Number) }
        : {}),
    }));
  }

  async listSavedMappings(limit: number): Promise<RejectionMappingStoreRow[]> {
    const safeLimit = Math.max(0, Math.trunc(limit));
    const rows = await this.db.query<{
      note_key: string;
      type: string;
      mapped_by: string;
      mapped_at: string;
    }>(pgSql`
      SELECT note_key,
             "type",
             mapped_by,
             to_char(mapped_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS mapped_at
      FROM ${this.mapsTable}
      ORDER BY mapped_at DESC
      LIMIT ${safeLimit}
    `);

    return rows.map((row) => ({
      note_key: row.note_key,
      type: row.type,
      mapped_by: row.mapped_by,
      mapped_at: new Date(row.mapped_at),
    }));
  }

  async findUnmappedSummaries(
    keys: readonly string[],
  ): Promise<RejectionUnmappedSummaryRow[]> {
    if (keys.length === 0) return [];
    const rows = await this.db.query<{
      note_key: string;
      sample_note: string;
      source: string;
      sightings: number;
    }>(pgSql`
      SELECT note_key, sample_note, source, sightings
      FROM ${this.unmappedTable}
      WHERE note_key = ANY(${[...keys]}::text[])
    `);
    return rows.map((row) => ({
      note_key: row.note_key,
      sample_note: row.sample_note,
      source: row.source,
      sightings: row.sightings,
    }));
  }

  async upsertMapping(input: {
    noteKey: string;
    type: ConversionRejectionReasonType;
    actorId: string;
    mappedAt: Date;
  }): Promise<RejectionMappingOverrideRow | null> {
    const newId = new Types.ObjectId().toHexString();
    const mappedAtIso = input.mappedAt.toISOString();
    const nowIso = new Date().toISOString();
    const rows = await this.db.query<{
      note_key: string | null;
      type: string | null;
    }>(pgSql`
      WITH existing AS (
        SELECT note_key, "type"
        FROM ${this.mapsTable}
        WHERE note_key = ${input.noteKey}
      ),
      written AS (
        INSERT INTO ${this.mapsTable} (
          id, note_key, "type", mapped_by, mapped_at, created_at, updated_at
        ) VALUES (
          ${newId}, ${input.noteKey}, ${input.type}, ${input.actorId},
          ${mappedAtIso}::timestamptz, ${nowIso}::timestamptz, ${nowIso}::timestamptz
        )
        ON CONFLICT (note_key) DO UPDATE SET
          "type" = EXCLUDED."type",
          mapped_by = EXCLUDED.mapped_by,
          mapped_at = EXCLUDED.mapped_at,
          updated_at = EXCLUDED.updated_at
        RETURNING id
      )
      SELECT e.note_key, e."type"
      FROM written w
      LEFT JOIN existing e ON true
    `);

    const row = rows[0];
    if (!row || row.note_key === null) return null;
    return {
      note_key: row.note_key,
      type: row.type,
    };
  }

  async closeUnmappedForNote(input: {
    noteKey: string;
    type: ConversionRejectionReasonType;
    actorId: string;
    mappedAt: Date;
  }): Promise<void> {
    const mappedAtIso = input.mappedAt.toISOString();
    const nowIso = new Date().toISOString();
    await this.db.query(pgSql`
      UPDATE ${this.unmappedTable}
      SET open = false,
          mapped_type = ${input.type},
          mapped_by = ${input.actorId},
          mapped_at = ${mappedAtIso}::timestamptz,
          updated_at = ${nowIso}::timestamptz
      WHERE note_key = ${input.noteKey}
    `);
  }
}
