import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  PolicyMediaWriteCompensationClaim,
  PolicyMediaWriteJournalEntry,
  PolicyMediaWritePort,
  PolicyMediaWriteRecoveryFence,
} from './policy-media-write.port';

/**
 * The contract every `PolicyMediaWritePort` adapter keeps (#6462 Part 6).
 * The MongoDB adapter runs it on a replica set and on the in-memory store.
 * No test names a store's error class: a database failure carries a numeric
 * code, and "not implemented" does not.
 *
 * Rule 7 rows: each filter predicate has a decoy that differs in it alone,
 * each value of an `$in` and each branch of the lease `$or` has a row that
 * matches only through it, the list's limit is pinned with limit + 1 rows,
 * and every write checks the rows it must leave alone. Every write inside a
 * run rolls back with it, a claim made twice at once lands once, and a
 * taken request key ends the run with `DuplicateKeyError`.
 *
 * #6462 Part 7 adds the upload confirm, the committing mark, the committing
 * read and the committed mark, with the same rows: for the confirm also
 * each clause of its plan match (role, `planned`, object key) and a plan
 * beside it that shares only the role or only the key; for the committing
 * mark a plan still `planned`, a plan with no state, no plan and no plan
 * list. Each of them refused by a broken store rejects the run in one
 * attempt, so a swallowed failure fails at once on MongoDB too.
 */
export interface PolicyMediaWriteContractHarness {
  port(): PolicyMediaWritePort;
  transactions(): TransactionPort;
  /** Every read fails and every write is refused. */
  brokenPort(): PolicyMediaWritePort;
  reset(): Promise<void>;
  /** A new id of the kind the store keeps. */
  newId(): unknown;
  /** Whether two ids name the same row. */
  sameId(left: unknown, right: unknown): boolean;
  /** Stores commands exactly as given, outside the port. */
  storeCommands(rows: Array<Record<string, unknown>>): Promise<void>;
  /**
   * Every command as stored, read outside the port, without the store's own
   * bookkeeping (creation and update times, version).
   */
  commandRows(): Promise<Array<Record<string, unknown>>>;
}

const PG_SQLSTATE_RE = /^[0-9A-Z]{5}$/;

function storeCode(error: unknown): number | string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if ('code' in current) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === 'number') return code;
      if (typeof code === 'string' && PG_SQLSTATE_RE.test(code)) return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(storeCode(error)).toBeDefined();
    return;
  }
  throw new Error('the store failure was swallowed');
}

const NOW = new Date('2026-11-18T05:00:00.000Z');
const MINUTE = 60_000;
const BEFORE_NOW = new Date(NOW.getTime() - MINUTE);
const AFTER_NOW = new Date(NOW.getTime() + MINUTE);
const REQUEST = 'offer-update:contract-request:media';
const PAYLOAD = 'c'.repeat(64);
const ATTEMPT = 'attempt-contract';

const CLAIM: PolicyMediaWriteCompensationClaim = {
  compensation_token: 'compensation-new',
  lease_expires_at: new Date(NOW.getTime() + 2 * MINUTE),
  last_error: 'the claim reason',
};

function asset(role: string): CommandOwnedStoredMediaAsset {
  const sha = (role === 'logo' ? 'a' : 'b').repeat(64);
  const ownerKey = `${REQUEST}:${role}`;
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: ATTEMPT,
    url: `https://media.example/brands/${ownerKey}.png`,
    bucket: 'media',
    object_key: `brands/${ownerKey}/${sha}.png`,
    sha256: sha,
    original_name: `${role}.png`,
    content_type: 'image/png',
  };
}

/** The listed fields of a command, as the recovery read them. */
function listedOf(row: Record<string, unknown>): PolicyMediaWriteRecoveryFence {
  return {
    request_key: row.request_key as string,
    payload_hash: row.payload_hash as string,
    attempt_token: row.attempt_token as string,
    status: row.status as PolicyMediaWriteRecoveryFence['status'],
    ...(row.compensation_token === undefined
      ? {}
      : { compensation_token: row.compensation_token as string }),
  };
}

/** A stored row without its id. */
function withoutId(row: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...row };
  delete copy._id;
  return copy;
}

