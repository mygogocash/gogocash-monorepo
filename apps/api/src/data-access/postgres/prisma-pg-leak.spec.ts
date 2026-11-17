import net from 'node:net';
import { inspect } from 'node:util';

import { createPostgresPool } from './postgres-pool';
import { generatePrismaClient } from './generate-prisma-client';
import {
  PostgresTransactionAdapter,
  postgresTransactionClient,
  prismaPgFor,
} from './transaction.postgres.adapter';

/**
 * L3: PrismaPg must not print the pool's options. Depth 6, and
 * JSON.stringify, of the adapter, the factory and the client.
 */
const SECRET_USER = 'leak_user_91a7';
const SECRET_PASS = 'leak_pass_4f8b_secret';
const SECRET_HOST = 'leak-host-7c2d.invalid';
const SECRET_DB = 'leak_db_7c2d';
const URL = `postgres://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:5432/${SECRET_DB}?sslmode=require&channel_binding=require`;
const SECRETS = [SECRET_USER, SECRET_PASS, SECRET_HOST, SECRET_DB, URL];

function dumped(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === 'object' && item !== null) {
        if (seen.has(item)) return '[circular]';
        seen.add(item);
      }
      if (typeof item === 'bigint') return item.toString();
      return item;
    });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function assertNoSecrets(text: string): void {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toContain('postgres://');
  expect(text).not.toContain('postgresql://');
}

beforeAll(() => {
  generatePrismaClient();
}, 120_000);

it('inspect and JSON of the adapter, its factory and the client print no address', async () => {
  const connect = jest
    .spyOn(net.Socket.prototype, 'connect')
    .mockImplementation(() => {
      throw new Error('the pool tried to open a socket');
    });
  const pool = createPostgresPool({
    DATA_STORE: 'postgres',
    POSTGRES_URL: URL,
    NODE_ENV: 'test',
  });
  expect(pool).not.toBeNull();
  const live = pool as NonNullable<typeof pool>;
  let client:
    Awaited<ReturnType<typeof postgresTransactionClient.open>> | undefined;
  try {
    client = await postgresTransactionClient.open(live);
    const factory = prismaPgFor(live);
    const adapter = new PostgresTransactionAdapter(live);
    const texts = [
      inspect(adapter, { depth: 6 }),
      inspect(factory, { depth: 6 }),
      inspect(client, { depth: 6 }),
      dumped(adapter),
      dumped(factory),
      dumped(client),
    ];
    for (const text of texts) assertNoSecrets(text);
    expect(connect).not.toHaveBeenCalled();
  } finally {
    await (
      client as unknown as { $disconnect?: () => Promise<void> } | undefined
    )
      ?.$disconnect?.()
      .catch(() => undefined);
    await live.end().catch(() => undefined);
    connect.mockRestore();
  }
});
