import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';

import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  DRAIN_EXIT,
  isProviderApiHost,
  runDrainCommand,
  type DrainOptions,
} from './posthog-deletion-drain.command';
import {
  readKeyFromInput,
  type KeyInput,
} from './posthog-deletion-drain.key-input';
import { MongoPosthogPersonDeletionAdapter } from './posthog-person-deletion.mongo.adapter';
import { PosthogPersonDeletionService } from './posthog-person-deletion.service';
import {
  PosthogPersonDeletion,
  PosthogPersonDeletionSchema,
  type PosthogPersonDeletionDocument,
} from './schemas/posthog-person-deletion.schema';

/**
 * #6645 step 4b on a REAL MongoDB replica set and a stand-in for the provider
 * on 127.0.0.1: the real adapter, the real service and the command module,
 * with the key piped through the real key reader. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const KEY = 'phx_LEAKTEST_0123456789';
const NOW = new Date('2026-11-17T03:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const PROJECT = '12345';
// Opaque ids of the shape the app stores: 24 hex characters.
const DID = {
  proven: 'aaaaaaaaaaaaaaaaaaaaaa01',
  erroring: 'aaaaaaaaaaaaaaaaaaaaaa02',
  fresh: 'aaaaaaaaaaaaaaaaaaaaaa03',
  failed: 'aaaaaaaaaaaaaaaaaaaaaa04',
  tombstone: 'aaaaaaaaaaaaaaaaaaaaaa05',
  verified: 'aaaaaaaaaaaaaaaaaaaaaa06',
};
const UUID_PROVEN = '11111111-1111-4111-8111-111111111111';
const UUID_FRESH = '22222222-2222-4222-8222-222222222222';

type Seen = { method: string; path: string; authorization: string | undefined };

describeLocalMongo('posthog-deletion-drain command on a real MongoDB', () => {
  jest.setTimeout(120_000);
  const database = `drain_command_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let deletions: Model<PosthogPersonDeletionDocument>;
  let adapter: MongoPosthogPersonDeletionAdapter;
  let provider: Server;
  let seen: Seen[];
  const savedHost = process.env.POSTHOG_HOST;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    deletions = connection.model(
      PosthogPersonDeletion.name,
      PosthogPersonDeletionSchema,
    ) as never;
    await deletions.createCollection();
    await deletions.createIndexes();
    adapter = new MongoPosthogPersonDeletionAdapter(deletions);

    // The three endpoints the service calls, answered from the distinct id.
    provider = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      seen.push({
        method: req.method ?? '',
        path: url.pathname,
        authorization: req.headers.authorization,
      });
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const base = `/api/projects/${PROJECT}/persons/`;
      if (req.method === 'GET' && url.pathname === base) {
        const distinctId = url.searchParams.get('distinct_id');
        if (distinctId === DID.erroring) return send(500, {});
        if (distinctId === DID.fresh) {
          return send(200, { results: [{ uuid: UUID_FRESH }] });
        }
        return send(200, { results: [] });
      }
      if (req.method === 'POST' && url.pathname === `${base}bulk_delete/`) {
        req.resume();
        req.on('end', () =>
          send(202, {
            persons_found: 1,
            persons_queued_for_deletion: 1,
            events_queued_for_deletion: true,
            deletion_errors: [],
          }),
        );
        return;
      }
      if (req.method === 'GET' && url.pathname === `${base}deletion_status/`) {
        return send(200, {
          results: [
            {
              person_uuid: url.searchParams.get('person_uuid'),
              status: 'completed',
              created_at: new Date(NOW.getTime() - 3_600_000).toISOString(),
            },
          ],
        });
      }
      return send(404, {});
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, '127.0.0.1', resolve),
    );
    process.env.POSTHOG_HOST = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (savedHost === undefined) delete process.env.POSTHOG_HOST;
    else process.env.POSTHOG_HOST = savedHost;
    await new Promise<void>((resolve) => provider?.close(() => resolve()));
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  beforeEach(async () => {
    seen = [];
    await deletions.deleteMany({});
    // Waiting, oldest first: a row asked long ago with a person stored, a row
    // whose lookup the provider answers with 500, and a row never asked.
    await adapter.enqueue({
      distinctId: DID.proven,
      now: new Date(NOW.getTime() - 20 * DAY),
    });
    await deletions.updateOne(
      { distinct_id: DID.proven },
      {
        $set: {
          vendor_job_id: `requested:${new Date(NOW.getTime() - 19 * DAY).toISOString()}`,
          vendor_person_uuids: [UUID_PROVEN],
          vendor_person_requested_at: new Date(NOW.getTime() - 19 * DAY),
          vendor_requests_sent: 1,
          vendor_answers_read: 1,
          vendor_receipt: {
            persons_found: 1,
            persons_queued_for_deletion: 1,
            events_queued_for_deletion: true,
          },
        },
      },
    );
    await adapter.enqueue({
      distinctId: DID.erroring,
      now: new Date(NOW.getTime() - 3 * DAY),
    });
    await adapter.enqueue({
      distinctId: DID.fresh,
      now: new Date(NOW.getTime() - 1 * DAY),
    });
    // Old rows a re-arm takes: one failed with no verification, one closed by
    // the tombstone. And one closed with a proof, which it must leave alone.
    await adapter.enqueue({
      distinctId: DID.failed,
      now: new Date(NOW.getTime() - 40 * DAY),
    });
    await deletions.updateOne(
      { distinct_id: DID.failed },
      { $set: { status: 'failed' } },
    );
    await adapter.suppress(
      DID.tombstone,
      new Date(NOW.getTime() - 30 * DAY),
      'tombstone',
    );
    await adapter.enqueue({
      distinctId: DID.verified,
      now: new Date(NOW.getTime() - 50 * DAY),
    });
    await deletions.updateOne(
      { distinct_id: DID.verified },
      {
        $set: {
          status: 'suppressed',
          verification: 'provider_completed',
          verified_at: new Date(NOW.getTime() - 49 * DAY),
        },
      },
    );
  });

  const snapshot = async () =>
    JSON.stringify(
      await deletions.find({}).sort({ distinct_id: 1 }).lean().exec(),
    );

  function drive(
    options: Omit<DrainOptions, 'max'> & { max?: number },
    key?: string,
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const input = new PassThrough();
    if (key !== undefined) input.end(key);
    const service = new PosthogPersonDeletionService(adapter);
    const run = () =>
      runDrainCommand(
        { max: 25, ...options },
        {
          port: adapter,
          advance: (now, auth) => service.advanceOne(now, auth),
          now: () => NOW,
          target: { hosts: ['127.0.0.1:27017'], database },
          env: {
            POSTHOG_PROJECT_ID: PROJECT,
            POSTHOG_HOST: process.env.POSTHOG_HOST,
          },
          // Only the local stand-in: the strict provider check is the script's.
          checkHost: (host) => host === process.env.POSTHOG_HOST,
          readKey: () =>
            readKeyFromInput(input as KeyInput, { write: () => 0 }),
          write: { out: (l) => out.push(l), err: (l) => err.push(l) },
        },
      );
    return { run, text: () => [...out, ...err].join('\n') };
  }
  const CONFIRM = `127.0.0.1:27017/${database}`;

  it('status prints the seeded numbers and writes nothing', async () => {
    const before = await snapshot();
    const d = drive({ mode: 'status', apply: false });
    expect(await d.run()).toBe(DRAIN_EXIT.done);
    const text = d.text();
    expect(text).toContain('  waiting: 3');
    expect(text).toContain('    older than 14 days: 1');
    expect(text).toContain('    asked: 1');
    expect(text).toContain('    not asked: 2');
    expect(text).toContain('  closed proven: 1');
    expect(text).toContain('  closed unchecked: 1');
    expect(text).toContain('  failed: 1');
    expect(text).toContain('rearmable now\n  failed: 1\n  closed unchecked: 1');
    expect(await snapshot()).toBe(before);
    expect(seen).toEqual([]);
  });

  it('rearm: the dry run changes no row, a wrong target changes none, apply re-arms exactly the old rows once', async () => {
    const before = await snapshot();

    const dry = drive({ mode: 'rearm', apply: false });
    expect(await dry.run()).toBe(DRAIN_EXIT.done);
    expect(dry.text()).toContain('would re-arm: failed 1, closed unchecked 1');
    expect(await snapshot()).toBe(before);

    const wrong = drive({
      mode: 'rearm',
      apply: true,
      confirmTarget: '127.0.0.1:27017/other',
    });
    expect(await wrong.run()).toBe(DRAIN_EXIT.refused);
    expect(await snapshot()).toBe(before);

    const apply = drive({ mode: 'rearm', apply: true, confirmTarget: CONFIRM });
    expect(await apply.run()).toBe(DRAIN_EXIT.done);
    expect(apply.text()).toContain('re-armed: failed 1, closed unchecked 1');
    const status = async (id: string) =>
      (await deletions.findOne({ distinct_id: id }).lean().exec())?.status;
    expect(await status(DID.failed)).toBe('pending');
    expect(await status(DID.tombstone)).toBe('pending');
    expect(await status(DID.verified)).toBe('suppressed');
    // After: five rows wait, nothing is left to re-arm.
    expect(apply.text()).toContain('queue after\n  waiting: 5');
    expect(apply.text()).toContain(
      'rearmable now\n  failed: 0\n  closed unchecked: 0',
    );

    const again = drive({ mode: 'rearm', apply: true, confirmTarget: CONFIRM });
    expect(await again.run()).toBe(DRAIN_EXIT.done);
    expect(again.text()).toContain('re-armed: failed 0, closed unchecked 0');
    expect(seen).toEqual([]);
  });

  it('run: the dry run changes no row, reads no key and calls no provider endpoint', async () => {
    const before = await snapshot();
    const d = drive({ mode: 'run', apply: false });
    expect(await d.run()).toBe(DRAIN_EXIT.done);
    expect(d.text()).toContain('waiting: 3');
    expect(await snapshot()).toBe(before);
    expect(seen).toEqual([]);
  });

  it('run --apply: the stand-in gets exactly the piped key, rows move as the outcomes say, and nothing identifying is printed', async () => {
    const d = drive(
      { mode: 'run', apply: true, confirmTarget: CONFIRM },
      `${KEY}\n`,
    );
    const code = await d.run();
    // The erroring row ends as an error, so the exit code is non-zero.
    expect(code).toBe(DRAIN_EXIT.failed);

    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) {
      expect(request.authorization).toBe(`Bearer ${KEY}`);
    }
    expect(
      seen.map((r) => `${r.method} ${r.path.split('/').slice(-2)[0]}`),
    ).toEqual(
      expect.arrayContaining([
        'GET deletion_status',
        'GET persons',
        'POST bulk_delete',
      ]),
    );

    const text = d.text();
    expect(text).toContain(`provider host: ${process.env.POSTHOG_HOST}`);
    expect(text).toContain('claims made: 3');
    expect(text).toContain('  asked: 1');
    expect(text).toContain('  proven: 1');
    expect(text).toContain('  error: 1');
    expect(text).toContain('    error class http_5xx: 1');
    expect(text).toContain('stopped: no row was due');

    const row = async (id: string) =>
      (await deletions.findOne({ distinct_id: id }).lean().exec()) as never as {
        status: string;
        verification?: string;
        error_count?: number;
        vendor_person_uuids?: string[];
        vendor_job_id?: string;
      };
    const proven = await row(DID.proven);
    expect(proven.status).toBe('suppressed');
    expect(proven.verification).toBe('provider_completed');
    const erroring = await row(DID.erroring);
    expect(erroring.status).toBe('pending');
    expect(erroring.error_count).toBe(1);
    const fresh = await row(DID.fresh);
    expect(fresh.status).toBe('pending');
    expect(fresh.vendor_person_uuids).toEqual([UUID_FRESH]);
    expect(fresh.vendor_job_id).toMatch(/^requested:/);

    expect(text).not.toContain(KEY);
    expect(text).not.toContain('LEAKTEST');
    for (const id of Object.values(DID)) expect(text).not.toContain(id);
    expect(text).not.toMatch(/[0-9a-f]{24}/i);
    expect(text).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
    expect(text).not.toContain('PostHog');
  });

  it('run --apply with the strict provider check: the stand-in is refused, no key is read, no request is sent and no row moves', async () => {
    const before = await snapshot();
    const out: string[] = [];
    const err: string[] = [];
    const readKey = jest.fn(async () => KEY);
    const service = new PosthogPersonDeletionService(adapter);
    const code = await runDrainCommand(
      { mode: 'run', apply: true, confirmTarget: CONFIRM, max: 25 },
      {
        port: adapter,
        advance: (now, auth) => service.advanceOne(now, auth),
        now: () => NOW,
        target: { hosts: ['127.0.0.1:27017'], database },
        env: {
          POSTHOG_PROJECT_ID: PROJECT,
          POSTHOG_HOST: process.env.POSTHOG_HOST,
        },
        checkHost: isProviderApiHost,
        readKey,
        write: { out: (l) => out.push(l), err: (l) => err.push(l) },
      },
    );
    expect(code).toBe(DRAIN_EXIT.refused);
    expect(readKey).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
    expect(await snapshot()).toBe(before);
    expect(err.join('\n')).toContain(
      'refused: POSTHOG_HOST resolves to http://127.0.0.1',
    );
  });
});
