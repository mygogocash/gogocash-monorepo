import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

import type { PolicyIntegrityFencePort } from './policy-integrity-fence.port';

/**
 * The contract every `PolicyIntegrityFencePort` adapter keeps (#6462 Part 2).
 * The MongoDB adapter runs it now; a later Postgres adapter runs the same
 * suite. No test names a store's error class. A database failure carries a
 * numeric code; "not implemented" does not.
 */
export interface PolicyIntegrityFenceContractHarness {
  port(): PolicyIntegrityFencePort;
  transactions(): TransactionPort;
  reset(): Promise<void>;
  /** The ready v2 marker, `write_epoch` 0. */
  seedReady(): Promise<void>;
  /** A row the ready filter does not match. */
  seedStale(): Promise<void>;
  /** `write_epoch` of the marker, or null when the row is gone. */
  epoch(): Promise<number | null>;
  /** A store failure inside `tx`, after the epoch write. */
  failInside(tx: TransactionToken): Promise<void>;
  /** Reads and writes fail. The capability probe is not a collection read. */
  brokenPort(): PolicyIntegrityFencePort;
  /** The hello command itself fails. */
  downPort(): PolicyIntegrityFencePort;
  /** Expected reason pattern for a down capability check (Mongo default exact string). */
  downReasonPattern?: RegExp;
}

const REQUIRED_INDEXES: Array<{ slot: number; name: string }> = [
  { slot: 0, name: 'policy_category_name_normalized_v2' },
  { slot: 1, name: 'policy_category_id_1' },
  { slot: 1, name: 'categories_normalized_1' },
  { slot: 2, name: 'policy_category_source_identity_v2' },
  { slot: 2, name: 'policy_category_source_category_id_v2' },
  { slot: 3, name: 'policy_integrity_state_key_v2' },
  { slot: 4, name: 'category_id_1' },
  { slot: 5, name: 'request_key_1' },
  { slot: 6, name: 'request_key_1' },
  { slot: 6, name: 'planned_asset_owner_1_attempt_1_object_1' },
  {
    slot: 7,
    name: 'request_key_1_payload_hash_1_attempt_token_1_reason_1_asset.object_key_1',
  },
  { slot: 8, name: 'policy_media_asset_registry_url_hash_v1' },
  { slot: 8, name: 'policy_media_asset_registry_state_lease_v1' },
];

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

export function describePolicyIntegrityFencePortContract(
  name: string,
  harness: () => PolicyIntegrityFenceContractHarness,
): void {
  describe(`PolicyIntegrityFencePort contract: ${name}`, () => {
    let h: PolicyIntegrityFenceContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reports a replica set that can run a transaction', async () => {
      await expect(h.port().transactionCapability()).resolves.toMatchObject({
        supported: true,
        topology: 'replica-set',
      });
    });

    it('a failed hello is unsupported, not a thrown empty answer', async () => {
      const pattern =
        h.downReasonPattern ??
        /^MongoDB transaction capability check failed \(MongoServerError\)$/;
      await expect(h.downPort().transactionCapability()).resolves.toEqual({
        supported: false,
        topology: 'unavailable',
        reason: expect.stringMatching(pattern),
      });
    });

    it('the ready marker is absent until the v2 row is stored', async () => {
      await expect(h.port().readyMarker()).resolves.toBe('absent');
      await h.seedStale();
      await expect(h.port().readyMarker()).resolves.toBe('absent');
      await h.seedReady();
      await expect(h.port().readyMarker()).resolves.toBe('present');
    });

    it('returns the nine index inventories, including the fences assertReady requires', async () => {
      const lists = await h.port().indexInventories();
      expect(lists).toHaveLength(9);
      for (const required of REQUIRED_INDEXES) {
        expect(lists[required.slot].map((index) => index.name)).toContain(
          required.name,
        );
      }
      const category = lists[0].find(
        (index) => index.name === 'policy_category_name_normalized_v2',
      );
      expect(category).toMatchObject({
        key: { name_normalized: 1 },
        unique: true,
        partialFilterExpression: { name_normalized: { $type: 'string' } },
      });
      const obsolete = lists[2].some(
        (index) =>
          index.unique === true &&
          JSON.stringify(index.key) === JSON.stringify({ category_id: 1 }),
      );
      expect(obsolete).toBe(false);
    });

    it('increments write_epoch and answers absent without writing when the marker is missing', async () => {
      await h.seedReady();
      await expect(
        h.transactions().run((tx) => h.port().incrementWriteEpoch(tx)),
      ).resolves.toBe('incremented');
      expect(await h.epoch()).toBe(1);
      await h.reset();
      await expect(
        h.transactions().run((tx) => h.port().incrementWriteEpoch(tx)),
      ).resolves.toBe('absent');
      expect(await h.epoch()).toBeNull();
    });

    it('a store failure after the epoch write leaves nothing written', async () => {
      await h.seedReady();
      await expectStoreFailure(() =>
        h.transactions().run(async (tx) => {
          await h.port().incrementWriteEpoch(tx);
          await h.failInside(tx);
        }),
      );
      expect(await h.epoch()).toBe(0);
    });

    it('a broken store throws from the marker read, the index inventory and the epoch write', async () => {
      // A row so the failing view's pipeline runs. An empty view can answer
      // no documents without hitting the divide-by-zero.
      await h.seedReady();
      const broken = h.brokenPort();
      await expectStoreFailure(() => broken.readyMarker());
      await expectStoreFailure(() => broken.indexInventories());
      await expectStoreFailure(() =>
        h.transactions().run((tx) => broken.incrementWriteEpoch(tx)),
      );
    });
  });
}
