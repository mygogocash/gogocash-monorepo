import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  applyMigrationFile,
  MIGRATIONS_DIR,
} from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

export interface UserPgContext {
  pg: TestPostgres;
  pool: Pool;
  db: PgQueryExecutor;
  schema: string;
  tx: DirectPgTransactionAdapter;
  close: () => Promise<void>;
}

export async function startUserPg(
  schemaPrefix: string,
): Promise<UserPgContext> {
  const pg = await startTestPostgres();
  const pool = pg.newPool();
  const label = schemaPrefix.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const schema = await pg.createSchema(label);
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    await applyMigrationFile(pool, file, schema);
  }
  const db = toPgExecutor(pool);
  const tx = new DirectPgTransactionAdapter(pool);
  return {
    pg,
    pool,
    db,
    schema,
    tx,
    close: async () => {
      await pg.stop();
    },
  };
}

export async function truncateUserPgTables(
  ctx: UserPgContext,
  tables: readonly string[],
): Promise<void> {
  for (const table of tables) {
    const tbl = pgTable(table, ctx.schema);
    await ctx.db.execute(pgSql`TRUNCATE ${tbl} CASCADE`);
  }
}

export function hexOf(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

export async function insertUserPgRow(
  ctx: UserPgContext,
  input: {
    id: string | Types.ObjectId;
    idFirebase?: string;
    email?: string | null;
    emailVerified?: boolean;
    verifiedPhoneE164?: string | null;
    phone?: string | null;
    mobile?: string | null;
    country?: string | null;
    market?: string | null;
    username?: string | null;
    disabled?: boolean | null;
    walletFrozen?: boolean | null;
    walletFrozenAt?: Date | null;
    membershipTier?: string | null;
    termsVersionAccepted?: string | null;
    termsContentSha256Accepted?: string | null;
    termsAcceptedAt?: Date | null;
    ageAttestedAt?: Date | null;
    deletionRequestedAt?: Date | null;
    anonymizedAt?: Date | null;
    mergedIntoUserId?: string | Types.ObjectId | null;
    mycashbackLinkedIds?: Array<string | Types.ObjectId>;
    createdAt?: Date | null;
    updatedAt?: Date | null;
  },
): Promise<void> {
  const id = hexOf(input.id);
  const usersTbl = pgTable('users', ctx.schema);
  const mergedId = input.mergedIntoUserId
    ? hexOf(input.mergedIntoUserId)
    : null;
  await ctx.db.execute(
    pgSql`INSERT INTO ${usersTbl} (
      id,
      id_firebase,
      email,
      email_verified,
      verified_phone_e164,
      phone,
      mobile,
      country,
      market,
      username,
      disabled,
      wallet_frozen,
      wallet_frozen_at,
      membership_tier,
      terms_version_accepted,
      terms_content_sha256_accepted,
      terms_accepted_at,
      age_attested_at,
      deletion_requested_at,
      anonymized_at,
      merged_into_user_id,
      created_at,
      updated_at
    ) VALUES (
      ${id},
      ${input.idFirebase ?? id},
      ${input.email ?? null},
      ${input.emailVerified ?? false},
      ${input.verifiedPhoneE164 ?? null},
      ${input.phone ?? null},
      ${input.mobile ?? null},
      ${input.country === undefined ? null : input.country},
      ${input.market === undefined ? null : input.market},
      ${input.username ?? null},
      ${input.disabled ?? false},
      ${input.walletFrozen ?? false},
      ${input.walletFrozenAt ?? null},
      ${input.membershipTier ?? null},
      ${input.termsVersionAccepted ?? null},
      ${input.termsContentSha256Accepted ?? null},
      ${input.termsAcceptedAt ?? null},
      ${input.ageAttestedAt ?? null},
      ${input.deletionRequestedAt ?? null},
      ${input.anonymizedAt ?? null},
      ${mergedId},
      ${input.createdAt ?? new Date('2026-11-15T05:00:00.000Z')},
      ${input.updatedAt ?? new Date('2026-11-15T05:00:00.000Z')}
    )`,
  );

  if (input.mycashbackLinkedIds && input.mycashbackLinkedIds.length > 0) {
    const linksTbl = pgTable('user_mycashback_links', ctx.schema);
    for (let i = 0; i < input.mycashbackLinkedIds.length; i += 1) {
      await ctx.db.execute(
        pgSql`INSERT INTO ${linksTbl} (user_id, array_index, mycashback_id)
              VALUES (${id}, ${i}, ${hexOf(input.mycashbackLinkedIds[i])})`,
      );
    }
  }
}

export function readRecordedJson<T = Record<string, unknown>>(
  dir: string,
  name: string,
): T {
  const file = path.join(dir, `${name}.json`);
  if (!existsSync(file)) {
    throw new Error(`Missing recording ${file}.`);
  }
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

export function assertAllRecordedStepsReplayed(
  dir: string,
  replayed: Set<string>,
): void {
  const orphans = existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file.endsWith('.json') && !replayed.has(file))
        .sort()
    : [];
  if (orphans.length > 0) {
    throw new Error(`No step replayed ${orphans.join(', ')} in ${dir}.`);
  }
}
