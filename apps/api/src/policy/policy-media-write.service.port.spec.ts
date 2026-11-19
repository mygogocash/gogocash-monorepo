import {
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import type {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
} from 'src/media/stored-media.service';

import type { PolicyMediaWriteCommandRow } from './policy-media-write.port';
import {
  PolicyMediaWriteService,
  type PolicyMediaWriteInput,
} from './policy-media-write.service';

/**
 * #6462 Part 6: how `PolicyMediaWriteService` uses `PolicyMediaWritePort`
 * and the transaction port. CI runs this; the replica-set specs and the
 * recordings show the same on MongoDB.
 */
const OWNER_ID = new Types.ObjectId('646260000000000000000c01');
const REQUEST_KEY = `offer-update:${OWNER_ID.toHexString()}:port`;
const PAYLOAD_HASH = 'a'.repeat(64);
const NOW = new Date('2026-11-18T05:00:00.000Z');
const RUN_TX: TransactionToken = { kind: 'transaction-token' };
const FENCE_TX: TransactionToken = { kind: 'transaction-token' };

/** The registry's 409 for a media URL another write registered. */
const REGISTRY_CONFLICT = {
  statusCode: 409,
  code: 'POLICY_MEDIA_ASSET_REGISTRY_CONFLICT',
  message:
    'The media URL is already registered with another identity or lifecycle state.',
};

function file(name: string): Express.Multer.File {
  return { originalname: name } as unknown as Express.Multer.File;
}

function assetFor(
  ownerKey: string,
  attemptToken: string,
): CommandOwnedStoredMediaAsset {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: attemptToken,
    url: `https://media.example/brands/${ownerKey}.png`,
    bucket: 'media',
    object_key: `brands/${ownerKey}/${'b'.repeat(64)}.png`,
    sha256: 'b'.repeat(64),
    original_name: 'logo.png',
    content_type: 'image/png',
  };
}

function storedRow(
  overrides: Partial<PolicyMediaWriteCommandRow> = {},
): PolicyMediaWriteCommandRow {
  return {
    _id: new Types.ObjectId(),
    request_key: REQUEST_KEY,
    payload_hash: PAYLOAD_HASH,
    owner_type: 'offer',
    owner_id: OWNER_ID,
    operation: 'offer-update',
    status: 'uploading',
    attempt_token: 'attempt-stored',
    attempts: 1,
    planned_assets: [],
    ...overrides,
  };
}

/** A store's own duplicate error, as a write meets it. */
function storeDuplicate(code = 11000): Error {
  return Object.assign(new Error('E11000 duplicate key'), { code });
}

function makeHarness() {
  const order: string[] = [];
  const port = {
    commandFor: jest.fn().mockResolvedValue(null),
    expiredCommands: jest.fn().mockResolvedValue([]),
    attemptCommand: jest.fn().mockResolvedValue(null),
    journalUploading: jest.fn(async () => {
      order.push('journal');
    }),
    claimExpired: jest.fn().mockResolvedValue(true),
    claimFailedAttempt: jest.fn().mockResolvedValue(true),
    // #6462 Part 7. Unused until a test lets the Put answer.
    confirmUpload: jest.fn(async () => {
      order.push('confirm');
      return true;
    }),
    markCommitting: jest.fn(async () => {
      order.push('committing');
      return true;
    }),
    committingCommand: jest.fn(async () => {
      order.push('owned');
      return storedRow({ status: 'committing' });
    }),
    markCommitted: jest.fn(async () => {
      order.push('committed');
      return true;
    }),
  };
  // One attempt by default; a test may make the store run `fn` again.
  const transactions = {
    run: jest.fn(async (fn: (tx: TransactionToken) => Promise<unknown>) =>
      fn(RUN_TX),
    ),
  };
  const media = {
    prepareCommandOwned: jest.fn(
      async (
        upload: Express.Multer.File,
        _folder: string,
        ownerKey: string,
        attemptToken: string,
      ): Promise<PreparedCommandOwnedUpload> => ({
        file: upload,
        access: 'public',
        asset: assetFor(ownerKey, attemptToken),
      }),
    ),
    putCommandOwned: jest.fn(async () => {
      order.push('put');
      throw new Error('Put response lost');
    }),
  };
  const registry = {
    registerCommandOwned: jest.fn(async () => {
      order.push('register');
      return {};
    }),
    touchAttach: jest.fn(async () => {
      order.push('touch');
      return { tracked: true };
    }),
  };
  const cleanup = {
    compensateMediaWriteCommand: jest.fn().mockResolvedValue(true),
  };
  const integrityFence = {
    assertReady: jest.fn().mockResolvedValue(undefined),
    fenceReady: jest.fn(async () => {
      order.push('fence');
    }),
    withIntegrityMutationWithTx: jest.fn(
      (fn: (tx: TransactionToken) => Promise<unknown>) => fn(FENCE_TX),
    ),
  };
  const service = new PolicyMediaWriteService(
    media as never,
    registry as never,
    cleanup as never,
    integrityFence as never,
    port as never,
    transactions as never,
  );
  return {
    service,
    port,
    transactions,
    media,
    registry,
    cleanup,
    integrityFence,
    order,
  };
}

