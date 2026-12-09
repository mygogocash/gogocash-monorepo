import type { Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  postgresTransactionClient,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  POSTGRES_CLIENT_MISSING_MESSAGE,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { MongoPointAdapter } from 'src/point/point.mongo.adapter';
import { PointPort } from 'src/point/point.port';
import { Point, type PointDocument } from 'src/point/schemas/point.schema';

import { MongoDailyCheckinAdapter } from './daily-checkin.mongo.adapter';
import { DailyCheckinPort } from './daily-checkin.port';
import {
  DailyCheckinFence,
  type DailyCheckinFenceDocument,
} from './schemas/daily-checkin-fence.schema';
import {
  DailyCheckin,
  type DailyCheckinDocument,
} from './schemas/daily-checkin.schema';

/**
 * The claim module's check-in rows port and Point port, chosen by the same
 * switch as its transaction port (`TRANSACTION_PORT_PROVIDER`, #6696), so
 * the three move together (#6529 Part 4).
 *
 * `DATA_STORE` unset or `mongo`: today's MongoDB adapters on the module's
 * own models, and no Postgres work runs. `DATA_STORE=postgres`: the Postgres
 * check-in adapter directly on the shared `pg` pool, and the founder-locked
 * Point adapter on the shared pool's compatibility client
 * (`postgresTransactionClient.open` keeps one handle for each pool).
 * They read with it outside a transaction; inside a claim's transaction they
 * write through the token's own connection (`postgresExecutorOf` /
 * `postgresClientOf`), so the check-in rows and the Point row commit or roll
 * back with that transaction. A missing pool, or a client that does not load,
 * fails the boot with the transaction port's messages. There is no fallback
 * to MongoDB.
 *
 * The Postgres adapters are required inside the postgres branch, not
 * imported at the top, so a MongoDB boot never loads Postgres adapter code.
 * `require`, not `await import()`: the build keeps `import()` as Node's own
 * (`ignoreDynamic` in `.swcrc`), and Node's module resolver does not add the
 * `.js` of a compiled file, so the built API could not load an extensionless
 * `import('./x')`. Jest turns `import()` into `require`, so a spec would not
 * show that.
 *
 * Only this module follows the switch. `DailyCheckinDataModule` (the PDPA
 * export and erasure) and `PointModule` keep their MongoDB providers.
 */

function usesPostgres(): boolean {
  return resolveDataStoreConfig(process.env).store === 'postgres';
}

async function sharedClient(
  pool: Pool | null | undefined,
): Promise<PostgresTransactionClient> {
  if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
  try {
    return await postgresTransactionClient.open(pool);
  } catch {
    // The cause can name the database: it is left out.
    throw new Error(POSTGRES_CLIENT_MISSING_MESSAGE);
  }
}

export const DAILY_CHECKIN_STORE_PORT_PROVIDER: Provider = {
  provide: DailyCheckinPort,
  useFactory: async (
    pool: Pool | null | undefined,
    checkinModel: Model<DailyCheckinDocument>,
    fenceModel: Model<DailyCheckinFenceDocument>,
  ): Promise<DailyCheckinPort> => {
    if (!usesPostgres()) {
      return new MongoDailyCheckinAdapter(checkinModel, fenceModel);
    }
    if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    const { DailyCheckinPostgresAdapter } =
      require('./daily-checkin.postgres.adapter') as typeof import('./daily-checkin.postgres.adapter');
    return new DailyCheckinPostgresAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    getModelToken(DailyCheckin.name),
    getModelToken(DailyCheckinFence.name),
  ],
};

/** The Point port of the claim (only this module's; `point/` is not changed). */
export const POINT_STORE_PORT_PROVIDER: Provider = {
  provide: PointPort,
  useFactory: async (
    pool: Pool | null | undefined,
    pointModel: Model<PointDocument>,
  ): Promise<PointPort> => {
    if (!usesPostgres()) return new MongoPointAdapter(pointModel);
    const client = await sharedClient(pool);
    const { PointPostgresAdapter } =
      require('../point/point.postgres.adapter') as typeof import('../point/point.postgres.adapter');
    return new PointPostgresAdapter(client);
  },
  inject: [{ token: POSTGRES_POOL, optional: true }, getModelToken(Point.name)],
};
