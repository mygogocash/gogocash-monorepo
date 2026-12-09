import 'dotenv/config';
import mongoose from 'mongoose';
import type { Pool } from 'pg';

import {
  classifyStoredMediaValue,
  StoredMediaKind,
} from '../src/media/stored-media.util';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';
import { STORED_MEDIA_TARGET_SPECS } from './stored-media-targets';

const PG_COLLECTION_TABLES: Record<string, string> = {
  banners: 'banners',
  all_brand_banners: 'all_brand_banners',
  specific_page_banners: 'specific_page_banners',
  offers: 'offers',
  categories: 'categories',
  quests: 'quests',
  withdraws: 'withdraws',
  missionorders: 'mission_orders',
  users: 'users',
};

const SAFE_COL_RE = /^[a-z_][a-z0-9_]*$/;

function emptyCounts(): Record<StoredMediaKind, number> {
  return {
    empty: 0,
    gcs: 0,
    local: 0,
    drive_id: 0,
    other: 0,
  };
}

function bump(counts: Record<StoredMediaKind, number>, kind: StoredMediaKind) {
  counts[kind] += 1;
}

export type StoredMediaCollectionSummary = {
  collection: string;
  documents: number;
  counts: Record<StoredMediaKind, number>;
};

export async function runStoredMediaInventoryPostgres(
  pool: Pool,
  schema?: string,
): Promise<{
  collections: StoredMediaCollectionSummary[];
  totals: Record<StoredMediaKind, number>;
}> {
  const totals = emptyCounts();
  const collections: StoredMediaCollectionSummary[] = [];

  for (const spec of STORED_MEDIA_TARGET_SPECS) {
    const pgTableName = PG_COLLECTION_TABLES[spec.collection];
    if (!pgTableName) {
      throw new Error(
        `No PostgreSQL table mapping for stored media collection "${spec.collection}".`,
      );
    }
    const cols = [...spec.fields, ...(spec.arrayFields ?? [])];
    for (const col of cols) {
      if (!SAFE_COL_RE.test(col)) {
        throw new Error(`Invalid stored media column "${col}"`);
      }
    }
    const selectClause = cols.map((col) => `"${col}"`).join(', ');
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT ${selectClause} FROM ${pgScriptTable(pgTableName, schema)}`,
    );
    const counts = emptyCounts();

    for (const doc of rows) {
      for (const field of spec.fields) {
        const kind = classifyStoredMediaValue(doc[field]);
        bump(counts, kind);
        bump(totals, kind);
      }
      for (const field of spec.arrayFields ?? []) {
        const values = Array.isArray(doc[field]) ? doc[field] : [];
        for (const value of values) {
          const kind = classifyStoredMediaValue(value);
          bump(counts, kind);
          bump(totals, kind);
        }
      }
    }

    collections.push({
      collection: spec.collection,
      documents: rows.length,
      counts,
    });
  }

  return { collections, totals };
}

async function main() {
  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    try {
      const report = await runStoredMediaInventoryPostgres(opened.pool);
      for (const item of report.collections) {
        console.log(JSON.stringify(item));
      }
      console.log(JSON.stringify({ totals: report.totals }));
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is required');
  }

  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Mongo connection failed');
  }

  const totals = emptyCounts();

  for (const spec of STORED_MEDIA_TARGET_SPECS) {
    const collection = db.collection(spec.collection);
    const docs = await collection.find({}).toArray();
    const counts = emptyCounts();

    for (const doc of docs) {
      for (const field of spec.fields) {
        bump(counts, classifyStoredMediaValue(doc[field]));
        bump(totals, classifyStoredMediaValue(doc[field]));
      }
      for (const field of spec.arrayFields ?? []) {
        const values = Array.isArray(doc[field]) ? doc[field] : [];
        for (const value of values) {
          bump(counts, classifyStoredMediaValue(value));
          bump(totals, classifyStoredMediaValue(value));
        }
      }
    }

    console.log(
      JSON.stringify({
        collection: spec.collection,
        documents: docs.length,
        counts,
      }),
    );
  }

  console.log(JSON.stringify({ totals }));
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      ),
    );
    process.exit(1);
  });
}