function input(
  overrides: Partial<PolicyMediaWriteInput<{ id: string }>> = {},
): PolicyMediaWriteInput<{ id: string }> {
  return {
    requestKey: REQUEST_KEY,
    payloadHash: PAYLOAD_HASH,
    ownerType: 'offer',
    ownerId: OWNER_ID,
    operation: 'offer-update',
    uploads: [
      { role: 'logo', file: file('logo.png'), folder: MEDIA_FOLDER.BRANDS },
      {
        role: 'banner',
        file: file('banner.png'),
        folder: MEDIA_FOLDER.BRAND_BANNERS,
      },
    ],
    commit: jest.fn(),
    readCommittedOwner: jest.fn().mockResolvedValue({ id: 'owner' }),
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

describe('PolicyMediaWriteService on its port (#6462 Part 6)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('the pre-Put journal', () => {
    it('journals inside one run: the fence, then the command, then each registry row with the same token, before any Put', async () => {
      const h = makeHarness();

      await rejection(h.service.execute(input()));

      expect(h.transactions.run).toHaveBeenCalledTimes(1);
      expect(h.order.slice(0, 5)).toEqual([
        'fence',
        'journal',
        'register',
        'register',
        'put',
      ]);
      expect(h.integrityFence.fenceReady).toHaveBeenCalledWith(RUN_TX);
      const attemptToken = h.media.prepareCommandOwned.mock.calls[0][3];
      const assets = h.media.prepareCommandOwned.mock.results.map(
        (result) => result.value,
      );
      const [logo, banner] = (await Promise.all(assets)).map(
        (prepared) => (prepared as PreparedCommandOwnedUpload).asset,
      );
      expect(h.port.journalUploading).toHaveBeenCalledWith(
        {
          request_key: REQUEST_KEY,
          payload_hash: PAYLOAD_HASH,
          owner_type: 'offer',
          owner_id: OWNER_ID,
          operation: 'offer-update',
          attempt_token: attemptToken,
          lease_expires_at: new Date(NOW.getTime() + 2 * 60_000),
          planned_assets: [
            { role: 'logo', folder: MEDIA_FOLDER.BRANDS, asset: logo },
            {
              role: 'banner',
              folder: MEDIA_FOLDER.BRAND_BANNERS,
              asset: banner,
            },
          ],
        },
        RUN_TX,
      );
      expect(h.registry.registerCommandOwned.mock.calls).toEqual([
        [logo, RUN_TX],
        [banner, RUN_TX],
      ]);
    });

    it("a media URL registered to another write answers the registry's own 409, and puts nothing", async () => {
      const h = makeHarness();
      h.registry.registerCommandOwned.mockRejectedValueOnce(
        new DuplicateKeyError(undefined, { cause: storeDuplicate() }),
      );

      const refused = await rejection(h.service.execute(input()));

      expect(refused).toBeInstanceOf(ConflictException);
      expect((refused as ConflictException).getStatus()).toBe(409);
      expect((refused as ConflictException).getResponse()).toEqual(
        REGISTRY_CONFLICT,
      );
      expect((refused as ConflictException).message).toBe(
        REGISTRY_CONFLICT.message,
      );
      expect(h.media.putCommandOwned).not.toHaveBeenCalled();
    });

    it.each([11000, 11001])(
      "a request key another try journaled first answers the store's own error (code %i), and registers and puts nothing",
      async (code) => {
        const h = makeHarness();
        const raw = storeDuplicate(code);
        h.port.journalUploading.mockRejectedValueOnce(
          new DuplicateKeyError(undefined, { cause: raw }),
        );

        await expect(h.service.execute(input())).rejects.toBe(raw);

        expect(h.registry.registerCommandOwned).not.toHaveBeenCalled();
        expect(h.media.putCommandOwned).not.toHaveBeenCalled();
      },
    );

    it('a duplicate with no store error behind it leaves as it is', async () => {
      const h = makeHarness();
      const duplicate = new DuplicateKeyError();
      h.port.journalUploading.mockRejectedValueOnce(duplicate);

      await expect(h.service.execute(input())).rejects.toBe(duplicate);
    });

    it("a run the store runs again forgets the earlier attempt's registry rows: a duplicate command then answers the store's own error", async () => {
      const h = makeHarness();
      const transient = Object.assign(new Error('write conflict'), {
        code: 112,
      });
      const raw = storeDuplicate();
      // Attempt 1 reaches the registry and meets a transient conflict; the
      // store runs `fn` again, and attempt 2's command meets the duplicate.
      h.transactions.run.mockImplementationOnce(async (fn) => {
        try {
          return await fn(RUN_TX);
        } catch (error) {
          if (error !== transient) throw error;
          return fn(RUN_TX);
        }
      });
      h.registry.registerCommandOwned.mockRejectedValueOnce(transient);
      h.port.journalUploading
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new DuplicateKeyError(undefined, { cause: raw }),
        );

      await expect(h.service.execute(input())).rejects.toBe(raw);

      expect(h.port.journalUploading).toHaveBeenCalledTimes(2);
      expect(h.media.putCommandOwned).not.toHaveBeenCalled();
    });

    it("any other journal failure, and the registry's own refusal, reach the caller unchanged", async () => {
      const storeDown = Object.assign(new Error('store down'), { code: 91 });
      const h = makeHarness();
      h.port.journalUploading.mockRejectedValueOnce(storeDown);
      await expect(h.service.execute(input())).rejects.toBe(storeDown);

      const refusal = new ConflictException('registry refused');
      const second = makeHarness();
      second.registry.registerCommandOwned.mockRejectedValueOnce(refusal);
      await expect(second.service.execute(input())).rejects.toBe(refusal);
    });
  });

  describe('the expired-command recovery', () => {
    it('lists with one clock and a limit kept between 1 and 100', async () => {
      const h = makeHarness();

      for (const limit of [undefined, 0, -5, 1, 50, 100, 1000]) {
        await h.service.recoverExpiredCommands(limit);
      }

      expect(h.port.expiredCommands.mock.calls).toEqual(
        [25, 1, 1, 1, 50, 100, 100].map((limit) => [NOW, limit]),
      );
    });

    it('claims each listed command in the fence run with the clock of its list and a lease from the claim, compensates only what it claimed, and skips a command with no attempt', async () => {
      const h = makeHarness();
      const first = storedRow({
        request_key: 'key-first',
        attempt_token: 'a1',
      });
      const lost = storedRow({ request_key: 'key-lost', attempt_token: 'a2' });
      const blank = storedRow({ request_key: 'key-blank', attempt_token: '' });
      const later = new Date(NOW.getTime() + 5_000);
      // The clock moves on while the list is read: the claims keep the
      // list's `now`, and each lease runs from the claim.
      h.port.expiredCommands.mockImplementationOnce(async () => {
        jest.setSystemTime(later);
        return [first, blank, lost];
      });
      h.port.claimExpired
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      await expect(h.service.recoverExpiredCommands()).resolves.toBe(1);

      expect(h.port.claimExpired).toHaveBeenCalledTimes(2);
      const [listed, now, claim, tx] = h.port.claimExpired.mock.calls[0];
      expect(listed).toBe(first);
      expect(now).toEqual(NOW);
      expect(tx).toBe(FENCE_TX);
      expect(claim).toEqual({
        compensation_token: expect.any(String),
        lease_expires_at: new Date(later.getTime() + 60_000),
        last_error: 'Expired durable media write requires fenced compensation',
      });
      expect(h.port.claimExpired.mock.calls[1][1]).toEqual(NOW);
      expect(h.port.claimExpired.mock.calls[1][0]).toBe(lost);
      expect(h.cleanup.compensateMediaWriteCommand.mock.calls).toEqual([
        ['key-first', claim.compensation_token],
      ]);
    });

    it('a store failure of the list or of a claim reaches the caller unchanged', async () => {
      const failure = Object.assign(new Error('store down'), { code: 2 });
      const h = makeHarness();
      h.port.expiredCommands.mockRejectedValueOnce(failure);
      await expect(h.service.recoverExpiredCommands()).rejects.toBe(failure);

      h.port.expiredCommands.mockResolvedValueOnce([storedRow()]);
      h.port.claimExpired.mockRejectedValueOnce(failure);
      await expect(h.service.recoverExpiredCommands()).rejects.toBe(failure);
      expect(h.cleanup.compensateMediaWriteCommand).not.toHaveBeenCalled();
    });
  });

  describe('the failure resolution', () => {
    it('reads the attempt, claims it in the fence run, compensates it, and rethrows the failure', async () => {
      const h = makeHarness();
      h.port.attemptCommand.mockResolvedValueOnce(storedRow());

      await expect(h.service.execute(input())).rejects.toThrow(
        'Put response lost',
      );

      const attemptToken = h.media.prepareCommandOwned.mock.calls[0][3];
      expect(h.port.attemptCommand).toHaveBeenCalledWith(
        REQUEST_KEY,
        PAYLOAD_HASH,
        attemptToken,
      );
      const [key, hash, attempt, claim, tx] =
        h.port.claimFailedAttempt.mock.calls[0];
      expect([key, hash, attempt, tx]).toEqual([
        REQUEST_KEY,
        PAYLOAD_HASH,
        attemptToken,
        FENCE_TX,
      ]);
      expect(claim).toEqual({
        compensation_token: expect.any(String),
        lease_expires_at: new Date(NOW.getTime() + 2 * 60_000),
        last_error: 'Put response lost',
      });
      expect(h.cleanup.compensateMediaWriteCommand).toHaveBeenCalledWith(
        REQUEST_KEY,
        claim.compensation_token,
      );
    });

    it('a claim that lost the command compensates nothing and rethrows the failure', async () => {
      const h = makeHarness();
      h.port.attemptCommand.mockResolvedValueOnce(storedRow());
      h.port.claimFailedAttempt.mockResolvedValueOnce(false);

      await expect(h.service.execute(input())).rejects.toThrow(
        'Put response lost',
      );

      expect(h.cleanup.compensateMediaWriteCommand).not.toHaveBeenCalled();
    });

    it('a compensation that leaves its cleanup pending answers 500', async () => {
      const h = makeHarness();
      h.port.attemptCommand.mockResolvedValueOnce(storedRow());
      h.cleanup.compensateMediaWriteCommand.mockResolvedValueOnce(false);

      const failed = await rejection(h.service.execute(input()));

      expect(failed).toBeInstanceOf(InternalServerErrorException);
      expect((failed as Error).message).toBe(
        'Media write failed and durable cleanup remains pending',
      );
    });

    it('an attempt read that fails, or finds no command, answers 500 and claims nothing', async () => {
      const h = makeHarness();
      h.port.attemptCommand.mockRejectedValueOnce(new Error('primary down'));
      const unread = await rejection(h.service.execute(input()));
      expect((unread as Error).message).toBe(
        'Media write outcome is uncertain; cleanup was refused: primary down',
      );

      const missing = await rejection(makeHarness().service.execute(input()));
      expect(missing).toBeInstanceOf(InternalServerErrorException);
      expect((missing as Error).message).toBe(
        'Media write outcome is uncertain because its durable command is missing; cleanup was refused',
      );
      expect(h.port.claimFailedAttempt).not.toHaveBeenCalled();
    });

    it('a committed command answers its owner, and claims nothing', async () => {
      const h = makeHarness();
      h.port.attemptCommand.mockResolvedValueOnce(
        storedRow({ status: 'committed' }),
      );

      await expect(h.service.execute(input())).resolves.toEqual({
        id: 'owner',
      });

      expect(h.port.claimFailedAttempt).not.toHaveBeenCalled();
    });
  });

  describe('the replay read', () => {
    it('reads the request key through the port and answers a committed replay with its owner', async () => {
      const h = makeHarness();
      h.port.commandFor.mockResolvedValueOnce(
        storedRow({ status: 'committed' }),
      );

      await expect(h.service.execute(input())).resolves.toEqual({
        id: 'owner',
      });

      expect(h.port.commandFor).toHaveBeenCalledWith(REQUEST_KEY);
      expect(h.transactions.run).not.toHaveBeenCalled();
    });

    it('a store failure of the replay read reaches the caller unchanged', async () => {
      const h = makeHarness();
      const failure = Object.assign(new Error('store down'), { code: 2 });
      h.port.commandFor.mockRejectedValueOnce(failure);

      await expect(h.service.execute(input())).rejects.toBe(failure);
    });
  });

  /*
   * #6462 Part 7: the upload confirm, the committing mark and the commit, on
   * the port and the transaction port, in both shapes of the write.
   */

  /** A session stand-in with an open transaction. */
  function openSession(id: string) {
    return Object.defineProperty({ id }, 'transaction', {
      value: { isActive: true },
    });
  }

  /**
   * The harness with Puts that answer, and runs whose tokens carry a session
   * (the second run is the commit's), so `execute` can hand its owner commit
   * that session.
   */
  function committingHarness() {
    const h = makeHarness();
    const commitSession = openSession('commit-session');
    const tokens: TransactionToken[] = [];
    h.media.putCommandOwned.mockImplementation((async () => {
      h.order.push('put');
    }) as never);
    h.transactions.run.mockImplementation(async (fn) => {
      const tx = mongoTokenFor(commitSession as never);
      tokens.push(tx);
      return fn(tx);
    });
    return { ...h, commitSession, tokens };
  }

  async function preparedAssets(h: ReturnType<typeof makeHarness>) {
    const prepared = await Promise.all(
      h.media.prepareCommandOwned.mock.results.map((result) => result.value),
    );
    return prepared.map((item) => (item as PreparedCommandOwnedUpload).asset);
  }

  const ownerAnswer = { id: 'owner' };

  describe('the upload confirm and the committing mark (#6462 Part 7)', () => {
    it('confirm each object after its Put, in its own fence run, then mark the command committing in another; each lease is taken inside its run', async () => {
      const h = committingHarness();
      const clock = [1_000, 2_000, 3_000].map(
        (ms) => new Date(NOW.getTime() + ms),
      );
      // Each fence run moves the clock before its writer: a lease taken
      // before the run would carry the earlier time.
      h.integrityFence.withIntegrityMutationWithTx.mockImplementation(
        (fn: (tx: TransactionToken) => Promise<unknown>) => {
          jest.setSystemTime(clock.shift()!);
          return fn(FENCE_TX);
        },
      );

      await expect(
        h.service.execute(input({ commit: jest.fn(async () => ownerAnswer) })),
      ).resolves.toBe(ownerAnswer);

      const attemptToken = h.media.prepareCommandOwned.mock.calls[0][3];
      const [logo, banner] = await preparedAssets(h);
      const lease = (ms: number) => new Date(NOW.getTime() + ms + 2 * 60_000);
      expect(h.port.confirmUpload.mock.calls).toEqual([
        [
          REQUEST_KEY,
          PAYLOAD_HASH,
          attemptToken,
          { role: 'logo', object_key: logo.object_key },
          lease(1_000),
          FENCE_TX,
        ],
        [
          REQUEST_KEY,
          PAYLOAD_HASH,
          attemptToken,
          { role: 'banner', object_key: banner.object_key },
          lease(2_000),
          FENCE_TX,
        ],
      ]);
      expect(h.port.markCommitting.mock.calls).toEqual([
        [REQUEST_KEY, PAYLOAD_HASH, attemptToken, lease(3_000), FENCE_TX],
      ]);
      expect(
        h.integrityFence.withIntegrityMutationWithTx,
      ).toHaveBeenCalledTimes(3);
      expect(h.order.slice(4, 9)).toEqual([
        'put',
        'confirm',
        'put',
        'confirm',
        'committing',
      ]);
    });

    it('a confirm that matched nothing answers 409 "Media write ownership was lost after upload", resolves the failure with that reason, and marks nothing', async () => {
      const h = committingHarness();
      h.port.confirmUpload.mockResolvedValueOnce(false);
      h.port.attemptCommand.mockResolvedValueOnce(storedRow());

      const refused = await rejection(h.service.execute(input()));

      expect(refused).toBeInstanceOf(ConflictException);
      expect((refused as Error).message).toBe(
        'Media write ownership was lost after upload',
      );
      expect(h.port.confirmUpload).toHaveBeenCalledTimes(1);
      expect(h.port.markCommitting).not.toHaveBeenCalled();
      expect(h.port.claimFailedAttempt.mock.calls[0][3]).toMatchObject({
        last_error: 'Media write ownership was lost after upload',
      });
      expect(h.cleanup.compensateMediaWriteCommand).toHaveBeenCalledTimes(1);
    });

    it('a committing mark that matched nothing answers 409 "Media write was not fully uploaded", and opens no commit', async () => {
      const h = committingHarness();
      h.port.markCommitting.mockResolvedValueOnce(false);
      h.port.attemptCommand.mockResolvedValueOnce(storedRow());

      const refused = await rejection(h.service.execute(input()));

      expect(refused).toBeInstanceOf(ConflictException);
      expect((refused as Error).message).toBe(
        'Media write was not fully uploaded',
      );
      // The journal's run only.
      expect(h.transactions.run).toHaveBeenCalledTimes(1);
      expect(h.port.committingCommand).not.toHaveBeenCalled();
    });

    it('a store failure of a confirm or of the mark reaches the failure resolution unchanged', async () => {
      const failure = Object.assign(new Error('refused'), { code: 121 });
      for (const method of ['confirmUpload', 'markCommitting'] as const) {
        const h = committingHarness();
        h.port[method].mockRejectedValueOnce(failure);
        h.port.attemptCommand.mockResolvedValueOnce(storedRow());

        await expect(h.service.execute(input())).rejects.toBe(failure);

        expect(h.port.claimFailedAttempt.mock.calls[0][3]).toMatchObject({
          last_error: 'refused',
        });
      }
    });
  });

  describe('the commit (#6462 Part 7)', () => {
    it("execute: one run holds the fence, the committing read, each object's touch, the owner commit with the run's session, and the committed mark with the owner id as text", async () => {
      const h = committingHarness();
      const commit = jest.fn(async () => {
        h.order.push('owner');
        return ownerAnswer;
      });

      await expect(h.service.execute(input({ commit }))).resolves.toBe(
        ownerAnswer,
      );

      expect(h.transactions.run).toHaveBeenCalledTimes(2);
      const commitTx = h.tokens[1];
      const attemptToken = h.media.prepareCommandOwned.mock.calls[0][3];
      const [logo, banner] = await preparedAssets(h);
      expect(h.integrityFence.fenceReady).toHaveBeenLastCalledWith(commitTx);
      expect(h.port.committingCommand.mock.calls).toEqual([
        [REQUEST_KEY, PAYLOAD_HASH, attemptToken, commitTx],
      ]);
      expect(h.registry.touchAttach.mock.calls).toEqual([
        [logo.url, commitTx],
        [banner.url, commitTx],
      ]);
      expect(commit).toHaveBeenCalledWith({ logo, banner }, h.commitSession);
      expect(h.port.markCommitted.mock.calls).toEqual([
        [
          REQUEST_KEY,
          PAYLOAD_HASH,
          attemptToken,
          OWNER_ID.toHexString(),
          commitTx,
        ],
      ]);
      expect(h.order.slice(-6)).toEqual([
        'fence',
        'owned',
        'touch',
        'touch',
        'owner',
        'committed',
      ]);
      expect(h.port.attemptCommand).not.toHaveBeenCalled();
    });

    it("executeWithTx: the owner commit gets the run's token, not a session", async () => {
      const h = committingHarness();
      const commit = jest.fn(
        async (_assets: unknown, _tx: TransactionToken) => ownerAnswer,
      );

      await expect(
        h.service.executeWithTx({ ...input(), commit }),
      ).resolves.toBe(ownerAnswer);

      const [logo, banner] = await preparedAssets(h);
      expect(commit).toHaveBeenCalledWith({ logo, banner }, h.tokens[1]);
      expect(h.port.markCommitted).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['execute', 'execute'],
      ['executeWithTx', 'executeWithTx'],
    ] as const)(
      '%s: a committing read that finds nothing answers 409 "Media write attempt is no longer owned" before any touch or owner commit',
      async (_shape, method) => {
        const h = committingHarness();
        h.port.committingCommand.mockResolvedValueOnce(null);
        h.port.attemptCommand.mockResolvedValueOnce(storedRow());
        const commit = jest.fn(async () => ownerAnswer);

        const refused = await rejection(
          h.service[method]({ ...input(), commit } as never),
        );

        expect(refused).toBeInstanceOf(ConflictException);
        expect((refused as Error).message).toBe(
          'Media write attempt is no longer owned',
        );
        expect(h.registry.touchAttach).not.toHaveBeenCalled();
        expect(commit).not.toHaveBeenCalled();
        expect(h.port.markCommitted).not.toHaveBeenCalled();
      },
    );

    it('a committed mark that matched nothing answers 409 "Media write was lost before commit", after the owner commit ran', async () => {
      const h = committingHarness();
      h.port.markCommitted.mockResolvedValueOnce(false);
      h.port.attemptCommand.mockResolvedValueOnce(
        storedRow({ status: 'committing' }),
      );
      const commit = jest.fn(async () => ownerAnswer);

      const refused = await rejection(h.service.execute(input({ commit })));

      expect(refused).toBeInstanceOf(ConflictException);
      expect((refused as Error).message).toBe(
        'Media write was lost before commit',
      );
      expect(commit).toHaveBeenCalledTimes(1);
      expect(h.port.claimFailedAttempt).toHaveBeenCalledTimes(1);
    });

    it('an owner commit that answers nothing: the run commits, then the committed owner is read from the primary', async () => {
      const h = committingHarness();
      h.port.attemptCommand.mockResolvedValueOnce(
        storedRow({ status: 'committed' }),
      );
      const readCommittedOwner = jest.fn().mockResolvedValue(ownerAnswer);

      await expect(
        h.service.execute(
          input({
            commit: jest.fn(async () => undefined as never),
            readCommittedOwner,
          }),
        ),
      ).resolves.toBe(ownerAnswer);

      expect(h.port.markCommitted).toHaveBeenCalledTimes(1);
      expect(readCommittedOwner).toHaveBeenCalledTimes(1);
      expect(h.port.claimFailedAttempt).not.toHaveBeenCalled();
    });

    it('a store that runs the commit again runs the owner commit again, and the answer of the attempt that committed is the one returned', async () => {
      const h = committingHarness();
      const transient = Object.assign(new Error('write conflict'), {
        code: 112,
      });
      h.transactions.run.mockImplementation(async (fn) => {
        const tx = mongoTokenFor(h.commitSession as never);
        h.tokens.push(tx);
        try {
          return await fn(tx);
        } catch (error) {
          if (error !== transient) throw error;
          const again = mongoTokenFor(h.commitSession as never);
          h.tokens.push(again);
          return fn(again);
        }
      });
      h.port.markCommitted.mockRejectedValueOnce(transient);
      const second = { id: 'the second attempt' };
      const commit = jest
        .fn()
        .mockResolvedValueOnce({ id: 'the first attempt' })
        .mockResolvedValueOnce(second);

      await expect(h.service.execute(input({ commit }))).resolves.toBe(second);

      expect(commit).toHaveBeenCalledTimes(2);
      expect(h.port.committingCommand).toHaveBeenCalledTimes(2);
      expect(h.registry.touchAttach).toHaveBeenCalledTimes(4);
      expect(h.port.markCommitted).toHaveBeenCalledTimes(2);
    });
  });

  describe('a duplicate key that ends the commit (#6462 Part 7)', () => {
    /**
     * The harness on the real transaction adapter over a session stand-in,
     * so a raw duplicate leaving the run arrives as `DuplicateKeyError`, as
     * on MongoDB.
     */
    function realRunHarness() {
      const h = makeHarness();
      h.media.putCommandOwned.mockImplementation((async () => {
        h.order.push('put');
      }) as never);
      const session = {
        withTransaction: async (work: () => Promise<unknown>) => {
          await work();
        },
        endSession: async () => undefined,
      };
      const run = new MongoTransactionAdapter({
        startSession: async () => session,
      } as never);
      h.transactions.run.mockImplementation((fn) => run.run(fn));
      h.port.attemptCommand.mockResolvedValue(
        storedRow({ status: 'committing' }),
      );
      return { ...h, session };
    }

    it.each([
      ['code 11000', () => storeDuplicate(11000)],
      ['code 11001', () => storeDuplicate(11001)],
      [
        'writeErrors only',
        () =>
          Object.assign(new Error('E11000 in a bulk write'), {
            writeErrors: [{ code: 11000 }],
          }),
      ],
    ])(
      'execute: a raw duplicate from the owner commit (%s) leaves as the store threw it: the failure resolution stores its message and the caller gets that object',
      async (_case, make) => {
        const h = realRunHarness();
        const raw = make();
        const commit = jest.fn(async () => {
          throw raw;
        });

        await expect(h.service.execute(input({ commit }))).rejects.toBe(raw);

        expect(h.port.claimFailedAttempt.mock.calls[0][3]).toMatchObject({
          last_error: raw.message,
        });
        expect(h.cleanup.compensateMediaWriteCommand).toHaveBeenCalledTimes(1);
      },
    );

    it("executeWithTx: the same duplicate reaches the caller as DuplicateKeyError, its cause the store's error", async () => {
      const h = realRunHarness();
      const raw = storeDuplicate();
      const commit = jest.fn(async () => {
        throw raw;
      });

      const refused = await rejection(
        h.service.executeWithTx({ ...input(), commit }),
      );

      expect(refused).toBeInstanceOf(DuplicateKeyError);
      expect((refused as DuplicateKeyError).cause).toBe(raw);
      expect(h.port.claimFailedAttempt.mock.calls[0][3]).toMatchObject({
        last_error:
          'A unique key refused the write, so the transaction is over.',
      });
    });

    it('execute: a duplicate the registry touch ends the run with leaves as its store error, as the session touch answered', async () => {
      const h = realRunHarness();
      const raw = storeDuplicate();
      h.registry.touchAttach.mockRejectedValueOnce(
        new DuplicateKeyError(undefined, { cause: raw }),
      );

      await expect(h.service.execute(input())).rejects.toBe(raw);
    });

    it('execute: only a duplicate is given back as its cause; another error that carries a cause leaves whole', async () => {
      const h = realRunHarness();
      const inner = new Error('the reason behind it');
      const failure = Object.assign(new Error('the owner write failed'), {
        cause: inner,
      });
      const commit = jest.fn(async () => {
        throw failure;
      });

      await expect(h.service.execute(input({ commit }))).rejects.toBe(failure);

      expect(h.port.claimFailedAttempt.mock.calls[0][3]).toMatchObject({
        last_error: 'the owner write failed',
      });
    });

    it('execute: a duplicate with no store error behind it leaves as it is', async () => {
      const h = realRunHarness();
      const duplicate = new DuplicateKeyError();
      h.registry.touchAttach.mockRejectedValueOnce(duplicate);

      await expect(h.service.execute(input())).rejects.toBe(duplicate);
    });

    it.each([
      ['a 409 of its own', () => new ConflictException('the slug is taken')],
      ['a plain error', () => new Error('the owner write failed')],
      [
        'a store error that is not a duplicate',
        () => Object.assign(new Error('validation failed'), { code: 121 }),
      ],
    ])(
      'both shapes: %s from the owner commit leaves unchanged',
      async (_case, make) => {
        for (const method of ['execute', 'executeWithTx'] as const) {
          const h = realRunHarness();
          const failure = make();
          const commit = jest.fn(async () => {
            throw failure;
          });

          await expect(
            h.service[method]({ ...input(), commit } as never),
          ).rejects.toBe(failure);
        }
      },
    );
  });
});
