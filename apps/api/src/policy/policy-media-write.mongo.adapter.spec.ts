import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { StoredMediaService } from 'src/media/stored-media.service';

import { CategoryIntegrityModule } from './category-integrity.module';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
import { MongoPolicyMediaWriteAdapter } from './policy-media-write.mongo.adapter';
import { PolicyMediaWritePort } from './policy-media-write.port';
import { PolicyMediaWriteService } from './policy-media-write.service';
import { PolicyLifecycleCommand } from './schemas/policy-lifecycle-command.schema';
import { PolicyMediaCleanup } from './schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from './schemas/policy-media-write-command.schema';

/**
 * #6462 Part 6. The adapter's model token (#6773 review L-1), the module's
 * wiring, and the query chain of each read and claim, which CI sees without a
 * replica set. Every other spec builds the adapter by hand, so a token
 * exchanged would pass them all.
 */

/**
 * The tokens a class asks for in its constructor, in parameter order. Nest
 * lists them last parameter first, so the list is sorted by `index`.
 */
const injectedTokensOf = (cls: unknown): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
      index: number;
      param: unknown;
    }[]
  )
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((dep) => dep.param);

/** The model tokens the `forFeature` modules in the module's imports provide. */
const registeredModelTokens = (): Set<unknown> =>
  new Set(
    (
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, CategoryIntegrityModule) ??
        []) as { providers?: { provide?: unknown }[] }[]
    ).flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    ),
  );

type Call = { method: string; args: unknown[] };

/**
 * A model stand-in that records each query it builds, and every link of the
 * chain the adapter calls on it. Reads answer `answer`; a write answers it
 * too, and `create` answers the rows it was given.
 */
function recordingModel(answer: unknown = null) {
  const calls: Call[] = [];
  const chained = (method: string, args: unknown[]) => {
    calls.push({ method, args });
    const query: Record<string, unknown> = {};
    for (const link of ['read', 'session', 'limit', 'lean']) {
      query[link] = (...linkArgs: unknown[]) => {
        calls.push({ method: `.${link}`, args: linkArgs });
        return query;
      };
    }
    query.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(answer).then(onFulfilled, onRejected);
    return query;
  };
  const model = {
    find: (...args: unknown[]) => chained('find', args),
    findOne: (...args: unknown[]) => chained('findOne', args),
    findOneAndUpdate: (...args: unknown[]) => chained('findOneAndUpdate', args),
    create: async (...args: unknown[]) => {
      calls.push({ method: 'create', args });
      return args[0];
    },
  };
  return { model, calls };
}

/** A token for an open transaction on a session stand-in. */
function tokenFor(session: Record<string, unknown>) {
  Object.defineProperty(session, 'transaction', {
    value: { isActive: true },
  });
  return mongoTokenFor(session as never);
}

const NOW = new Date('2026-11-18T05:00:00.000Z');
const CLAIM = {
  compensation_token: 'compensation-new',
  lease_expires_at: new Date('2026-11-18T05:02:00.000Z'),
  last_error: 'the reason',
};

describe('MongoPolicyMediaWriteAdapter wiring (#6462 Part 6)', () => {
  it('asks for the media write command model and nothing else', () => {
    expect(injectedTokensOf(MongoPolicyMediaWriteAdapter)).toEqual([
      getModelToken(PolicyMediaWriteCommand.name),
    ]);
  });

  it('the category integrity module registers the model, and provides the adapter and the port', () => {
    expect(registeredModelTokens()).toContain(
      getModelToken(PolicyMediaWriteCommand.name),
    );
    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        CategoryIntegrityModule,
      ) as unknown[]) ?? [];
    expect(providers).toContain(MongoPolicyMediaWriteAdapter);
    expect(providers).toContainEqual(
      expect.objectContaining({ provide: PolicyMediaWritePort }),
    );
  });

  it('Nest gives the adapter the media write command model, behind the port', async () => {
    // One stand-in per model name, so a field holding another model can be
    // told apart.
    const names = [
      PolicyMediaWriteCommand.name,
      PolicyMediaCleanup.name,
      PolicyLifecycleCommand.name,
    ];
    const moduleRef = await Test.createTestingModule({
      providers: [
        MongoPolicyMediaWriteAdapter,
        {
          provide: PolicyMediaWritePort,
          useExisting: MongoPolicyMediaWriteAdapter,
        },
        ...names.map((name) => ({
          provide: getModelToken(name),
          useValue: { __model: name },
        })),
      ],
    }).compile();
    const port = moduleRef.get(PolicyMediaWritePort);
    expect(port).toBeInstanceOf(MongoPolicyMediaWriteAdapter);
    expect(port).toBe(moduleRef.get(MongoPolicyMediaWriteAdapter));
    expect((port as unknown as Record<string, unknown>).commandModel).toEqual({
      __model: PolicyMediaWriteCommand.name,
    });
  });
});