export function describePolicyMediaWritePortContract(
  name: string,
  makeHarness: () => PolicyMediaWriteContractHarness,
): void {
  describe(`PolicyMediaWritePort contract: ${name}`, () => {
    let harness: PolicyMediaWriteContractHarness;
    let ownerId: unknown;

    beforeAll(() => {
      harness = makeHarness();
    });

    beforeEach(async () => {
      await harness.reset();
      ownerId = harness.newId();
    });

    /** A stored command; `undefined` in `overrides` leaves the field out. */
    function command(
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      const row: Record<string, unknown> = {
        _id: harness.newId(),
        request_key: REQUEST,
        payload_hash: PAYLOAD,
        owner_type: 'offer',
        owner_id: ownerId,
        operation: 'offer-update',
        status: 'uploading',
        attempt_token: ATTEMPT,
        lease_expires_at: BEFORE_NOW,
        attempts: 1,
        planned_assets: [],
        ...overrides,
      };
      return Object.fromEntries(
        Object.entries(row).filter(([, value]) => value !== undefined),
      );
    }

    async function rowOf(
      row: Record<string, unknown>,
    ): Promise<Record<string, unknown> | undefined> {
      return (await harness.commandRows()).find((stored) =>
        harness.sameId(stored._id, row._id),
      );
    }

    async function expectUnchanged(
      rows: Array<Record<string, unknown>>,
    ): Promise<void> {
      for (const row of rows) {
        expect(await rowOf(row)).toEqual(row);
      }
    }

    function entry(
      overrides: Partial<PolicyMediaWriteJournalEntry> = {},
    ): PolicyMediaWriteJournalEntry {
      return {
        request_key: REQUEST,
        payload_hash: PAYLOAD,
        owner_type: 'offer',
        owner_id: ownerId,
        operation: 'offer-update',
        attempt_token: ATTEMPT,
        lease_expires_at: AFTER_NOW,
        planned_assets: [
          { role: 'logo', folder: 'brands', asset: asset('logo') },
          { role: 'banner', folder: 'brand-banners', asset: asset('banner') },
        ],
        ...overrides,
      };
    }

    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      harness.transactions().run(fn);

    describe('commandFor', () => {
      it('answers the command stored under the request key as a plain row', async () => {
        const wanted = command({ status: 'committed' });
        await harness.storeCommands([
          command({ request_key: `${REQUEST}:other`, attempt_token: 'x' }),
          wanted,
        ]);

        const found = await harness.port().commandFor(REQUEST);

        expectPlainRow(found);
        expect(found).toEqual(wanted);
      });

      it('a command under another request key answers null', async () => {
        await harness.storeCommands([
          command({ request_key: `${REQUEST}:other` }),
        ]);

        await expect(harness.port().commandFor(REQUEST)).resolves.toBeNull();
      });

      it('answers null when no command is stored', async () => {
        await expect(harness.port().commandFor(REQUEST)).resolves.toBeNull();
      });

      it("inside a run, it sees the run's own new command", async () => {
        const found = await run(async (tx) => {
          await harness.port().journalUploading(entry(), tx);
          return harness.port().commandFor(REQUEST, tx);
        });

        expect(found).toMatchObject({
          request_key: REQUEST,
          status: 'uploading',
        });
      });

      it('a broken store throws', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().commandFor(REQUEST),
        );
      });
    });

    describe('expiredCommands', () => {
      // Each status of the `$in` and each branch of the lease `$or` has a row
      // that matches only through it.
      const EXPIRED: Array<[string, Record<string, unknown>]> = [
        [
          'uploading, its lease out before now',
          { status: 'uploading', lease_expires_at: BEFORE_NOW },
        ],
        [
          'committing, its lease out at now',
          { status: 'committing', lease_expires_at: NOW },
        ],
        [
          'compensating, its lease out before now',
          { status: 'compensating', lease_expires_at: BEFORE_NOW },
        ],
        [
          'uploading with no lease',
          { status: 'uploading', lease_expires_at: undefined },
        ],
      ];
      const KEPT: Array<[string, Record<string, unknown>]> = [
        [
          'committed, its lease out',
          { status: 'committed', lease_expires_at: BEFORE_NOW },
        ],
        [
          'failed, its lease out',
          { status: 'failed', lease_expires_at: BEFORE_NOW },
        ],
        [
          'committed with no lease',
          { status: 'committed', lease_expires_at: undefined },
        ],
        [
          'uploading, its lease out after now',
          { status: 'uploading', lease_expires_at: AFTER_NOW },
        ],
        [
          'compensating, its lease out after now',
          { status: 'compensating', lease_expires_at: AFTER_NOW },
        ],
      ];

      function rowsFor(
        cases: Array<[string, Record<string, unknown>]>,
        prefix: string,
      ): Array<Record<string, unknown>> {
        return cases.map(([, overrides], index) =>
          command({
            request_key: `${REQUEST}:${prefix}-${index}`,
            ...overrides,
          }),
        );
      }

      it('answers each expired status, a lease that runs out at now and a command with no lease, as plain rows, and none of the decoys', async () => {
        const expired = rowsFor(EXPIRED, 'expired');
        await harness.storeCommands([...rowsFor(KEPT, 'kept'), ...expired]);

        const found = await harness.port().expiredCommands(NOW, 100);

        expectPlainRow(found);
        expect(found.map((row) => row.request_key as string).sort()).toEqual(
          expired.map((row) => row.request_key as string).sort(),
        );
        for (const row of expired) {
          expect(
            found.find(
              (candidate) => candidate.request_key === row.request_key,
            ),
          ).toEqual(row);
        }
      });

      it.each(EXPIRED)(
        'a command %s is listed on its own',
        async (_case, overrides) => {
          const row = command(overrides);
          await harness.storeCommands([row]);

          const found = await harness.port().expiredCommands(NOW, 100);

          expect(found).toEqual([row]);
        },
      );

      it.each(KEPT)(
        'a command %s is never listed',
        async (_case, overrides) => {
          await harness.storeCommands([command(overrides)]);

          await expect(
            harness.port().expiredCommands(NOW, 100),
          ).resolves.toEqual([]);
        },
      );

      it('answers at most limit rows', async () => {
        await harness.storeCommands(rowsFor(EXPIRED.slice(0, 3), 'limit'));

        await expect(
          harness.port().expiredCommands(NOW, 2),
        ).resolves.toHaveLength(2);
        await expect(
          harness.port().expiredCommands(NOW, 1),
        ).resolves.toHaveLength(1);
        await expect(
          harness.port().expiredCommands(NOW, 3),
        ).resolves.toHaveLength(3);
      });

      it("inside a run, it sees the run's own new command", async () => {
        const found = await run(async (tx) => {
          await harness
            .port()
            .journalUploading(entry({ lease_expires_at: BEFORE_NOW }), tx);
          return harness.port().expiredCommands(NOW, 100, tx);
        });

        expect(found.map((row) => row.request_key)).toEqual([REQUEST]);
      });

      it('a broken store throws', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().expiredCommands(NOW, 25),
        );
      });
    });

    describe('attemptCommand', () => {
      it.each([
        'uploading',
        'committing',
        'compensating',
        'committed',
        'failed',
      ])(
        'answers the command of the request, payload and attempt as a plain row while it is %s',
        async (status) => {
          const wanted = command({ status });
          await harness.storeCommands([
            command({ request_key: `${REQUEST}:other` }),
            wanted,
          ]);

          const found = await harness
            .port()
            .attemptCommand(REQUEST, PAYLOAD, ATTEMPT);

          expectPlainRow(found);
          expect(found).toEqual(wanted);
        },
      );

      it.each([
        ['request key', { request_key: `${REQUEST}:other` }],
        ['payload hash', { payload_hash: 'd'.repeat(64) }],
        ['attempt token', { attempt_token: 'attempt-other' }],
      ])(
        'a command that differs only in its %s answers null',
        async (_field, overrides) => {
          await harness.storeCommands([command(overrides)]);

          await expect(
            harness.port().attemptCommand(REQUEST, PAYLOAD, ATTEMPT),
          ).resolves.toBeNull();
        },
      );

      it("inside a run, it sees the run's own new command", async () => {
        const found = await run(async (tx) => {
          await harness.port().journalUploading(entry(), tx);
          return harness.port().attemptCommand(REQUEST, PAYLOAD, ATTEMPT, tx);
        });

        expect(found).toMatchObject({ attempt_token: ATTEMPT });
      });

      it('a broken store throws', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().attemptCommand(REQUEST, PAYLOAD, ATTEMPT),
        );
      });
    });

    describe('journalUploading', () => {
      it('stores the command uploading, on its first attempt, with every plan planned, and nothing else', async () => {
        const other = command({ request_key: `${REQUEST}:other` });
        await harness.storeCommands([other]);

        await run((tx) => harness.port().journalUploading(entry(), tx));

        const rows = await harness.commandRows();
        expect(rows).toHaveLength(2);
        const stored = rows.find((row) => row.request_key === REQUEST)!;
        expect(harness.sameId(stored.owner_id, ownerId)).toBe(true);
        expect(withoutId({ ...stored, owner_id: 'the owner' })).toEqual({
          request_key: REQUEST,
          payload_hash: PAYLOAD,
          owner_type: 'offer',
          owner_id: 'the owner',
          operation: 'offer-update',
          status: 'uploading',
          attempt_token: ATTEMPT,
          lease_expires_at: AFTER_NOW,
          attempts: 1,
          planned_assets: [
            {
              role: 'logo',
              folder: 'brands',
              asset: asset('logo'),
              upload_state: 'planned',
            },
            {
              role: 'banner',
              folder: 'brand-banners',
              asset: asset('banner'),
              upload_state: 'planned',
            },
          ],
        });
        expect(Object.keys(withoutId(stored)).sort()).toEqual([
          'attempt_token',
          'attempts',
          'lease_expires_at',
          'operation',
          'owner_id',
          'owner_type',
          'payload_hash',
          'planned_assets',
          'request_key',
          'status',
        ]);
        await expectUnchanged([other]);
      });

      it('a write with no plan stores an empty plan list', async () => {
        await run((tx) =>
          harness
            .port()
            .journalUploading(
              entry({ operation: 'offer-create', planned_assets: [] }),
              tx,
            ),
        );

        const [stored] = await harness.commandRows();
        expect(stored).toMatchObject({
          operation: 'offer-create',
          planned_assets: [],
        });
      });

      it('leaves no command when its run throws after it', async () => {
        const failure = new Error('the run failed after the journal');

        await expect(
          run(async (tx) => {
            await harness.port().journalUploading(entry(), tx);
            throw failure;
          }),
        ).rejects.toBe(failure);

        await expect(harness.commandRows()).resolves.toEqual([]);
      });

      it('a request key already stored ends the run with DuplicateKeyError, the token refuses any further use, and the stored command is unchanged', async () => {
        const stored = command({ attempt_token: 'attempt-first' });
        await harness.storeCommands([stored]);
        let caught: unknown;
        let reuse: unknown;

        await expect(
          run(async (tx) => {
            try {
              await harness.port().journalUploading(entry(), tx);
            } catch (error) {
              caught = error;
            }
            reuse = await harness
              .port()
              .claimFailedAttempt(REQUEST, PAYLOAD, 'attempt-first', CLAIM, tx)
              .catch((error: unknown) => error);
          }),
        ).rejects.toBeInstanceOf(DuplicateKeyError);

        expect(caught).toBeInstanceOf(DuplicateKeyError);
        expect(reuse).toBe(caught);
        await expect(harness.commandRows()).resolves.toEqual([stored]);
      });

      it('a store failure that is not a duplicate stays a store failure, not DuplicateKeyError', async () => {
        let caught: unknown;

        const rejected = await run(async (tx) => {
          try {
            await harness.brokenPort().journalUploading(entry(), tx);
          } catch (error) {
            caught = error;
            throw error;
          }
        }).then(
          () => undefined,
          (error: unknown) => error,
        );

        expect(caught).toBeDefined();
        expect(rejected).toBe(caught);
        expect(caught).not.toBeInstanceOf(DuplicateKeyError);
        expect(storeCode(caught)).toBeDefined();
      });
    });

    describe('claimExpired', () => {
      const COMPENSATING = {
        status: 'compensating',
        compensation_token: 'held',
      };

      it.each([
        [
          'uploading, its lease out before now',
          { lease_expires_at: BEFORE_NOW },
        ],
        [
          'committing, its lease out at now',
          { status: 'committing', lease_expires_at: NOW },
        ],
        ['compensating with the listed token', COMPENSATING],
        ['compensating with no token', { status: 'compensating' }],
        ['uploading with no lease', { lease_expires_at: undefined }],
      ])(
        'claims a command %s: it becomes compensating with the claim, and nothing else changes',
        async (_case, overrides) => {
          const target = command(overrides);
          const other = command({ request_key: `${REQUEST}:other` });
          await harness.storeCommands([target, other]);

          const claimed = await run((tx) =>
            harness.port().claimExpired(listedOf(target), NOW, CLAIM, tx),
          );

          expect(claimed).toBe(true);
          expect(await rowOf(target)).toEqual({
            ...target,
            status: 'compensating',
            compensation_token: CLAIM.compensation_token,
            lease_expires_at: CLAIM.lease_expires_at,
            last_error: CLAIM.last_error,
          });
          await expectUnchanged([other]);
        },
      );

      it.each([
        ['request key', {}, { request_key: `${REQUEST}:other` }],
        ['payload hash', {}, { payload_hash: 'd'.repeat(64) }],
        ['attempt token', {}, { attempt_token: 'attempt-other' }],
        ['status', {}, { status: 'committing' }],
        [
          'lease, which runs out after now',
          {},
          { lease_expires_at: AFTER_NOW },
        ],
        ['compensation token', COMPENSATING, { compensation_token: 'taken' }],
        [
          'compensation token, which the listed command did not have',
          { status: 'compensating' },
          { compensation_token: 'taken' },
        ],
      ])(
        'a command that differs from the listed one only in its %s changes nothing',
        async (_field, listedOverrides, storedOverrides) => {
          const listed = command(listedOverrides);
          const stored = { ...listed, ...storedOverrides };
          await harness.storeCommands([stored]);

          const claimed = await run((tx) =>
            harness.port().claimExpired(listedOf(listed), NOW, CLAIM, tx),
          );

          expect(claimed).toBe(false);
          await expectUnchanged([stored]);
        },
      );

      it('a claim inside a run that throws after it leaves the command unchanged', async () => {
        const target = command();
        await harness.storeCommands([target]);
        const failure = new Error('the run failed after the claim');

        await expect(
          run(async (tx) => {
            await harness.port().claimExpired(listedOf(target), NOW, CLAIM, tx);
            throw failure;
          }),
        ).rejects.toBe(failure);

        await expectUnchanged([target]);
      });

      it('two claims of one command at once: one lands, the other answers false', async () => {
        const target = command();
        await harness.storeCommands([target]);

        const answers = await Promise.all([
          run((tx) =>
            harness.port().claimExpired(listedOf(target), NOW, CLAIM, tx),
          ),
          run((tx) =>
            harness
              .port()
              .claimExpired(
                listedOf(target),
                NOW,
                { ...CLAIM, compensation_token: 'compensation-second' },
                tx,
              ),
          ),
        ]);

        expect([...answers].sort()).toEqual([false, true]);
        expect(await rowOf(target)).toMatchObject({ status: 'compensating' });
      });

      it('a broken store throws', async () => {
        await expectStoreFailure(() =>
          run((tx) =>
            harness
              .brokenPort()
              .claimExpired(listedOf(command()), NOW, CLAIM, tx),
          ),
        );
      });
    });

    describe('claimFailedAttempt', () => {
      it.each(['uploading', 'committing'])(
        'claims the command of the attempt while it is %s: it becomes compensating with the claim, and nothing else changes',
        async (status) => {
          const target = command({ status, lease_expires_at: AFTER_NOW });
          const other = command({ request_key: `${REQUEST}:other` });
          await harness.storeCommands([target, other]);

          const claimed = await run((tx) =>
            harness
              .port()
              .claimFailedAttempt(REQUEST, PAYLOAD, ATTEMPT, CLAIM, tx),
          );

          expect(claimed).toBe(true);
          expect(await rowOf(target)).toEqual({
            ...target,
            status: 'compensating',
            compensation_token: CLAIM.compensation_token,
            lease_expires_at: CLAIM.lease_expires_at,
            last_error: CLAIM.last_error,
          });
          await expectUnchanged([other]);
        },
      );

      it.each([
        ['request key', { request_key: `${REQUEST}:other` }],
        ['payload hash', { payload_hash: 'd'.repeat(64) }],
        ['attempt token', { attempt_token: 'attempt-other' }],
        [
          'status, compensating',
          { status: 'compensating', compensation_token: 'held' },
        ],
        ['status, committed', { status: 'committed' }],
        ['status, failed', { status: 'failed' }],
      ])(
        'a command that differs only in its %s changes nothing',
        async (_field, overrides) => {
          const stored = command(overrides);
          await harness.storeCommands([stored]);

          const claimed = await run((tx) =>
            harness
              .port()
              .claimFailedAttempt(REQUEST, PAYLOAD, ATTEMPT, CLAIM, tx),
          );

          expect(claimed).toBe(false);
          await expectUnchanged([stored]);
        },
      );

      it('a claim inside a run that throws after it leaves the command unchanged', async () => {
        const target = command();
        await harness.storeCommands([target]);
        const failure = new Error('the run failed after the claim');

        await expect(
          run(async (tx) => {
            await harness
              .port()
              .claimFailedAttempt(REQUEST, PAYLOAD, ATTEMPT, CLAIM, tx);
            throw failure;
          }),
        ).rejects.toBe(failure);

        await expectUnchanged([target]);
      });

      it('two claims of one attempt at once: one lands, the other answers false', async () => {
        const target = command();
        await harness.storeCommands([target]);

        const answers = await Promise.all([
          run((tx) =>
            harness
              .port()
              .claimFailedAttempt(REQUEST, PAYLOAD, ATTEMPT, CLAIM, tx),
          ),
          run((tx) =>
            harness
              .port()
              .claimFailedAttempt(
                REQUEST,
                PAYLOAD,
                ATTEMPT,
                { ...CLAIM, compensation_token: 'compensation-second' },
                tx,
              ),
          ),
        ]);

        expect([...answers].sort()).toEqual([false, true]);
      });

      it('a broken store throws', async () => {
        await expectStoreFailure(() =>
          run((tx) =>
            harness
              .brokenPort()
              .claimFailedAttempt(REQUEST, PAYLOAD, ATTEMPT, CLAIM, tx),
          ),
        );
      });
    });

    /** A plan as the journal stored it, with the object key given. */
    function plan(
      role: 'logo' | 'banner',
      objectKey: string,
      uploadState: string | null = 'planned',
    ): Record<string, unknown> {
      return {
        role,
        folder: role === 'logo' ? 'brands' : 'brand-banners',
        asset: { ...asset(role), object_key: objectKey },
        ...(uploadState === null ? {} : { upload_state: uploadState }),
      };
    }

    const LOGO_KEY = asset('logo').object_key;
    const BANNER_KEY = asset('banner').object_key;
    const LEASE = new Date(NOW.getTime() + 2 * MINUTE);

    /**
     * A write inside a run that the broken store refuses: the run rejects
     * with the store's error after one attempt. A failure the method swallows
     * leaves MongoDB's transaction aborted, so the commit fails as transient
     * and the store runs `fn` again; the second attempt ends the run at once
     * instead of after the driver's 120 s.
     */
    async function expectRefusedInOneAttempt(
      write: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<void> {
      let attempts = 0;
      const outcome = await run(async (tx) => {
        attempts += 1;
        if (attempts > 1) {
          throw new Error('the run ran again: the store failure was swallowed');
        }
        return write(tx);
      }).then(
        (value: unknown) => ({ answered: value }),
        (error: unknown) => ({ error }),
      );

      expect(attempts).toBe(1);
      expect(outcome).not.toHaveProperty('answered');
      expect(storeCode((outcome as { error?: unknown }).error)).toBeDefined();
    }

    // Part 6's three writes inside a run, against the same swallowed failure
    // (#6797 first pass, observation 3).
    describe('Part 6 writes refused by a broken store, in one attempt of the run', () => {
      it('journalUploading', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().journalUploading(entry(), tx),
        );
      });

      it('claimExpired', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .claimExpired(listedOf(command()), NOW, CLAIM, tx),
        );
      });

      it('claimFailedAttempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .claimFailedAttempt(REQUEST, PAYLOAD, ATTEMPT, CLAIM, tx),
        );
      });
    });

    describe('confirmUpload', () => {
      const confirmLogo = (tx: TransactionToken) =>
        harness
          .port()
          .confirmUpload(
            REQUEST,
            PAYLOAD,
            ATTEMPT,
            { role: 'logo', object_key: LOGO_KEY },
            LEASE,
            tx,
          );

      it('confirms the planned object of its role and key and renews the lease: the other plan and command stay as they were', async () => {
        const target = command({
          planned_assets: [plan('logo', LOGO_KEY), plan('banner', BANNER_KEY)],
        });
        const other = command({
          request_key: `${REQUEST}:other`,
          planned_assets: [plan('logo', LOGO_KEY)],
        });
        await harness.storeCommands([target, other]);

        const confirmed = await run(confirmLogo);

        expect(confirmed).toBe(true);
        expect(await rowOf(target)).toEqual({
          ...target,
          lease_expires_at: LEASE,
          planned_assets: [
            plan('logo', LOGO_KEY, 'confirmed'),
            plan('banner', BANNER_KEY),
          ],
        });
        await expectUnchanged([other]);
      });

      // The array filter names the role and the key: a plan that shares only
      // one of them is not the confirmed object.
      it.each([
        ['another role and the same object key', plan('banner', LOGO_KEY)],
        ['the same role and another object key', plan('logo', BANNER_KEY)],
      ])('a plan beside it with %s stays planned', async (_case, sibling) => {
        const target = command({
          planned_assets: [plan('logo', LOGO_KEY), sibling],
        });
        await harness.storeCommands([target]);

        await expect(run(confirmLogo)).resolves.toBe(true);

        expect(await rowOf(target)).toEqual({
          ...target,
          lease_expires_at: LEASE,
          planned_assets: [plan('logo', LOGO_KEY, 'confirmed'), sibling],
        });
      });

      it.each([
        ['request key', { request_key: `${REQUEST}:other` }],
        ['payload hash', { payload_hash: 'd'.repeat(64) }],
        ['attempt token', { attempt_token: 'attempt-other' }],
        ['status', { status: 'committing' }],
        ['plan role', { planned_assets: [plan('banner', LOGO_KEY)] }],
        [
          'plan state, already confirmed',
          { planned_assets: [plan('logo', LOGO_KEY, 'confirmed')] },
        ],
        ['plan object key', { planned_assets: [plan('logo', BANNER_KEY)] }],
      ])(
        'a command that differs only in its %s changes nothing',
        async (_field, overrides) => {
          const stored = command({
            planned_assets: [plan('logo', LOGO_KEY)],
            ...overrides,
          });
          await harness.storeCommands([stored]);

          await expect(run(confirmLogo)).resolves.toBe(false);

          await expectUnchanged([stored]);
        },
      );

      it('a confirm inside a run that throws after it leaves the command unchanged', async () => {
        const target = command({ planned_assets: [plan('logo', LOGO_KEY)] });
        await harness.storeCommands([target]);
        const failure = new Error('the run failed after the confirm');

        await expect(
          run(async (tx) => {
            await confirmLogo(tx);
            throw failure;
          }),
        ).rejects.toBe(failure);

        await expectUnchanged([target]);
      });

      it('two confirms of one object at once: one lands, the other answers false', async () => {
        const target = command({ planned_assets: [plan('logo', LOGO_KEY)] });
        await harness.storeCommands([target]);

        const answers = await Promise.all([run(confirmLogo), run(confirmLogo)]);

        expect([...answers].sort()).toEqual([false, true]);
        expect(await rowOf(target)).toEqual({
          ...target,
          lease_expires_at: LEASE,
          planned_assets: [plan('logo', LOGO_KEY, 'confirmed')],
        });
      });

      it('a broken store throws, in one attempt of the run', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .confirmUpload(
              REQUEST,
              PAYLOAD,
              ATTEMPT,
              { role: 'logo', object_key: LOGO_KEY },
              LEASE,
              tx,
            ),
        );
      });
    });

    describe('markCommitting', () => {
      const confirmed = [
        plan('logo', LOGO_KEY, 'confirmed'),
        plan('banner', BANNER_KEY, 'confirmed'),
      ];
      const mark = (tx: TransactionToken) =>
        harness.port().markCommitting(REQUEST, PAYLOAD, ATTEMPT, LEASE, tx);

      it.each([
        ['every plan confirmed', confirmed],
        ['no plan (a create without an upload)', []],
        ['no plan list at all', undefined],
      ])(
        'marks a command with %s committing and renews the lease: nothing else changes',
        async (_case, plans) => {
          const target = command({ planned_assets: plans });
          const other = command({
            request_key: `${REQUEST}:other`,
            planned_assets: plans,
          });
          await harness.storeCommands([target, other]);

          await expect(run(mark)).resolves.toBe(true);

          expect(await rowOf(target)).toEqual({
            ...target,
            status: 'committing',
            lease_expires_at: LEASE,
          });
          await expectUnchanged([other]);
        },
      );

      it.each([
        ['request key', { request_key: `${REQUEST}:other` }],
        ['payload hash', { payload_hash: 'd'.repeat(64) }],
        ['attempt token', { attempt_token: 'attempt-other' }],
        ['status, already committing', { status: 'committing' }],
        [
          'status, compensating',
          { status: 'compensating', compensation_token: 'held' },
        ],
        [
          'plans, one still planned',
          {
            planned_assets: [
              plan('logo', LOGO_KEY, 'confirmed'),
              plan('banner', BANNER_KEY),
            ],
          },
        ],
        [
          'plans, one with no state',
          {
            planned_assets: [
              plan('logo', LOGO_KEY, 'confirmed'),
              plan('banner', BANNER_KEY, null),
            ],
          },
        ],
      ])(
        'a command that differs only in its %s changes nothing',
        async (_field, overrides) => {
          const stored = command({ planned_assets: confirmed, ...overrides });
          await harness.storeCommands([stored]);

          await expect(run(mark)).resolves.toBe(false);

          await expectUnchanged([stored]);
        },
      );

      it('a mark inside a run that throws after it leaves the command unchanged', async () => {
        const target = command({ planned_assets: confirmed });
        await harness.storeCommands([target]);
        const failure = new Error('the run failed after the committing mark');

        await expect(
          run(async (tx) => {
            await mark(tx);
            throw failure;
          }),
        ).rejects.toBe(failure);

        await expectUnchanged([target]);
      });

      it('two marks of one command at once: one lands, the other answers false', async () => {
        const target = command({ planned_assets: confirmed });
        await harness.storeCommands([target]);

        const answers = await Promise.all([run(mark), run(mark)]);

        expect([...answers].sort()).toEqual([false, true]);
        expect(await rowOf(target)).toMatchObject({ status: 'committing' });
      });

      it('a broken store throws, in one attempt of the run', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .markCommitting(REQUEST, PAYLOAD, ATTEMPT, LEASE, tx),
        );
      });
    });

    describe('committingCommand', () => {
      const read = (tx: TransactionToken) =>
        harness.port().committingCommand(REQUEST, PAYLOAD, ATTEMPT, tx);

      it('answers the committing command of the request, payload and attempt as a plain row', async () => {
        const wanted = command({
          status: 'committing',
          lease_expires_at: AFTER_NOW,
        });
        await harness.storeCommands([
          command({ request_key: `${REQUEST}:other`, status: 'committing' }),
          wanted,
        ]);

        const found = await run(read);

        expectPlainRow(found);
        expect(found).toEqual(wanted);
      });

      it.each([
        ['request key', { request_key: `${REQUEST}:other` }],
        ['payload hash', { payload_hash: 'd'.repeat(64) }],
        ['attempt token', { attempt_token: 'attempt-other' }],
        ['status, uploading', { status: 'uploading' }],
        [
          'status, compensating',
          { status: 'compensating', compensation_token: 'held' },
        ],
        ['status, committed', { status: 'committed' }],
      ])(
        'a command that differs only in its %s answers null',
        async (_field, overrides) => {
          await harness.storeCommands([
            command({ status: 'committing', ...overrides }),
          ]);

          await expect(run(read)).resolves.toBeNull();
        },
      );

      it("inside a run, it sees the run's own committing mark", async () => {
        await harness.storeCommands([command()]);

        const found = await run(async (tx) => {
          await harness
            .port()
            .markCommitting(REQUEST, PAYLOAD, ATTEMPT, LEASE, tx);
          return read(tx);
        });

        expect(found).toMatchObject({
          status: 'committing',
          lease_expires_at: LEASE,
        });
      });

      it('a broken store throws, in one attempt of the run', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().committingCommand(REQUEST, PAYLOAD, ATTEMPT, tx),
        );
      });
    });

    describe('markCommitted', () => {
      const OWNER = 'owner-of-the-write';
      const commit = (tx: TransactionToken) =>
        harness.port().markCommitted(REQUEST, PAYLOAD, ATTEMPT, OWNER, tx);

      /** `row` committed: the owner as its response, no lease, no last error. */
      function committedFrom(
        row: Record<string, unknown>,
      ): Record<string, unknown> {
        const after: Record<string, unknown> = {
          ...row,
          status: 'committed',
          response: { owner_id: OWNER },
        };
        delete after.lease_expires_at;
        delete after.last_error;
        return after;
      }

      it.each([
        [
          'with a lease and a last error',
          { lease_expires_at: AFTER_NOW, last_error: 'an earlier note' },
        ],
        [
          'with neither',
          { lease_expires_at: undefined, last_error: undefined },
        ],
      ])(
        'marks the committing command %s committed, its response the owner id, its lease and last error gone: nothing else changes',
        async (_case, overrides) => {
          const target = command({
            status: 'committing',
            planned_assets: [plan('logo', LOGO_KEY, 'confirmed')],
            ...overrides,
          });
          const other = command({
            request_key: `${REQUEST}:other`,
            status: 'committing',
            lease_expires_at: AFTER_NOW,
          });
          await harness.storeCommands([target, other]);

          await expect(run(commit)).resolves.toBe(true);

          const stored = await rowOf(target);
          expect(stored).toEqual(committedFrom(target));
          expect(Object.keys(withoutId(stored!)).sort()).toEqual([
            'attempt_token',
            'attempts',
            'operation',
            'owner_id',
            'owner_type',
            'payload_hash',
            'planned_assets',
            'request_key',
            'response',
            'status',
          ]);
          await expectUnchanged([other]);
        },
      );

      it.each([
        ['request key', { request_key: `${REQUEST}:other` }],
        ['payload hash', { payload_hash: 'd'.repeat(64) }],
        ['attempt token', { attempt_token: 'attempt-other' }],
        ['status, uploading', { status: 'uploading' }],
        [
          'status, compensating',
          { status: 'compensating', compensation_token: 'held' },
        ],
        ['status, already committed', { status: 'committed' }],
      ])(
        'a command that differs only in its %s changes nothing',
        async (_field, overrides) => {
          const stored = command({
            status: 'committing',
            lease_expires_at: AFTER_NOW,
            ...overrides,
          });
          await harness.storeCommands([stored]);

          await expect(run(commit)).resolves.toBe(false);

          await expectUnchanged([stored]);
        },
      );

      it('a commit mark inside a run that throws after it leaves the command unchanged', async () => {
        const target = command({
          status: 'committing',
          lease_expires_at: AFTER_NOW,
        });
        await harness.storeCommands([target]);
        const failure = new Error('the run failed after the committed mark');

        await expect(
          run(async (tx) => {
            await commit(tx);
            throw failure;
          }),
        ).rejects.toBe(failure);

        await expectUnchanged([target]);
      });

      it('two commit marks of one command at once: one lands, the other answers false', async () => {
        const target = command({
          status: 'committing',
          lease_expires_at: AFTER_NOW,
        });
        await harness.storeCommands([target]);

        const answers = await Promise.all([run(commit), run(commit)]);

        expect([...answers].sort()).toEqual([false, true]);
        expect(await rowOf(target)).toEqual(committedFrom(target));
      });

      it('a broken store throws, in one attempt of the run', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .markCommitted(REQUEST, PAYLOAD, ATTEMPT, OWNER, tx),
        );
      });
    });
  });
}
