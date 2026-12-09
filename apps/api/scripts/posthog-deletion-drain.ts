/**
 * posthog-deletion-drain: the operator command that runs the PostHog person
 * deletion drain by hand (#6645 step 4b). Read docs/runbooks/posthog-deletion-drain.md
 * before running it.
 *
 * Run inside the worker's container, on the owner's go:
 *   node -r ./scripts/register-swc-runtime.cjs scripts/posthog-deletion-drain.ts status
 *   node -r ./scripts/register-swc-runtime.cjs scripts/posthog-deletion-drain.ts rearm
 *   node -r ./scripts/register-swc-runtime.cjs scripts/posthog-deletion-drain.ts run
 * Every mode is a dry run unless `--apply --confirm-target=<hosts>/<database>` is
 * given and matches the target parsed from MONGO_URI.
 *
 * This file only reads the arguments, connects, builds the adapter and the
 * service by hand (no Nest application), wires standard input and output and
 * sets the exit code. The logic is in src/analytics/posthog-deletion-drain.command.ts.
 *
 * The provider key is read from standard input only. dotenv is deliberately not
 * loaded here: a key must not come from a file.
 */
import { Logger } from '@nestjs/common';
import mongoose from 'mongoose';

import {
  DRAIN_EXIT,
  DRAIN_USAGE,
  isProviderApiHost,
  parseDrainArgs,
  runDrainCommand,
  type DrainPort,
  type DrainTarget,
} from '../src/analytics/posthog-deletion-drain.command';
import {
  readKeyFromInput,
  type KeyInput,
} from '../src/analytics/posthog-deletion-drain.key-input';
import { MongoPosthogPersonDeletionAdapter } from '../src/analytics/posthog-person-deletion.mongo.adapter';
import { PostgresPosthogPersonDeletionAdapter } from '../src/analytics/posthog-person-deletion.postgres.adapter';
import {
  PosthogPersonDeletionService,
  type PosthogDeletionAuth,
  type PosthogDeletionClaimResult,
} from '../src/analytics/posthog-person-deletion.service';
import {
  PosthogPersonDeletion,
  PosthogPersonDeletionSchema,
} from '../src/analytics/schemas/posthog-person-deletion.schema';
import {
  createScriptPgPool,
  describePgTarget,
  resolveScriptDataStore,
} from './pg-script-client';
import { describeMongoTarget } from './read-only-audit-cli';

/** What a connection gives the command: the port, one claim, and a way to close. */
export type DrainConnection = {
  port: DrainPort;
  advance: (
    now: Date,
    auth: PosthogDeletionAuth,
  ) => Promise<PosthogDeletionClaimResult>;
  close: () => Promise<void>;
};

export type DrainScriptIo = {
  env: Readonly<Record<string, string | undefined>>;
  stdin: KeyInput;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  /** Writes the key prompt as it is, with no line break. Never the key. */
  prompt?: (text: string) => void;
  /** Opens the connection. The default is MongoDB through Mongoose. */
  connect?: (uri: string) => Promise<DrainConnection>;
};

/** The adapter and the service, built by hand on one Mongoose connection. */
async function connectMongo(uri: string): Promise<DrainConnection> {
  // The service logs a retry with a message that is redacted but still free
  // text. This command prints counts and fixed labels only, so the logger is
  // silenced; the counts by error class are the report.
  Logger.overrideLogger(false);
  const connection = await mongoose
    .createConnection(uri, {
      // The indexes are the application's; a script never builds them.
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 15_000,
    })
    .asPromise();
  const model = connection.model(
    PosthogPersonDeletion.name,
    PosthogPersonDeletionSchema,
  );
  const port = new MongoPosthogPersonDeletionAdapter(model as never);
  const service = new PosthogPersonDeletionService(port);
  return {
    port,
    advance: (now, auth) => service.advanceOne(now, auth),
    close: () => connection.close(),
  };
}

/** The adapter and the service, built by hand on one direct-`pg` pool. */
async function connectPostgres(uri: string): Promise<DrainConnection> {
  Logger.overrideLogger(false);
  const pool = createScriptPgPool(uri, {
    applicationName: 'gogocash-posthog-deletion-drain',
  });
  try {
    await pool.query('SELECT 1');
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
  const port = new PostgresPosthogPersonDeletionAdapter(pool);
  const service = new PosthogPersonDeletionService(port);
  return {
    port,
    advance: (now, auth) => service.advanceOne(now, auth),
    close: () => pool.end(),
  };
}

/** The whole command. Answers the exit code; never throws. */
export async function runDrainScript(
  argv: readonly string[],
  io: DrainScriptIo,
): Promise<number> {
  const parsed = parseDrainArgs(argv);
  if (parsed.ok === false) {
    if (parsed.help) {
      io.stdout(DRAIN_USAGE);
      return DRAIN_EXIT.done;
    }
    io.stderr(`refused: ${parsed.message}`);
    io.stderr(DRAIN_USAGE);
    return DRAIN_EXIT.refused;
  }

  let store: 'mongo' | 'postgres';
  try {
    store = resolveScriptDataStore(io.env);
  } catch (error) {
    io.stderr(
      `refused: ${error instanceof Error ? error.message : 'invalid DATA_STORE.'}`,
    );
    return DRAIN_EXIT.refused;
  }

  let uri: string | undefined;
  let target: DrainTarget | null = null;
  if (store === 'postgres') {
    uri = io.env.POSTGRES_URL?.trim();
    try {
      const pgTarget = describePgTarget(uri);
      target = { hosts: pgTarget.hosts, database: pgTarget.database };
    } catch (error) {
      io.stderr(
        `refused: ${error instanceof Error ? error.message : 'POSTGRES_URL could not be read safely.'}`,
      );
      return DRAIN_EXIT.refused;
    }
  } else {
    uri = io.env.MONGO_URI?.trim();
    if (!uri) {
      io.stderr('refused: MONGO_URI is required.');
      return DRAIN_EXIT.refused;
    }
    target = describeMongoTarget(uri);
    if (!target) {
      io.stderr('refused: MONGO_URI could not be read safely.');
      return DRAIN_EXIT.refused;
    }
  }

  let connection: DrainConnection;
  try {
    const connector =
      io.connect ?? (store === 'postgres' ? connectPostgres : connectMongo);
    connection = await connector(uri!);
  } catch {
    io.stderr(
      'failed: could not connect to the database. No detail is printed.',
    );
    return DRAIN_EXIT.failed;
  }
  try {
    return await runDrainCommand(parsed.options, {
      port: connection.port,
      advance: connection.advance,
      now: () => new Date(),
      target,
      env: io.env,
      checkHost: isProviderApiHost,
      readKey: () =>
        readKeyFromInput(io.stdin, {
          write: (text) => io.prompt?.(text),
        }),
      write: { out: io.stdout, err: io.stderr },
    });
  } finally {
    await connection.close().catch(() => undefined);
  }
}

if (require.main === module) {
  void runDrainScript(process.argv.slice(2), {
    env: process.env,
    stdin: process.stdin,
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
    prompt: (text) => process.stderr.write(text),
  }).then((code) => {
    process.exitCode = code;
  });
}