describe('MongoPolicyMediaWriteAdapter queries (#6462 Part 6)', () => {
  it('the replay read asks the primary for the request key, lean, with no session', async () => {
    const { model, calls } = recordingModel();

    await new MongoPolicyMediaWriteAdapter(model as never).commandFor('key-1');

    expect(calls).toEqual([
      { method: 'findOne', args: [{ request_key: 'key-1' }] },
      { method: '.read', args: ['primary'] },
      { method: '.lean', args: [] },
    ]);
  });

  it('the attempt read asks the primary for the request, payload and attempt, lean, with no session', async () => {
    const { model, calls } = recordingModel();

    await new MongoPolicyMediaWriteAdapter(model as never).attemptCommand(
      'key-1',
      'hash-1',
      'attempt-1',
    );

    expect(calls).toEqual([
      {
        method: 'findOne',
        args: [
          {
            request_key: 'key-1',
            payload_hash: 'hash-1',
            attempt_token: 'attempt-1',
          },
        ],
      },
      { method: '.read', args: ['primary'] },
      { method: '.lean', args: [] },
    ]);
  });

  it('the stale list sends the statuses and the lease condition, then the limit, lean, with no session and no read preference', async () => {
    const { model, calls } = recordingModel([]);

    await new MongoPolicyMediaWriteAdapter(model as never).expiredCommands(
      NOW,
      7,
    );

    expect(calls).toEqual([
      {
        method: 'find',
        args: [
          {
            status: { $in: ['uploading', 'committing', 'compensating'] },
            $or: [
              { lease_expires_at: { $lte: NOW } },
              { lease_expires_at: { $exists: false } },
            ],
          },
        ],
      },
      { method: '.limit', args: [7] },
      { method: '.lean', args: [] },
    ]);
  });

  it('each read with a token reads in its session', async () => {
    const session = {};
    const tx = tokenFor(session);
    const { model, calls } = recordingModel([]);
    const adapter = new MongoPolicyMediaWriteAdapter(model as never);

    await adapter.commandFor('key-1', tx);
    await adapter.expiredCommands(NOW, 3, tx);
    await adapter.attemptCommand('key-1', 'hash-1', 'attempt-1', tx);

    const sessions = calls.filter((call) => call.method === '.session');
    expect(sessions).toHaveLength(3);
    for (const call of sessions) expect(call.args[0]).toBe(session);
  });

  it('the journal inserts one command in its session, with the fields in main order', async () => {
    const session = {};
    const tx = tokenFor(session);
    const { model, calls } = recordingModel();
    const asset = { url: 'https://media.example/x.png' };

    await new MongoPolicyMediaWriteAdapter(model as never).journalUploading(
      {
        request_key: 'key-1',
        payload_hash: 'hash-1',
        owner_type: 'offer',
        owner_id: 'owner-1',
        operation: 'offer-update',
        attempt_token: 'attempt-1',
        lease_expires_at: NOW,
        planned_assets: [
          { role: 'logo', folder: 'brands', asset: asset as never },
        ],
      },
      tx,
    );

    expect(calls).toHaveLength(1);
    const [rows, options] = calls[0].args as [
      Array<Record<string, unknown>>,
      { session: unknown },
    ];
    expect(calls[0].method).toBe('create');
    expect(options.session).toBe(session);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0])).toEqual([
      'request_key',
      'payload_hash',
      'owner_type',
      'owner_id',
      'operation',
      'status',
      'attempt_token',
      'lease_expires_at',
      'attempts',
      'planned_assets',
    ]);
    expect(rows[0]).toEqual({
      request_key: 'key-1',
      payload_hash: 'hash-1',
      owner_type: 'offer',
      owner_id: 'owner-1',
      operation: 'offer-update',
      status: 'uploading',
      attempt_token: 'attempt-1',
      lease_expires_at: NOW,
      attempts: 1,
      planned_assets: [
        { role: 'logo', folder: 'brands', asset, upload_state: 'planned' },
      ],
    });
    expect(Object.keys((rows[0].planned_assets as Array<object>)[0])).toEqual([
      'role',
      'folder',
      'asset',
      'upload_state',
    ]);
  });

  it('both claims send the compensation mark, after-image, in their session, lean', async () => {
    const session = {};
    const tx = tokenFor(session);
    const { model, calls } = recordingModel({ status: 'compensating' });
    const adapter = new MongoPolicyMediaWriteAdapter(model as never);
    const mark = {
      $set: {
        status: 'compensating',
        compensation_token: CLAIM.compensation_token,
        lease_expires_at: CLAIM.lease_expires_at,
        last_error: CLAIM.last_error,
      },
    };

    await expect(
      adapter.claimExpired(
        {
          request_key: 'key-1',
          payload_hash: 'hash-1',
          attempt_token: 'attempt-1',
          status: 'uploading',
        },
        NOW,
        CLAIM,
        tx,
      ),
    ).resolves.toBe(true);
    await expect(
      adapter.claimFailedAttempt('key-1', 'hash-1', 'attempt-1', CLAIM, tx),
    ).resolves.toBe(true);

    expect(calls).toEqual([
      {
        method: 'findOneAndUpdate',
        args: [
          {
            request_key: 'key-1',
            payload_hash: 'hash-1',
            attempt_token: 'attempt-1',
            status: 'uploading',
            $or: [
              { lease_expires_at: { $lte: NOW } },
              { lease_expires_at: { $exists: false } },
            ],
          },
          mark,
          { returnDocument: 'after', session },
        ],
      },
      { method: '.lean', args: [] },
      {
        method: 'findOneAndUpdate',
        args: [
          {
            request_key: 'key-1',
            payload_hash: 'hash-1',
            attempt_token: 'attempt-1',
            status: { $in: ['uploading', 'committing'] },
          },
          mark,
          { returnDocument: 'after', session },
        ],
      },
      { method: '.lean', args: [] },
    ]);
    expect(
      Object.keys((calls[0].args[1] as { $set: Record<string, unknown> }).$set),
    ).toEqual([
      'status',
      'compensation_token',
      'lease_expires_at',
      'last_error',
    ]);
  });

  it('a claim that matched nothing answers false', async () => {
    const tx = tokenFor({});
    const { model } = recordingModel(null);
    const adapter = new MongoPolicyMediaWriteAdapter(model as never);

    await expect(
      adapter.claimFailedAttempt('key-1', 'hash-1', 'attempt-1', CLAIM, tx),
    ).resolves.toBe(false);
    await expect(
      adapter.claimExpired(
        {
          request_key: 'key-1',
          payload_hash: 'hash-1',
          attempt_token: 'attempt-1',
          status: 'compensating',
        },
        NOW,
        CLAIM,
        tx,
      ),
    ).resolves.toBe(false);
  });
});

