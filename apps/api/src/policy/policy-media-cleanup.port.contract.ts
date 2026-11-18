import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  PolicyMediaCleanupAsset,
  PolicyMediaCleanupFence,
  PolicyMediaCleanupJournalEntry,
  PolicyMediaCleanupOwnerProof,
  PolicyMediaCleanupPort,
  PolicyMediaCleanupRow,
} from './policy-media-cleanup.port';

/**
 * The contract every `PolicyMediaCleanupPort` adapter keeps (#6462 Part 4).
 * The MongoDB adapter runs it on a replica set and on the in-memory store.
 * No test names a store's error class: a database failure carries a
 * numeric code, and "not implemented" does not.
 *
 * Rule 7 rows: each filter predicate has a decoy that differs in it alone,
 * each value of an `$in` has a row that matches only through it, the batch
 * limit is pinned with limit + 1 rows, and every write checks the rows it
 * must leave alone.
 */
export interface PolicyMediaCleanupContractHarness {
  port(): PolicyMediaCleanupPort;
  transactions(): TransactionPort;
  /** Every read fails and every write is refused. */
  brokenPort(): PolicyMediaCleanupPort;
  reset(): Promise<void>;
  /** A new id of the kind the store keeps. */
  newId(): unknown;
  /** Whether two ids name the same row. */
  sameId(left: unknown, right: unknown): boolean;
  /** Stores rows exactly as given, outside the port. */
  storeCleanups(rows: Array<Record<string, unknown>>): Promise<void>;
  storeLifecycleCommands(rows: Array<Record<string, unknown>>): Promise<void>;
  storeMediaWriteCommands(rows: Array<Record<string, unknown>>): Promise<void>;
  /**
   * Every cleanup row as stored, read outside the port, without the store's
   * own bookkeeping (creation and update times, version).
   */
  cleanupRows(): Promise<Array<Record<string, unknown>>>;
}

function storeCode(error: unknown): number | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (
      'code' in current &&
      typeof (current as { code?: unknown }).code === 'number'
    ) {
      return (current as { code: number }).code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(typeof storeCode(error)).toBe('number');
    return;
  }
  throw new Error('the store failure was swallowed');
}

const REQUEST = 'cleanup-request-k';
const OWNER_KEY = 'aggregate-owner-k';
const OWNER_ATTEMPT = 'aggregate-attempt-k';
const AUTOMATIC_REASONS = [
  'precommit-failure',
  'replaced-after-commit',
  'retired-purge',
  'content-delete',
  'category-purge',
  'legacy-category-replaced',
  'offer-replaced',
] as const;

function ownedAsset(name = 'target'): PolicyMediaCleanupAsset {
  const sha = createSha(name);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: OWNER_KEY,
    owner_attempt_token: OWNER_ATTEMPT,
    url: `https://media.example/categories/${name}.png`,
    bucket: 'media',
    object_key: `categories/${OWNER_KEY}/${OWNER_ATTEMPT}/${sha}.png`,
    sha256: sha,
    original_name: `${name}.png`,
    content_type: 'image/png',
  };
}

function createSha(seed: string): string {
  let hex = '';
  for (const char of seed) hex += char.charCodeAt(0).toString(16);
  return hex.padEnd(64, '0').slice(0, 64);
}

function proofOf(
  asset: PolicyMediaCleanupAsset,
  owner: PolicyMediaCleanupOwnerProof['owner'],
): PolicyMediaCleanupOwnerProof {
  return {
    owner,
    owner_key: asset.owner_key!,
    owner_attempt_token: asset.owner_attempt_token!,
    object_key: asset.object_key!,
    url: asset.url,
    sha256: asset.sha256,
  };
}

function fenceOf(row: Record<string, unknown>): PolicyMediaCleanupFence {
  return {
    _id: row._id,
    request_key: row.request_key as string,
    payload_hash: row.payload_hash,
    attempt_token: row.attempt_token as string,
    reason: row.reason as string,
    asset: row.asset as PolicyMediaCleanupFence['asset'],
  };
}

