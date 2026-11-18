import {
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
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
    {} as never,
    {} as never,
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
});