describe('MongoPolicyMediaWriteAdapter queries (#6462 Part 7)', () => {
  const LEASE = new Date('2026-11-18T05:02:00.000Z');

  /** The keys of a value, in the order the query sends them. */
  const keysOf = (value: unknown) => Object.keys(value as object);

  it('the upload confirm sends the plan match, the confirmed state and the lease, with the array filter, after-image, in its session, lean, in main order', async () => {
    const session = {};
    const tx = tokenFor(session);
    const { model, calls } = recordingModel({ status: 'uploading' });

    await expect(
      new MongoPolicyMediaWriteAdapter(model as never).confirmUpload(
        'key-1',
        'hash-1',
        'attempt-1',
        { role: 'logo', object_key: 'brands/key-1/logo.png' },
        LEASE,
        tx,
      ),
    ).resolves.toBe(true);

    expect(calls).toEqual([
      {
        method: 'findOneAndUpdate',
        args: [
          {
            request_key: 'key-1',
            payload_hash: 'hash-1',
            attempt_token: 'attempt-1',
            status: 'uploading',
            planned_assets: {
              $elemMatch: {
                role: 'logo',
                upload_state: 'planned',
                'asset.object_key': 'brands/key-1/logo.png',
              },
            },
          },
          {
            $set: {
              'planned_assets.$[planned].upload_state': 'confirmed',
              lease_expires_at: LEASE,
            },
          },
          {
            arrayFilters: [
              {
                'planned.role': 'logo',
                'planned.asset.object_key': 'brands/key-1/logo.png',
              },
            ],
            returnDocument: 'after',
            session,
          },
        ],
      },
      { method: '.lean', args: [] },
    ]);
    const [filter, update, options] = calls[0].args as Array<
      Record<string, any>
    >;
    expect(keysOf(filter)).toEqual([
      'request_key',
      'payload_hash',
      'attempt_token',
      'status',
      'planned_assets',
    ]);
    expect(keysOf(filter.planned_assets.$elemMatch)).toEqual([
      'role',
      'upload_state',
      'asset.object_key',
    ]);
    expect(keysOf(update.$set)).toEqual([
      'planned_assets.$[planned].upload_state',
      'lease_expires_at',
    ]);
    expect(keysOf(options)).toEqual([
      'arrayFilters',
      'returnDocument',
      'session',
    ]);
    expect(keysOf(options.arrayFilters[0])).toEqual([
      'planned.role',
      'planned.asset.object_key',
    ]);
  });

  it('the committing mark sends every plan confirmed, the status and the lease, after-image, in its session, lean, in main order', async () => {
    const session = {};
    const tx = tokenFor(session);
    const { model, calls } = recordingModel({ status: 'committing' });

    await expect(
      new MongoPolicyMediaWriteAdapter(model as never).markCommitting(
        'key-1',
        'hash-1',
        'attempt-1',
        LEASE,
        tx,
      ),
    ).resolves.toBe(true);

    expect(calls).toEqual([
      {
        method: 'findOneAndUpdate',
        args: [
          {
            request_key: 'key-1',
            payload_hash: 'hash-1',
            attempt_token: 'attempt-1',
            status: 'uploading',
            planned_assets: {
              $not: { $elemMatch: { upload_state: { $ne: 'confirmed' } } },
            },
          },
          { $set: { status: 'committing', lease_expires_at: LEASE } },
          { returnDocument: 'after', session },
        ],
      },
      { method: '.lean', args: [] },
    ]);
    const [filter, update, options] = calls[0].args as Array<
      Record<string, any>
    >;
    expect(keysOf(filter)).toEqual([
      'request_key',
      'payload_hash',
      'attempt_token',
      'status',
      'planned_assets',
    ]);
    expect(keysOf(update.$set)).toEqual(['status', 'lease_expires_at']);
    expect(keysOf(options)).toEqual(['returnDocument', 'session']);
  });

  it('the committing read asks for the committing command in its session, lean, with no read preference', async () => {
    const session = {};
    const tx = tokenFor(session);
    const row = { request_key: 'key-1', status: 'committing' };
    const { model, calls } = recordingModel(row);

    await expect(
      new MongoPolicyMediaWriteAdapter(model as never).committingCommand(
        'key-1',
        'hash-1',
        'attempt-1',
        tx,
      ),
    ).resolves.toBe(row);

    expect(calls).toEqual([
      {
        method: 'findOne',
        args: [
          {
            request_key: 'key-1',
            payload_hash: 'hash-1',
            attempt_token: 'attempt-1',
            status: 'committing',
          },
        ],
      },
      { method: '.session', args: [session] },
      { method: '.lean', args: [] },
    ]);
    expect(keysOf(calls[0].args[0])).toEqual([
      'request_key',
      'payload_hash',
      'attempt_token',
      'status',
    ]);
  });

  it('the committed mark sends the status and the owner id, then unsets the lease and the last error, after-image, in its session, lean, in main order', async () => {
    const session = {};
    const tx = tokenFor(session);
    const { model, calls } = recordingModel({ status: 'committed' });

    await expect(
      new MongoPolicyMediaWriteAdapter(model as never).markCommitted(
        'key-1',
        'hash-1',
        'attempt-1',
        'owner-1',
        tx,
      ),
    ).resolves.toBe(true);

    expect(calls).toEqual([
      {
        method: 'findOneAndUpdate',
        args: [
          {
            request_key: 'key-1',
            payload_hash: 'hash-1',
            attempt_token: 'attempt-1',
            status: 'committing',
          },
          {
            $set: { status: 'committed', response: { owner_id: 'owner-1' } },
            $unset: { lease_expires_at: 1, last_error: 1 },
          },
          { returnDocument: 'after', session },
        ],
      },
      { method: '.lean', args: [] },
    ]);
    const [filter, update, options] = calls[0].args as Array<
      Record<string, any>
    >;
    expect(keysOf(filter)).toEqual([
      'request_key',
      'payload_hash',
      'attempt_token',
      'status',
    ]);
    expect(keysOf(update)).toEqual(['$set', '$unset']);
    expect(keysOf(update.$set)).toEqual(['status', 'response']);
    expect(keysOf(update.$unset)).toEqual(['lease_expires_at', 'last_error']);
    expect(keysOf(options)).toEqual(['returnDocument', 'session']);
  });

  it('a confirm or a mark that matched nothing answers false, and a committing read that found nothing null', async () => {
    const tx = tokenFor({});
    const { model } = recordingModel(null);
    const adapter = new MongoPolicyMediaWriteAdapter(model as never);

    await expect(
      adapter.confirmUpload(
        'key-1',
        'hash-1',
        'attempt-1',
        { role: 'logo', object_key: 'brands/key-1/logo.png' },
        LEASE,
        tx,
      ),
    ).resolves.toBe(false);
    await expect(
      adapter.markCommitting('key-1', 'hash-1', 'attempt-1', LEASE, tx),
    ).resolves.toBe(false);
    await expect(
      adapter.committingCommand('key-1', 'hash-1', 'attempt-1', tx),
    ).resolves.toBeNull();
    await expect(
      adapter.markCommitted('key-1', 'hash-1', 'attempt-1', 'owner-1', tx),
    ).resolves.toBe(false);
  });
});