export function describePolicyMediaCleanupPortContract(
  name: string,
  harness: () => PolicyMediaCleanupContractHarness,
): void {
  describe(`PolicyMediaCleanupPort contract: ${name}`, () => {
    let h: PolicyMediaCleanupContractHarness;
    let ownerId: unknown;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      ownerId = h.newId();
    });

    function entry(
      overrides: Partial<PolicyMediaCleanupJournalEntry> = {},
    ): PolicyMediaCleanupJournalEntry {
      return {
        owner_type: 'category',
        owner_id: ownerId,
        request_key: REQUEST,
        payload_hash: 'b'.repeat(64),
        attempt_token: 'cleanup-attempt-k',
        reason: 'replaced-after-commit',
        asset: ownedAsset(),
        reconciliation_required: false,
        ...overrides,
      };
    }

    function cleanup(
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: h.newId(),
        owner_type: 'category',
        owner_id: ownerId,
        category_id: ownerId,
        request_key: REQUEST,
        payload_hash: 'c'.repeat(64),
        attempt_token: 'cleanup-attempt-k',
        reason: 'replaced-after-commit',
        asset: ownedAsset(),
        status: 'pending',
        attempts: 0,
        reconciliation_required: false,
        ...overrides,
      };
    }

    function lifecycle(
      overrides: Record<string, unknown> = {},
      planned: Partial<PolicyMediaCleanupAsset> = {},
    ): Record<string, unknown> {
      return {
        _id: h.newId(),
        request_key: OWNER_KEY,
        payload_hash: 'd'.repeat(64),
        category_id: ownerId,
        operation: 'aggregate-save',
        status: 'committed',
        attempt_token: OWNER_ATTEMPT,
        attempts: 1,
        planned_asset: { ...ownedAsset(), ...planned },
        ...overrides,
      };
    }

    function mediaWrite(
      overrides: Record<string, unknown> = {},
      plans: Array<Partial<PolicyMediaCleanupAsset>> = [{}],
    ): Record<string, unknown> {
      return {
        _id: h.newId(),
        request_key: 'offer-write-k',
        payload_hash: 'e'.repeat(64),
        owner_type: 'offer',
        owner_id: ownerId,
        operation: 'offer-update',
        status: 'committed',
        attempt_token: OWNER_ATTEMPT,
        attempts: 1,
        planned_assets: plans.map((planned, index) => ({
          role: `role-${index}`,
          folder: 'brands',
          asset: { ...ownedAsset(), ...planned },
          upload_state: 'confirmed',
        })),
        ...overrides,
      };
    }

    async function storedById(
      id: unknown,
    ): Promise<Record<string, unknown> | undefined> {
      return (await h.cleanupRows()).find((row) => h.sameId(row._id, id));
    }

    async function othersThan(
      id: unknown,
    ): Promise<Array<Record<string, unknown>>> {
      return (await h.cleanupRows()).filter((row) => !h.sameId(row._id, id));
    }

    function attemptTokens(rows: PolicyMediaCleanupRow[]): string[] {
      return rows.map((row) => row.attempt_token).sort();
    }

    describe('journalOnce', () => {
      it('journals a new pending row and answers it as a plain row', async () => {
        const answered = await h.port().journalOnce(entry(), null);
        expectPlainRow(answered);
        expect(answered).toMatchObject({
          owner_type: 'category',
          request_key: REQUEST,
          payload_hash: 'b'.repeat(64),
          attempt_token: 'cleanup-attempt-k',
          reason: 'replaced-after-commit',
          asset: ownedAsset(),
          status: 'pending',
          attempts: 0,
          reconciliation_required: false,
        });
        expect(h.sameId(answered?.owner_id, ownerId)).toBe(true);
        expect(h.sameId(answered?.category_id, ownerId)).toBe(true);
        expect(answered).not.toHaveProperty('last_error');
        const rows = await h.cleanupRows();
        expect(rows).toHaveLength(1);
        expect(h.sameId(rows[0]._id, answered?._id)).toBe(true);
      });

      it('an offer or brand row carries no category_id, and a given last_error is stored', async () => {
        const offer = await h
          .port()
          .journalOnce(
            entry({ owner_type: 'offer', attempt_token: 'offer-attempt' }),
            null,
          );
        expect(offer).not.toHaveProperty('category_id');
        const brand = await h.port().journalOnce(
          entry({
            owner_type: 'brand',
            attempt_token: 'brand-attempt',
            reason: 'ambiguous-upload',
            reconciliation_required: true,
            last_error: 'kept for an operator',
          }),
          null,
        );
        expect(brand).not.toHaveProperty('category_id');
        expect(brand).toMatchObject({
          owner_type: 'brand',
          reason: 'ambiguous-upload',
          reconciliation_required: true,
          last_error: 'kept for an operator',
        });
      });

      it('a second journal of the same key answers the stored row and overwrites nothing', async () => {
        const first = await h.port().journalOnce(entry(), null);
        const before = await h.cleanupRows();
        const again = await h.port().journalOnce(
          entry({
            owner_type: 'brand',
            owner_id: h.newId(),
            reconciliation_required: true,
            last_error: 'a different journal',
            asset: { ...ownedAsset(), url: 'https://media.example/other.png' },
          }),
          null,
        );
        expect(h.sameId(again?._id, first?._id)).toBe(true);
        expect(again).toMatchObject({
          owner_type: 'category',
          reconciliation_required: false,
          asset: ownedAsset(),
        });
        expect(again).not.toHaveProperty('last_error');
        expect(await h.cleanupRows()).toEqual(before);
      });

      it.each([
        ['request_key', { request_key: 'cleanup-request-other' }],
        ['payload_hash', { payload_hash: 'f'.repeat(64) }],
        ['attempt_token', { attempt_token: 'cleanup-attempt-other' }],
        ['reason', { reason: 'content-delete' as const }],
        [
          'asset.object_key',
          { asset: { ...ownedAsset(), object_key: 'categories/other.png' } },
        ],
      ])(
        'a key that differs only in %s is a new row',
        async (_field, change) => {
          const first = await h.port().journalOnce(entry(), null);
          const before = await h.cleanupRows();
          const second = await h.port().journalOnce(entry(change), null);
          expect(h.sameId(second?._id, first?._id)).toBe(false);
          expect(second).toMatchObject(change);
          const rows = await h.cleanupRows();
          expect(rows).toHaveLength(2);
          expect(await storedById(first?._id)).toEqual(before[0]);
        },
      );

      it('a journal inside a run commits with the run', async () => {
        const answered = await h
          .transactions()
          .run((tx) => h.port().journalOnce(entry(), tx));
        expectPlainRow(answered);
        const rows = await h.cleanupRows();
        expect(rows).toHaveLength(1);
        expect(h.sameId(rows[0]._id, answered?._id)).toBe(true);
      });

      it('a journal inside a run leaves no row when the run throws after it', async () => {
        const failure = new Error('a later step failed');
        await expect(
          h.transactions().run(async (tx) => {
            await h.port().journalOnce(entry(), tx);
            throw failure;
          }),
        ).rejects.toBe(failure);
        expect(await h.cleanupRows()).toEqual([]);
      });

      it('two journals of one key at once leave one row, and both answer it', async () => {
        const [left, right] = await Promise.all([
          h.transactions().run((tx) => h.port().journalOnce(entry(), tx)),
          h.transactions().run((tx) => h.port().journalOnce(entry(), tx)),
        ]);
        const rows = await h.cleanupRows();
        expect(rows).toHaveLength(1);
        expect(h.sameId(left?._id, rows[0]._id)).toBe(true);
        expect(h.sameId(right?._id, rows[0]._id)).toBe(true);
      });

      it('two journals of one key at once outside a run leave one row', async () => {
        const [left, right] = await Promise.all([
          h.port().journalOnce(entry(), null),
          h.port().journalOnce(entry(), null),
        ]);
        const rows = await h.cleanupRows();
        expect(rows).toHaveLength(1);
        expect(h.sameId(left?._id, rows[0]._id)).toBe(true);
        expect(h.sameId(right?._id, rows[0]._id)).toBe(true);
      });

      it('a broken store throws, inside a run and outside one', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().journalOnce(entry(), null),
        );
        await expectStoreFailure(() =>
          h.transactions().run((tx) => h.brokenPort().journalOnce(entry(), tx)),
        );
        expect(await h.cleanupRows()).toEqual([]);
      });
    });

    /** One pending row per automatic reason, plus a decoy for each predicate. */
    async function seedPending(): Promise<string[]> {
      const matching = AUTOMATIC_REASONS.map((reason) =>
        cleanup({ reason, attempt_token: `match-${reason}` }),
      );
      const unheld = cleanup({ attempt_token: 'match-no-hold-field' });
      delete unheld.reconciliation_required;
      await h.storeCleanups([
        ...matching,
        unheld,
        cleanup({ attempt_token: 'decoy-deleted', status: 'deleted' }),
        cleanup({ attempt_token: 'decoy-held', reconciliation_required: true }),
        cleanup({
          attempt_token: 'decoy-ambiguous',
          reason: 'ambiguous-upload',
        }),
        cleanup({
          attempt_token: 'decoy-other-request',
          request_key: 'cleanup-request-other',
        }),
      ]);
      return [
        ...matching.map((row) => row.attempt_token as string),
        'match-no-hold-field',
      ].sort();
    }

    describe('pendingForRequest', () => {
      it('answers each automatic reason and an unheld row, and none of the decoys', async () => {
        const expected = await seedPending();
        const rows = await h.port().pendingForRequest(REQUEST);
        expectPlainRow(rows);
        expect(attemptTokens(rows)).toEqual(expected);
      });

      it('answers an empty list for a request with no pending row', async () => {
        await seedPending();
        await expect(
          h.port().pendingForRequest('cleanup-request-none'),
        ).resolves.toEqual([]);
      });

      it('a broken store throws', async () => {
        await seedPending();
        await expectStoreFailure(() =>
          h.brokenPort().pendingForRequest(REQUEST),
        );
      });
    });

    describe('pendingBatch', () => {
      it('answers at most limit rows, all of them pending automatic ones', async () => {
        await h.storeCleanups([
          cleanup({ request_key: 'batch-a', attempt_token: 'batch-a' }),
          cleanup({ request_key: 'batch-b', attempt_token: 'batch-b' }),
          cleanup({ request_key: 'batch-c', attempt_token: 'batch-c' }),
          cleanup({ attempt_token: 'decoy-deleted', status: 'deleted' }),
          cleanup({
            attempt_token: 'decoy-held',
            reconciliation_required: true,
          }),
          cleanup({
            attempt_token: 'decoy-ambiguous',
            reason: 'ambiguous-upload',
          }),
        ]);
        const two = await h.port().pendingBatch(2);
        expectPlainRow(two);
        expect(two).toHaveLength(2);
        for (const row of two) {
          expect(['batch-a', 'batch-b', 'batch-c']).toContain(
            row.attempt_token,
          );
        }
        expect(attemptTokens(await h.port().pendingBatch(3))).toEqual([
          'batch-a',
          'batch-b',
          'batch-c',
        ]);
        expect(attemptTokens(await h.port().pendingBatch(10))).toEqual([
          'batch-a',
          'batch-b',
          'batch-c',
        ]);
      });

      it('answers each automatic reason, an unheld row and other requests, and none of the decoys', async () => {
        const expected = await seedPending();
        const rows = await h.port().pendingBatch(100);
        // The batch reads every request, so the other request's row matches.
        expect(attemptTokens(rows)).toEqual(
          [...expected, 'decoy-other-request'].sort(),
        );
      });

      it('a broken store throws', async () => {
        await seedPending();
        await expectStoreFailure(() => h.brokenPort().pendingBatch(10));
      });
    });

    describe('lifecycleCommandOwns', () => {
      const asset = ownedAsset();

      it.each([
        ['committed', 'committed', true],
        ['committed', 'abandoned', false],
        ['compensating', 'abandoned', true],
        ['compensating', 'committed', false],
        ['failed', 'abandoned', true],
        ['failed', 'committed', false],
        ['processing', 'abandoned', false],
        ['processing', 'committed', false],
      ] as const)(
        'a %s command answers %s proofs with %s',
        async (status, owner, proven) => {
          await h.storeLifecycleCommands([lifecycle({ status })]);
          await expect(
            h.port().lifecycleCommandOwns(proofOf(asset, owner)),
          ).resolves.toBe(proven);
        },
      );

      it.each([
        ['request_key', { request_key: 'aggregate-owner-other' }, {}],
        ['attempt_token', { attempt_token: 'aggregate-attempt-other' }, {}],
        ['planned_asset.owner_key', {}, { owner_key: 'other' }],
        [
          'planned_asset.owner_attempt_token',
          {},
          { owner_attempt_token: 'other' },
        ],
        [
          'planned_asset.object_key',
          {},
          { object_key: 'categories/other.png' },
        ],
        ['planned_asset.url', {}, { url: 'https://media.example/other.png' }],
        ['planned_asset.sha256', {}, { sha256: 'f'.repeat(64) }],
      ])(
        'a command that differs only in %s proves nothing',
        async (_field, command, planned) => {
          await h.storeLifecycleCommands([lifecycle(command, planned)]);
          await expect(
            h.port().lifecycleCommandOwns(proofOf(asset, 'committed')),
          ).resolves.toBe(false);
        },
      );

      it('answers false when no command exists, and a broken store throws', async () => {
        await expect(
          h.port().lifecycleCommandOwns(proofOf(asset, 'committed')),
        ).resolves.toBe(false);
        await expectStoreFailure(() =>
          h.brokenPort().lifecycleCommandOwns(proofOf(asset, 'committed')),
        );
      });
    });

    describe('mediaWriteCommandOwns', () => {
      const asset = ownedAsset();

      it.each([
        ['committed', 'committed', true],
        ['committed', 'abandoned', false],
        ['compensating', 'abandoned', true],
        ['compensating', 'committed', false],
        ['failed', 'abandoned', true],
        ['failed', 'committed', false],
        ['committing', 'abandoned', false],
        ['uploading', 'committed', false],
      ] as const)(
        'a %s command answers %s proofs with %s',
        async (status, owner, proven) => {
          await h.storeMediaWriteCommands([mediaWrite({ status })]);
          await expect(
            h.port().mediaWriteCommandOwns(proofOf(asset, owner)),
          ).resolves.toBe(proven);
        },
      );

      it.each([
        ['asset.owner_key', { owner_key: 'other' }],
        ['asset.owner_attempt_token', { owner_attempt_token: 'other' }],
        ['asset.object_key', { object_key: 'categories/other.png' }],
        ['asset.url', { url: 'https://media.example/other.png' }],
        ['asset.sha256', { sha256: 'f'.repeat(64) }],
      ])(
        'a planned asset that differs only in %s proves nothing',
        async (_field, planned) => {
          await h.storeMediaWriteCommands([mediaWrite({}, [planned])]);
          await expect(
            h.port().mediaWriteCommandOwns(proofOf(asset, 'committed')),
          ).resolves.toBe(false);
        },
      );

      it('the five fields must sit on one planned asset, not across two', async () => {
        await h.storeMediaWriteCommands([
          mediaWrite({}, [
            { url: 'https://media.example/other.png', sha256: 'f'.repeat(64) },
            {
              owner_key: 'other',
              owner_attempt_token: 'other',
              object_key: 'categories/other.png',
            },
          ]),
        ]);
        await expect(
          h.port().mediaWriteCommandOwns(proofOf(asset, 'committed')),
        ).resolves.toBe(false);
      });

      it('a matching planned asset after another one proves the owner', async () => {
        await h.storeMediaWriteCommands([
          mediaWrite({}, [{ object_key: 'categories/first.png' }, {}]),
        ]);
        await expect(
          h.port().mediaWriteCommandOwns(proofOf(asset, 'committed')),
        ).resolves.toBe(true);
      });

      it('answers false when no command exists, and a broken store throws', async () => {
        await expect(
          h.port().mediaWriteCommandOwns(proofOf(asset, 'committed')),
        ).resolves.toBe(false);
        await expectStoreFailure(() =>
          h.brokenPort().mediaWriteCommandOwns(proofOf(asset, 'committed')),
        );
      });
    });

    describe.each([
      ['quarantine', true],
      ['release', false],
    ] as const)('%s', (method, holds) => {
      const write = (
        port: PolicyMediaCleanupPort,
        row: PolicyMediaCleanupFence,
        lastError: string,
      ) =>
        h
          .transactions()
          .run((tx) =>
            method === 'quarantine'
              ? port.quarantine(row, lastError, tx)
              : port.release(row, lastError, tx),
          );

      function target(
        overrides: Record<string, unknown> = {},
      ): Record<string, unknown> {
        return cleanup({
          attempts: 2,
          worker_token: 'worker-k',
          lease_expires_at: new Date('2026-11-15T05:01:00.000Z'),
          last_error: 'an earlier attempt',
          ...overrides,
        });
      }

      async function seedWithDecoys(
        row: Record<string, unknown>,
      ): Promise<Array<Record<string, unknown>>> {
        await h.storeCleanups([
          row,
          cleanup({ attempt_token: 'decoy-same-request', worker_token: 'w2' }),
          cleanup({
            request_key: 'cleanup-request-other',
            worker_token: 'w3',
          }),
        ]);
        return othersThan(row._id);
      }

      it(`changes the pending row as ${method} does, and leaves the decoys`, async () => {
        const row = target();
        const decoys = await seedWithDecoys(row);
        const before = await storedById(row._id);
        await expect(write(h.port(), fenceOf(row), 'the reason')).resolves.toBe(
          true,
        );
        const after = await storedById(row._id);
        const expected: Record<string, unknown> = {
          ...before,
          attempts: 3,
          last_error: 'the reason',
          reconciliation_required: holds,
        };
        delete expected.worker_token;
        delete expected.lease_expires_at;
        expect(after).toEqual(expected);
        expect(await othersThan(row._id)).toEqual(decoys);
      });

      it.each([
        ['_id', () => ({ _id: h.newId() })],
        ['request_key', () => ({ request_key: 'cleanup-request-other' })],
        ['payload_hash', () => ({ payload_hash: 'f'.repeat(64) })],
        ['attempt_token', () => ({ attempt_token: 'cleanup-attempt-other' })],
        ['reason', () => ({ reason: 'content-delete' })],
        [
          'asset.object_key',
          () => ({
            asset: { ...ownedAsset(), object_key: 'categories/x.png' },
          }),
        ],
        [
          'asset.url',
          () => ({
            asset: { ...ownedAsset(), url: 'https://media.example/x' },
          }),
        ],
        [
          'asset.sha256',
          () => ({ asset: { ...ownedAsset(), sha256: 'f'.repeat(64) } }),
        ],
      ])(
        'a fence that differs from the row only in %s changes nothing',
        async (_field, change) => {
          const row = target();
          await seedWithDecoys(row);
          const before = await h.cleanupRows();
          await expect(
            write(h.port(), { ...fenceOf(row), ...change() }, 'the reason'),
          ).resolves.toBe(false);
          expect(await h.cleanupRows()).toEqual(before);
        },
      );

      it('a row that is no longer pending changes nothing', async () => {
        const row = target({ status: 'deleted' });
        await seedWithDecoys(row);
        const before = await h.cleanupRows();
        await expect(write(h.port(), fenceOf(row), 'the reason')).resolves.toBe(
          false,
        );
        expect(await h.cleanupRows()).toEqual(before);
      });

      it('a fence without the asset url and hash matches only a row without them', async () => {
        const bare = { provider: 'r2', ownership: 'command-owned' };
        const without = target({
          asset: { ...bare, object_key: 'categories/bare.png' },
        });
        const withThem = target({
          attempt_token: 'cleanup-attempt-full',
          asset: {
            ...ownedAsset(),
            object_key: 'categories/full.png',
          },
        });
        await h.storeCleanups([without, withThem]);
        const before = await storedById(withThem._id);
        await expect(
          write(h.port(), fenceOf(without), 'the reason'),
        ).resolves.toBe(true);
        expect(await storedById(without._id)).toMatchObject({
          attempts: 3,
          last_error: 'the reason',
        });
        await expect(
          write(
            h.port(),
            {
              ...fenceOf(withThem),
              asset: { object_key: 'categories/full.png' },
            },
            'the reason',
          ),
        ).resolves.toBe(false);
        expect(await storedById(withThem._id)).toEqual(before);
      });

      it(`a ${method} inside a run that throws after it leaves the row unchanged`, async () => {
        const row = target();
        await seedWithDecoys(row);
        const before = await h.cleanupRows();
        const failure = new Error('a later step failed');
        await expect(
          h.transactions().run(async (tx) => {
            const changed =
              method === 'quarantine'
                ? await h.port().quarantine(fenceOf(row), 'the reason', tx)
                : await h.port().release(fenceOf(row), 'the reason', tx);
            expect(changed).toBe(true);
            throw failure;
          }),
        ).rejects.toBe(failure);
        expect(await h.cleanupRows()).toEqual(before);
      });

      it(`two ${method} writes of one row at once both land: two attempts, nothing lost`, async () => {
        const row = target();
        const decoys = await seedWithDecoys(row);
        const results = await Promise.all([
          write(h.port(), fenceOf(row), 'the first reason'),
          write(h.port(), fenceOf(row), 'the second reason'),
        ]);
        expect(results).toEqual([true, true]);
        const after = await storedById(row._id);
        expect(after).toMatchObject({
          attempts: 4,
          reconciliation_required: holds,
          status: 'pending',
        });
        expect(['the first reason', 'the second reason']).toContain(
          after?.last_error,
        );
        expect(after).not.toHaveProperty('worker_token');
        expect(await othersThan(row._id)).toEqual(decoys);
      });

      it('a broken store throws and changes nothing', async () => {
        const row = target();
        await seedWithDecoys(row);
        const before = await h.cleanupRows();
        await expectStoreFailure(() =>
          write(h.brokenPort(), fenceOf(row), 'the reason'),
        );
        expect(await h.cleanupRows()).toEqual(before);
      });
    });
  });
}
