import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import type { Pool } from 'pg';

import { generatePrismaClient } from 'src/data-access/postgres/generate-prisma-client';
import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';

/** The client members the Postgres specs use, and `$disconnect` to close it. */
export type SpecPrismaClient = PostgresTransactionClient & {
  $disconnect(): Promise<void>;
};

const GENERATED_CLIENT = path.resolve(
  __dirname,
  '../../node_modules/.generated/prisma/client.ts',
);

let generated = false;

/**
 * The generated Prisma client over `@prisma/adapter-pg` on `pool`, for specs.
 * The client is git-ignored and made at test time, so it is generated once
 * for each worker and loaded at run time: no file imports its types.
 */
export async function prismaOnPool(pool: Pool): Promise<SpecPrismaClient> {
  if (!generated) {
    generatePrismaClient();
    generated = true;
  }
  const mod = (await import(GENERATED_CLIENT)) as {
    PrismaClient: new (options: { adapter: unknown }) => SpecPrismaClient;
  };
  // @prisma/adapter-pg types its pool from its own @types/pg, hence the cast.
  return new mod.PrismaClient({ adapter: new PrismaPg(pool as never) });
}