describe('PolicyMediaWriteService wiring (#6462 Part 7)', () => {
  it('the service asks for no model and no connection', () => {
    expect(injectedTokensOf(PolicyMediaWriteService)).toEqual([]);
  });

  it('Nest builds the service from its port, the transaction port and four services, with no model and no connection registered', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PolicyMediaWriteService,
        { provide: StoredMediaService, useValue: { __service: 'media' } },
        {
          provide: PolicyMediaAssetRegistryService,
          useValue: { __service: 'registry' },
        },
        {
          provide: PolicyMediaCleanupService,
          useValue: { __service: 'cleanup' },
        },
        {
          provide: PolicyIntegrityFenceService,
          useValue: { __service: 'fence' },
        },
        { provide: PolicyMediaWritePort, useValue: { __port: 'commands' } },
        { provide: TransactionPort, useValue: { __port: 'transactions' } },
      ],
    }).compile();

    const service = moduleRef.get(PolicyMediaWriteService) as unknown as Record<
      string,
      unknown
    >;
    expect(service.commands).toEqual({ __port: 'commands' });
    expect(service.transactions).toEqual({ __port: 'transactions' });
    expect(service.integrityFence).toEqual({ __service: 'fence' });
    expect(service).not.toHaveProperty('connection');
    expect(service).not.toHaveProperty('commandModel');
  });
});
