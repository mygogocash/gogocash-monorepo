import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  PolicyAggregateAttemptFence,
  PolicyAggregateCommandRow,
  PolicyAggregateNewCommand,
  PolicyAggregatePort,
} from './policy-aggregate.port';

type Row = Record<string, unknown>;

export type PolicyAggregateCollection =
  'commands' | 'categories' | 'policies' | 'sources';

/**
 * The contract every `PolicyAggregatePort` adapter keeps (#6462 Part 12).
 * The MongoDB adapter runs it on a real replica set, and the in-memory
 * `FakePolicyAggregateStore` runs it in CI; a later Postgres adapter runs the
 * same suite. No test names a store's error class: a store failure carries a
 * numeric code, and "not implemented" does not.
 *
 * Every filter clause has a decoy stored before the wanted row: a row that
 * matches every other clause and differs in that one (another request key,
 * payload or attempt, every other status, a live or a stored-`null` lease,
 * media present or absent, another compensation token, a retired, purging or
 * `null` lifecycle, another category, an id stored as text), so a dropped
 * clause changes an answer. Where a unique key forbids the decoy beside the
 * wanted row (one command per request key, one category per normalised
 * name), the decoy is stored alone and the write must leave it as it was.
 * Each branch of a disjunction (`processing` or `compensating`, a lease at
 * or before `now` or absent, `planned_asset.object_key` or `upload_state`,
 * an `'active'` or absent lifecycle) has a row that matches through it
 * alone, and the lease bound is pinned on `now` itself and one millisecond
 * after it.
 */
export interface PolicyAggregatePortContractHarness {
  port(): PolicyAggregatePort;
  transactions(): TransactionPort;
  /** Every read fails and every write is refused, as a store failure. */
  brokenPort(): PolicyAggregatePort;
  reset(): Promise<void>;
  /** A fresh id, of the type the store keeps. */
  newId(): unknown;
  /** The id's 24-hex text, as the port takes it. */
  idText(id: unknown): string;
  /**
   * Stores rows as given, in this order, outside the port: committed at
   * once, or inside the run with a token.
   */
  store(
    collection: PolicyAggregateCollection,
    rows: Row[],
    tx?: TransactionToken,
  ): Promise<void>;
  /** Every stored row of the collection as stored, by `_id` text. */
  rows(collection: PolicyAggregateCollection): Promise<Row[]>;
  /** Whether the store distinguishes string-typed ObjectIds from ObjectId values. */
  supportsStringVsObjectId?: boolean;
  /** Whether the store preserves arbitrary unknown extra fields on rows. */
  supportsLegacyExtraFields?: boolean;
  /** Whether the store emits Mongoose's `__v` version key. */
  supportsMongooseVersionKey?: boolean;
  /** Whether the store distinguishes explicit `null` from an omitted column. */
  supportsExplicitNullVsAbsent?: boolean;
}

const T0 = new Date('2026-11-01T00:00:00.000Z');
const NOW = new Date('2026-11-23T03:00:00.000Z');
const RAN_OUT = new Date(NOW.getTime() - 60_000);
const JUST_AFTER = new Date(NOW.getTime() + 1);
const LIVE = new Date(NOW.getTime() + 60_000);
const NEW_LEASE = new Date(NOW.getTime() + 120_000);

const KEY = 'contract-command-key';
const PAYLOAD = 'a'.repeat(64);
const ATTEMPT = 'contract-attempt-a';
const FENCE: PolicyAggregateAttemptFence = {
  request_key: KEY,
  payload_hash: PAYLOAD,
  attempt_token: ATTEMPT,
};
const OTHER_STATUSES = {
  processing: ['compensating', 'committed', 'failed'],
  compensating: ['processing', 'committed', 'failed'],
  failed: ['processing', 'compensating', 'committed'],
} as const;

const ASSET = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: KEY,
  owner_attempt_token: ATTEMPT,
  url: 'https://media.example/contract.png',
  bucket: 'media',
  object_key: 'categories/contract/object.png',
  sha256: 'b'.repeat(64),
  original_name: 'contract.png',
};

const PG_SQLSTATE_RE = /^[0-9A-Z]{5}$/;

function storeCode(error: unknown): number | string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'number') return code;
    if (typeof code === 'string' && PG_SQLSTATE_RE.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The call rejects with a store failure: never an empty answer, `false` or `null`. */
async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const outcome = await run().then(
    (value: unknown) => ({ answered: value }),
    (error: unknown) => ({ error }),
  );
  expect(outcome).not.toHaveProperty('answered');
  expect(storeCode((outcome as { error?: unknown }).error)).toBeDefined();
}

async function settle(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

export function describePolicyAggregatePortContract(
  name: string,
  harness: () => PolicyAggregatePortContractHarness,
): void {
  describe(`PolicyAggregatePort contract (${name})`, () => {
    let h: PolicyAggregatePortContractHarness;
    let port: PolicyAggregatePort;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      port = h.port();
    });

    const text = (id: unknown) => h.idText(id);

    /** A stored command of the fence's attempt, its lease run out, no media. */
    const command = (fields: Row = {}): Row => ({
      _id: h.newId(),
      request_key: KEY,
      payload_hash: PAYLOAD,
      category_id: h.newId(),
      operation: 'aggregate-save',
      status: 'processing',
      attempt_token: ATTEMPT,
      lease_expires_at: RAN_OUT,
      attempts: 2,
      createdAt: T0,
      updatedAt: T0,
      ...fields,
    });

    /** The stored row as the port answers it: ids as text. */
    const plain = (row: Row): Row => {
      const out: Row = { ...row };
      for (const key of ['_id', 'category_id']) {
        if (out[key] !== undefined) out[key] = text(out[key]);
      }
      return out;
    };

    const without = (row: Row, ...keys: string[]): Row => {
      const out: Row = { ...row };
      for (const key of keys) delete out[key];
      return out;
    };

    const commands = () => h.rows('commands');

    const category = (label: string, fields: Row = {}): Row => ({
      _id: h.newId(),
      name: `Contract ${label}`,
      name_normalized: `contract ${label}`,
      icon_key: 'default',
      revision: 1,
      createdAt: T0,
      updatedAt: T0,
      ...fields,
    });

    const source = (fields: Row = {}): Row => ({
      _id: h.newId(),
      category_id: h.newId(),
      source: 'policy-admin',
      source_key: 'contract source',
      request_key: 'contract-source-key',
      active: true,
      tombstoned: false,
      revision: 1,
      createdAt: T0,
      updatedAt: T0,
      ...fields,
    });

    /**
     * For each fenced write: the decoy that differs only in its request key
     * is stored first and stays; the wanted row is the one written.
     */
    async function expectDecoyKeyKept(
      write: () => Promise<PolicyAggregateCommandRow | null>,
      wanted: Row,
    ): Promise<PolicyAggregateCommandRow | null> {
      const decoy = { ...wanted, _id: h.newId(), request_key: `${KEY}-other` };
      await h.store('commands', [decoy, wanted]);
      const answer = await write();
      const after = await commands();
      expect(after.find((row) => text(row._id) === text(decoy._id))).toEqual(
        decoy,
      );
      return answer;
    }

    /** The write answers `null` and leaves the stored row as it was. */
    async function expectNoMatch(
      write: () => Promise<PolicyAggregateCommandRow | null>,
      stored: Row,
    ): Promise<void> {
      await h.reset();
      await h.store('commands', [stored]);
      const before = await commands();
      expect(await write()).toBeNull();
      expect(await commands()).toEqual(before);
    }

    /** A run that writes with the token and then throws leaves every row as it was. */
    async function expectRolledBack(
      write: (tx: TransactionToken) => Promise<unknown>,
      stored: Row[],
    ): Promise<void> {
      await h.store('commands', stored);
      const before = await commands();
      await expect(
        h.transactions().run(async (tx) => {
          const answer = await write(tx);
          expect(answer).not.toBeNull();
          throw new Error('the run fails after the write');
        }),
      ).rejects.toThrow('the run fails after the write');
      expect(await commands()).toEqual(before);
    }

    const newCommand = (
      fields: Partial<PolicyAggregateNewCommand> = {},
    ): PolicyAggregateNewCommand => ({
      request_key: KEY,
      payload_hash: PAYLOAD,
      category_id: text(h.newId()),
      status: 'processing',
      attempt_token: ATTEMPT,
      lease_expires_at: NEW_LEASE,
      attempts: 1,
      ...fields,
    });

    describe('inspectTransactionCapability', () => {
      it('answers that the store runs transactions, as a replica set', async () => {
        expect(await port.inspectTransactionCapability()).toEqual({
          supported: true,
          topology: 'replica-set',
        });
      });
    });

    describe('expiredCommands', () => {
      it('lists the processing and the compensating commands whose lease is at or before now or absent; every decoy is stored first and left out', async () => {
        const decoys = [
          command({ request_key: 'd-committed', status: 'committed' }),
          command({ request_key: 'd-failed', status: 'failed' }),
          command({ request_key: 'd-live', lease_expires_at: LIVE }),
          command({
            request_key: 'd-just-after',
            lease_expires_at: JUST_AFTER,
          }),
          ...(h.supportsExplicitNullVsAbsent === false
            ? []
            : [
                command({
                  request_key: 'd-null-lease',
                  lease_expires_at: null,
                }),
              ]),
          command({
            request_key: 'd-compensating-live',
            status: 'compensating',
            lease_expires_at: LIVE,
          }),
        ];
        const wanted = [
          command({ request_key: 'w-processing-ran-out' }),
          command({
            request_key: 'w-processing-at-now',
            lease_expires_at: NOW,
          }),
          without(
            command({ request_key: 'w-processing-no-lease' }),
            'lease_expires_at',
          ),
          command({
            request_key: 'w-compensating-ran-out',
            status: 'compensating',
          }),
          without(
            command({
              request_key: 'w-compensating-no-lease',
              status: 'compensating',
            }),
            'lease_expires_at',
          ),
        ];
        await h.store('commands', [...decoys, ...wanted]);

        const rows = await port.expiredCommands(NOW, 100);

        expect(rows.map((row) => row.request_key).sort()).toEqual(
          wanted.map((row) => String(row.request_key)).sort(),
        );
      });

      it('lists a processing command alone and a compensating command alone, each through its own status', async () => {
        await h.store('commands', [
          command({ request_key: 'only-processing' }),
        ]);
        expect(
          (await port.expiredCommands(NOW, 100)).map((row) => row.request_key),
        ).toEqual(['only-processing']);

        await h.reset();
        await h.store('commands', [
          command({ request_key: 'only-compensating', status: 'compensating' }),
        ]);
        expect(
          (await port.expiredCommands(NOW, 100)).map((row) => row.request_key),
        ).toEqual(['only-compensating']);
      });

      it('answers at most limit rows, each a wanted one, though decoys are stored first', async () => {
        await h.store('commands', [
          command({ request_key: 'd-1', status: 'committed' }),
          command({ request_key: 'd-2', status: 'failed' }),
          command({ request_key: 'd-3', lease_expires_at: LIVE }),
          command({ request_key: 'w-1' }),
          command({ request_key: 'w-2' }),
          command({ request_key: 'w-3' }),
        ]);

        for (const limit of [1, 2]) {
          const rows = await port.expiredCommands(NOW, limit);
          expect(rows).toHaveLength(limit);
          for (const row of rows) {
            expect(['w-1', 'w-2', 'w-3']).toContain(row.request_key);
          }
        }
        expect(await port.expiredCommands(NOW, 3)).toHaveLength(3);
      });

      it('answers [] when no lease ran out, though commands are stored', async () => {
        await h.store('commands', [
          command({ request_key: 'live', lease_expires_at: LIVE }),
          command({ request_key: 'done', status: 'committed' }),
        ]);

        expect(await port.expiredCommands(NOW, 100)).toEqual([]);
      });

      it('answers each command as a plain row: ids as text, dates as dates, a legacy field as stored', async () => {
        if (h.supportsLegacyExtraFields === false) return;
        const legacyRef = h.newId();
        const stored = command({
          compensation_token: 'old-compensation',
          last_error: 'earlier failure',
          legacy: { ref: legacyRef, at: T0 },
        });
        await h.store('commands', [stored]);

        const [row] = await port.expiredCommands(NOW, 100);

        expectExactPortRow(row, Object.keys(stored));
        expect(row).toEqual({
          ...plain(stored),
          legacy: { ref: text(legacyRef), at: T0 },
        });
      });
    });

    describe('commandByRequestKey', () => {
      it('answers the command stored under exactly the key, as a plain row; another key stored first is not it', async () => {
        const wanted = command({ status: 'committed', response: { ok: 1 } });
        await h.store('commands', [
          command({ request_key: `${KEY}-other`, status: 'committed' }),
          command({ request_key: KEY.toUpperCase() }),
          wanted,
        ]);

        const row = await port.commandByRequestKey(KEY, null);

        expectExactPortRow(row, Object.keys(wanted));
        expect(row).toEqual(plain(wanted));
      });

      it('answers null for a missing key while other commands are stored', async () => {
        await h.store('commands', [command({ request_key: `${KEY}-other` })]);

        expect(await port.commandByRequestKey(KEY, null)).toBeNull();
      });

      it("with a token it reads inside the run: the run's own new command is seen there, and with null not until the run commits", async () => {
        const seen: unknown[] = [];
        const categoryId = text(h.newId());

        await h.transactions().run(async (tx) => {
          await port.createCommand(newCommand({ category_id: categoryId }), tx);
          seen.push((await port.commandByRequestKey(KEY, tx))?.request_key);
          seen.push(await port.commandByRequestKey(KEY, null));
        });

        expect(seen).toEqual([KEY, null]);
        expect((await port.commandByRequestKey(KEY, null))?.request_key).toBe(
          KEY,
        );
      });

      it('with a token, a missing key answers null while the run holds another command', async () => {
        const seen: unknown[] = [];

        await h.transactions().run(async (tx) => {
          await h.store(
            'commands',
            [command({ request_key: `${KEY}-other` })],
            tx,
          );
          seen.push(await port.commandByRequestKey(KEY, tx));
        });

        expect(seen).toEqual([null]);
      });
    });

    describe('createCommand', () => {
      it('stores the new command as given, the category id as the store id, as an aggregate save, when the run commits', async () => {
        const categoryId = text(h.newId());
        const given = newCommand({ category_id: categoryId });

        await h.transactions().run(async (tx) => {
          await port.createCommand(given, tx);
        });

        const [stored] = await commands();
        expect(stored).toEqual(
          expect.objectContaining({
            request_key: KEY,
            payload_hash: PAYLOAD,
            status: 'processing',
            attempt_token: ATTEMPT,
            lease_expires_at: NEW_LEASE,
            attempts: 1,
            operation: 'aggregate-save',
          }),
        );
        expect(text(stored.category_id)).toBe(categoryId);
        expect(stored.category_id).not.toBe(categoryId);
        expect(await commands()).toHaveLength(1);
      });

      it('a run that throws after the create stores nothing', async () => {
        await expectRolledBack(async (tx) => {
          await port.createCommand(newCommand(), tx);
          return 'created';
        }, []);
        expect(await commands()).toEqual([]);
      });

      it('a command already under the request key ends the run with DuplicateKeyError after one attempt, and nothing commits', async () => {
        await h.store('commands', [command({ status: 'committed' })]);
        const before = await commands();
        let attempts = 0;

        const error = await settle(() =>
          h.transactions().run(async (tx) => {
            attempts += 1;
            await port.createCommand(
              newCommand({ attempt_token: 'second-attempt' }),
              tx,
            );
          }),
        );

        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        expect(await commands()).toEqual(before);
      });

      it('a swallowed duplicate still ends the run: the token answers the same error, and nothing commits', async () => {
        await h.store('commands', [command()]);
        const before = await commands();
        let attempts = 0;
        let afterUse: unknown;

        const error = await settle(() =>
          h.transactions().run(async (tx) => {
            attempts += 1;
            if (attempts > 1) throw new Error('the run ran again');
            await port
              .createCommand(newCommand({ attempt_token: 'second' }), tx)
              .catch(() => undefined);
            afterUse = await port.commandByRequestKey(KEY, tx).then(
              (value: unknown) => value,
              (reason: unknown) => reason,
            );
            return 'swallowed';
          }),
        );

        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(afterUse).toBe(error);
        expect(attempts).toBe(1);
        expect(await commands()).toEqual(before);
      });

      it('a store failure that is no duplicate leaves as the store threw it, after one attempt', async () => {
        let attempts = 0;

        const error = await settle(() =>
          h.transactions().run(async (tx) => {
            attempts += 1;
            return h.brokenPort().createCommand(newCommand(), tx);
          }),
        );

        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(storeCode(error)).toBeDefined();
        expect(attempts).toBe(1);
      });
    });

    describe('failExpiredAttempt', () => {
      const fail = (tx: TransactionToken, now = NOW) =>
        port.failExpiredAttempt(FENCE, now, 'expired without media', tx);
      const inRun = (now = NOW) => h.transactions().run((tx) => fail(tx, now));

      it("fails the attempt's processing command whose lease ran out, removes its lease, and answers it after the write; another request key stored first stays", async () => {
        const wanted = command({
          compensation_token: 'kept',
          last_error: 'old',
        });

        const answer = await expectDecoyKeyKept(() => inRun(), wanted);

        const expected = {
          ...without(plain(wanted), 'lease_expires_at'),
          status: 'failed',
          last_error: 'expired without media',
          updatedAt: expect.any(Date),
        };
        expect(answer).toEqual(expected);
        expect(
          plain((await commands()).find((row) => row.request_key === KEY)!),
        ).toEqual(expected);
      });

      it('fails a command whose lease is at now, and one with no lease, each through its own branch', async () => {
        for (const stored of [
          command({ lease_expires_at: NOW }),
          without(command(), 'lease_expires_at'),
        ]) {
          await h.reset();
          await h.store('commands', [stored]);
          expect((await inRun())?.status).toBe('failed');
        }
      });

      it('leaves a command whose lease runs out one millisecond after now, or is stored null', async () => {
        await expectNoMatch(
          () => inRun(),
          command({ lease_expires_at: JUST_AFTER }),
        );
        if (h.supportsExplicitNullVsAbsent !== false) {
          await expectNoMatch(
            () => inRun(),
            command({ lease_expires_at: null }),
          );
        }
        await expectNoMatch(() => inRun(), command({ lease_expires_at: LIVE }));
      });

      it('leaves a command of another payload or another attempt under the same request key', async () => {
        await expectNoMatch(
          () => inRun(),
          command({ payload_hash: 'c'.repeat(64) }),
        );
        await expectNoMatch(
          () => inRun(),
          command({ attempt_token: 'another-attempt' }),
        );
      });

      it('leaves a command in every other status', async () => {
        for (const status of OTHER_STATUSES.processing) {
          await expectNoMatch(() => inRun(), command({ status }));
        }
      });

      it('fails the command whether or not it carries media: media is no clause of this write', async () => {
        await h.store('commands', [
          command({ planned_asset: ASSET, upload_state: 'planned' }),
        ]);

        expect((await inRun())?.status).toBe('failed');
      });

      it('a run that throws after the write leaves the command as it was', async () => {
        await expectRolledBack((tx) => fail(tx), [command()]);
      });
    });

    const CLAIM = {
      attempt_token: 'contract-attempt-b',
      lease_expires_at: NEW_LEASE,
    };

    describe('reclaimExpiredAttempt', () => {
      const reclaim = (tx: TransactionToken) =>
        port.reclaimExpiredAttempt(FENCE, NOW, CLAIM, tx);
      const inRun = () => h.transactions().run((tx) => reclaim(tx));

      it("gives the attempt's expired processing command without media the new attempt and lease and one more attempt, clears its compensation and error, and answers it; another request key stored first stays", async () => {
        const wanted = command({
          compensation_token: 'stale-compensation',
          compensation_claimed_at: T0,
          last_error: 'earlier failure',
        });

        const answer = await expectDecoyKeyKept(() => inRun(), wanted);

        expect(answer).toEqual({
          ...without(
            plain(wanted),
            'compensation_token',
            'compensation_claimed_at',
            'last_error',
          ),
          attempt_token: CLAIM.attempt_token,
          lease_expires_at: NEW_LEASE,
          attempts: 3,
          status: 'processing',
          updatedAt: expect.any(Date),
        });
      });

      it('counts a command that stores no attempts as its first', async () => {
        await h.store('commands', [without(command(), 'attempts')]);

        expect((await inRun())?.attempts).toBe(1);
      });

      it('reclaims a command whose lease is at now, and one with no lease, each through its own branch', async () => {
        for (const stored of [
          command({ lease_expires_at: NOW }),
          without(command(), 'lease_expires_at'),
        ]) {
          await h.reset();
          await h.store('commands', [stored]);
          expect((await inRun())?.attempt_token).toBe(CLAIM.attempt_token);
        }
      });

      it('leaves a command whose lease runs out one millisecond after now, or is stored null', async () => {
        await expectNoMatch(
          () => inRun(),
          command({ lease_expires_at: JUST_AFTER }),
        );
        if (h.supportsExplicitNullVsAbsent !== false) {
          await expectNoMatch(
            () => inRun(),
            command({ lease_expires_at: null }),
          );
        }
      });

      it('leaves a command that stores a planned object key, an upload state, or an upload state stored null', async () => {
        await expectNoMatch(() => inRun(), command({ planned_asset: ASSET }));
        await expectNoMatch(
          () => inRun(),
          command({ upload_state: 'planned' }),
        );
        if (h.supportsExplicitNullVsAbsent !== false) {
          await expectNoMatch(() => inRun(), command({ upload_state: null }));
        }
      });

      it('reclaims a command whose planned asset holds no object key', async () => {
        await h.store('commands', [
          command({ planned_asset: { url: ASSET.url } }),
        ]);

        expect((await inRun())?.attempt_token).toBe(CLAIM.attempt_token);
      });

      it('leaves a command of another payload, another attempt, or in every other status', async () => {
        await expectNoMatch(
          () => inRun(),
          command({ payload_hash: 'c'.repeat(64) }),
        );
        await expectNoMatch(
          () => inRun(),
          command({ attempt_token: 'another-attempt' }),
        );
        for (const status of OTHER_STATUSES.processing) {
          await expectNoMatch(() => inRun(), command({ status }));
        }
      });

      it('a run that throws after the write leaves the command as it was', async () => {
        await expectRolledBack((tx) => reclaim(tx), [command()]);
      });
    });

    describe('reclaimFailedAttempt', () => {
      const reclaim = (tx: TransactionToken) =>
        port.reclaimFailedAttempt(FENCE, CLAIM, tx);
      const inRun = () => h.transactions().run((tx) => reclaim(tx));
      const failed = (fields: Row = {}) =>
        command({ status: 'failed', last_error: 'it failed', ...fields });

      it("makes the attempt's failed command without media processing again with the new attempt and lease and one more attempt, clears its compensation and error, and answers it; another request key stored first stays", async () => {
        const wanted = failed({
          compensation_token: 'stale-compensation',
          compensation_claimed_at: T0,
        });

        const answer = await expectDecoyKeyKept(() => inRun(), wanted);

        expect(answer).toEqual({
          ...without(
            plain(wanted),
            'compensation_token',
            'compensation_claimed_at',
            'last_error',
          ),
          status: 'processing',
          attempt_token: CLAIM.attempt_token,
          lease_expires_at: NEW_LEASE,
          attempts: 3,
          updatedAt: expect.any(Date),
        });
      });

      it('reclaims a failed command whatever its lease: the lease is no clause of this write', async () => {
        for (const lease of [LIVE, null]) {
          await h.reset();
          await h.store('commands', [failed({ lease_expires_at: lease })]);
          expect((await inRun())?.status).toBe('processing');
        }
      });

      it('leaves a failed command that stores a planned object key or an upload state', async () => {
        await expectNoMatch(() => inRun(), failed({ planned_asset: ASSET }));
        await expectNoMatch(
          () => inRun(),
          failed({ upload_state: 'confirmed' }),
        );
      });

      it('leaves a command of another payload, another attempt, or in every other status', async () => {
        await expectNoMatch(
          () => inRun(),
          failed({ payload_hash: 'c'.repeat(64) }),
        );
        await expectNoMatch(
          () => inRun(),
          failed({ attempt_token: 'another-attempt' }),
        );
        for (const status of OTHER_STATUSES.failed) {
          await expectNoMatch(() => inRun(), failed({ status }));
        }
      });

      it('a run that throws after the write leaves the command as it was', async () => {
        await expectRolledBack((tx) => reclaim(tx), [failed()]);
      });
    });

    const COMPENSATION = {
      compensation_token: 'contract-compensation-b',
      last_error: 'the save failed',
      lease_expires_at: NEW_LEASE,
    };

    describe('beginCompensation', () => {
      const begin = (tx: TransactionToken) =>
        port.beginCompensation(FENCE, COMPENSATION, tx);
      const inRun = () => h.transactions().run((tx) => begin(tx));

      it("moves the attempt's processing command to compensating with the claim, clears its claim time, and answers it; another request key stored first stays", async () => {
        const wanted = command({
          lease_expires_at: LIVE,
          compensation_claimed_at: T0,
          upload_state: 'confirmed',
          planned_asset: ASSET,
        });

        const answer = await expectDecoyKeyKept(() => inRun(), wanted);

        expect(answer).toEqual({
          ...without(plain(wanted), 'compensation_claimed_at'),
          status: 'compensating',
          compensation_token: COMPENSATION.compensation_token,
          last_error: COMPENSATION.last_error,
          lease_expires_at: NEW_LEASE,
          updatedAt: expect.any(Date),
        });
      });

      it('begins whatever the lease and the media: neither is a clause of this write', async () => {
        for (const stored of [
          command({ lease_expires_at: LIVE }),
          command({ lease_expires_at: null }),
          without(command(), 'lease_expires_at'),
        ]) {
          await h.reset();
          await h.store('commands', [stored]);
          expect((await inRun())?.status).toBe('compensating');
        }
      });

      it('leaves a command of another payload, another attempt, or in every other status', async () => {
        await expectNoMatch(
          () => inRun(),
          command({ payload_hash: 'c'.repeat(64) }),
        );
        await expectNoMatch(
          () => inRun(),
          command({ attempt_token: 'another-attempt' }),
        );
        for (const status of OTHER_STATUSES.processing) {
          await expectNoMatch(() => inRun(), command({ status }));
        }
      });

      it('a run that throws after the write leaves the command as it was', async () => {
        await expectRolledBack((tx) => begin(tx), [command()]);
      });
    });

    describe('moveExpiredToCompensation', () => {
      const move = (tx: TransactionToken | null) =>
        port.moveExpiredToCompensation(FENCE, NOW, COMPENSATION, tx);
      const inRun = () => h.transactions().run((tx) => move(tx));
      const withMedia = (fields: Row = {}) =>
        command({ planned_asset: ASSET, upload_state: 'planned', ...fields });

      it("moves the attempt's expired processing command with media to compensating with the claim, clears its claim time, and answers it; another request key stored first stays", async () => {
        const wanted = withMedia({ compensation_claimed_at: T0 });

        const answer = await expectDecoyKeyKept(() => inRun(), wanted);

        expect(answer).toEqual({
          ...without(plain(wanted), 'compensation_claimed_at'),
          status: 'compensating',
          compensation_token: COMPENSATION.compensation_token,
          last_error: COMPENSATION.last_error,
          lease_expires_at: NEW_LEASE,
          updatedAt: expect.any(Date),
        });
      });

      it('moves a command that stores only a planned object key, and one that stores only an upload state, each through its own branch', async () => {
        for (const stored of [
          command({ planned_asset: ASSET }),
          command({ upload_state: 'confirmed' }),
        ]) {
          await h.reset();
          await h.store('commands', [stored]);
          expect((await inRun())?.status).toBe('compensating');
        }
      });

      it('leaves a command that carries no media, or whose planned asset holds no object key', async () => {
        await expectNoMatch(() => inRun(), command());
        await expectNoMatch(
          () => inRun(),
          command({ planned_asset: { url: ASSET.url } }),
        );
      });

      it('moves a command whose lease is at now, and one with no lease, each through its own branch; leaves one a millisecond after now or stored null', async () => {
        for (const stored of [
          withMedia({ lease_expires_at: NOW }),
          without(withMedia(), 'lease_expires_at'),
        ]) {
          await h.reset();
          await h.store('commands', [stored]);
          expect((await inRun())?.status).toBe('compensating');
        }
        await expectNoMatch(
          () => inRun(),
          withMedia({ lease_expires_at: JUST_AFTER }),
        );
        if (h.supportsExplicitNullVsAbsent !== false) {
          await expectNoMatch(
            () => inRun(),
            withMedia({ lease_expires_at: null }),
          );
        }
      });

      it('leaves a command of another payload, another attempt, or in every other status', async () => {
        await expectNoMatch(
          () => inRun(),
          withMedia({ payload_hash: 'c'.repeat(64) }),
        );
        await expectNoMatch(
          () => inRun(),
          withMedia({ attempt_token: 'another-attempt' }),
        );
        for (const status of OTHER_STATUSES.processing) {
          await expectNoMatch(() => inRun(), withMedia({ status }));
        }
      });

      it('with a token, a run that throws after the write leaves the command as it was', async () => {
        await expectRolledBack((tx) => move(tx), [withMedia()]);
      });

      it('with null, the write lands at once and stays when the run around it throws', async () => {
        await h.store('commands', [withMedia()]);

        await expect(
          h.transactions().run(async () => {
            await move(null);
            throw new Error('the run fails after the write');
          }),
        ).rejects.toThrow('the run fails after the write');

        expect((await commands())[0]).toEqual(
          expect.objectContaining({
            status: 'compensating',
            compensation_token: COMPENSATION.compensation_token,
          }),
        );
      });
    });

    describe('renewExpiredCompensation', () => {
      const HELD = 'contract-compensation-a';
      const RENEWAL = {
        compensation_token: 'contract-compensation-c',
        lease_expires_at: NEW_LEASE,
      };
      const renew = (tx: TransactionToken | null) =>
        port.renewExpiredCompensation(FENCE, HELD, NOW, RENEWAL, tx);
      const inRun = () => h.transactions().run((tx) => renew(tx));
      const compensating = (fields: Row = {}) =>
        command({
          status: 'compensating',
          compensation_token: HELD,
          last_error: 'the save failed',
          planned_asset: ASSET,
          ...fields,
        });

      it("gives the attempt's expired compensating command that holds the token the renewal, clears its claim time, and answers it; another request key stored first stays", async () => {
        const wanted = compensating({ compensation_claimed_at: T0 });

        const answer = await expectDecoyKeyKept(() => inRun(), wanted);

        expect(answer).toEqual({
          ...without(plain(wanted), 'compensation_claimed_at'),
          compensation_token: RENEWAL.compensation_token,
          lease_expires_at: NEW_LEASE,
          updatedAt: expect.any(Date),
        });
      });

      it('leaves a command that holds another compensation token or none', async () => {
        await expectNoMatch(
          () => inRun(),
          compensating({ compensation_token: 'another-compensation' }),
        );
        await expectNoMatch(
          () => inRun(),
          without(compensating(), 'compensation_token'),
        );
      });

      it('renews a command whose lease is at now, and one with no lease, each through its own branch; leaves one a millisecond after now or stored null', async () => {
        for (const stored of [
          compensating({ lease_expires_at: NOW }),
          without(compensating(), 'lease_expires_at'),
        ]) {
          await h.reset();
          await h.store('commands', [stored]);
          expect((await inRun())?.compensation_token).toBe(
            RENEWAL.compensation_token,
          );
        }
        await expectNoMatch(
          () => inRun(),
          compensating({ lease_expires_at: JUST_AFTER }),
        );
        if (h.supportsExplicitNullVsAbsent !== false) {
          await expectNoMatch(
            () => inRun(),
            compensating({ lease_expires_at: null }),
          );
        }
      });

      it('leaves a command of another payload, another attempt, or in every other status', async () => {
        await expectNoMatch(
          () => inRun(),
          compensating({ payload_hash: 'c'.repeat(64) }),
        );
        await expectNoMatch(
          () => inRun(),
          compensating({ attempt_token: 'another-attempt' }),
        );
        for (const status of OTHER_STATUSES.compensating) {
          await expectNoMatch(() => inRun(), compensating({ status }));
        }
      });

      it('with a token, a run that throws after the write leaves the command as it was', async () => {
        await expectRolledBack((tx) => renew(tx), [compensating()]);
      });

      it('with null, the write lands at once and stays when the run around it throws', async () => {
        await h.store('commands', [compensating()]);

        await expect(
          h.transactions().run(async () => {
            await renew(null);
            throw new Error('the run fails after the write');
          }),
        ).rejects.toThrow('the run fails after the write');

        expect((await commands())[0]).toEqual(
          expect.objectContaining({
            compensation_token: RENEWAL.compensation_token,
          }),
        );
      });
    });

    describe('activeCategory', () => {
      it("answers an 'active' category and one with no lifecycle_status, each through its own branch, as plain rows; another category is stored first", async () => {
        const decoy = category('decoy', { lifecycle_status: 'active' });
        const active = category('active', { lifecycle_status: 'active' });
        const legacy = category('legacy');
        await h.store('categories', [decoy, active, legacy]);

        const row = await port.activeCategory(text(active._id));
        expectExactPortRow(row, Object.keys(active));
        expect(row).toEqual(plain(active));
        expect(await port.activeCategory(text(legacy._id))).toEqual(
          plain(legacy),
        );
      });

      it('answers null for a retired, a purging, a null lifecycle_status, a missing category, and one stored with the id as text', async () => {
        const retired = category('retired', { lifecycle_status: 'retired' });
        const purging = category('purging', { lifecycle_status: 'purging' });
        const nulled = category('nulled', { lifecycle_status: null });
        const textId = h.newId();
        await h.store('categories', [
          retired,
          purging,
          nulled,
          ...(h.supportsStringVsObjectId === false
            ? []
            : [
                category('text id', {
                  _id: text(textId),
                  lifecycle_status: 'active',
                }),
              ]),
        ]);

        for (const id of [
          retired._id,
          purging._id,
          nulled._id,
          ...(h.supportsStringVsObjectId === false ? [] : [textId]),
          h.newId(),
        ]) {
          expect(await port.activeCategory(text(id))).toBeNull();
        }
      });
    });

    describe('categoryPolicy', () => {
      it("answers the category's policy as a plain row; another category's policy is stored first", async () => {
        const categoryId = h.newId();
        const wanted = {
          _id: h.newId(),
          category_id: categoryId,
          terms: { primary_locale: 'en', translations: { en: 'Terms' } },
          createdAt: T0,
          updatedAt: T0,
        };
        await h.store('policies', [
          { ...wanted, _id: h.newId(), category_id: h.newId() },
          wanted,
        ]);

        expect(await port.categoryPolicy(text(categoryId))).toEqual(
          plain(wanted),
        );
      });

      it('answers null for a category with no policy, and for a policy stored with the category id as text', async () => {
        if (h.supportsStringVsObjectId === false) return;
        const categoryId = h.newId();
        await h.store('policies', [
          { _id: h.newId(), category_id: h.newId() },
          { _id: h.newId(), category_id: text(categoryId) },
        ]);

        expect(await port.categoryPolicy(text(categoryId))).toBeNull();
      });
    });

    describe('tombstonedSource', () => {
      it('answers the tombstoned source identity under the key, of any source; the same key not tombstoned and another key tombstoned are stored first', async () => {
        const wanted = source({
          source: 'legacy',
          tombstoned: true,
          active: false,
        });
        await h.store('sources', [
          source({ source: 'involve', tombstoned: false }),
          source({ source_key: 'another source', tombstoned: true }),
          wanted,
        ]);

        expect(await port.tombstonedSource('contract source', null)).toEqual(
          plain(wanted),
        );
      });

      it('answers null when no identity under the key is tombstoned', async () => {
        await h.store('sources', [
          source({ tombstoned: false }),
          source({
            source: 'involve',
            source_key: 'another source',
            tombstoned: true,
          }),
        ]);

        expect(await port.tombstonedSource('contract source', null)).toBeNull();
      });

      it("with a token it reads inside the run: the run's own tombstone is seen there, and with null not until the run commits; a missing key answers null there", async () => {
        const seen: unknown[] = [];

        await h.transactions().run(async (tx) => {
          await h.store('sources', [source({ tombstoned: true })], tx);
          seen.push(
            (await port.tombstonedSource('contract source', tx))?.source_key,
          );
          seen.push(await port.tombstonedSource('contract source', null));
          seen.push(await port.tombstonedSource('missing source', tx));
        });

        expect(seen).toEqual(['contract source', null, null]);
      });
    });

    describe('activeSourceOfAnotherCategory', () => {
      it("answers an active identity under the key of another category; the category's own identity and an inactive one are stored first", async () => {
        const own = h.newId();
        const other = h.newId();
        const wanted = source({ source: 'legacy', category_id: other });
        await h.store('sources', [
          source({ category_id: own }),
          source({ source: 'involve', category_id: other, active: false }),
          source({ source_key: 'another source', category_id: other }),
          wanted,
        ]);

        expect(
          await port.activeSourceOfAnotherCategory(
            'contract source',
            text(own),
            null,
          ),
        ).toEqual(plain(wanted));
      });

      it("answers null when the only active identity under the key is the category's own", async () => {
        const own = h.newId();
        await h.store('sources', [
          source({ category_id: own }),
          source({ source: 'involve', category_id: h.newId(), active: false }),
        ]);

        expect(
          await port.activeSourceOfAnotherCategory(
            'contract source',
            text(own),
            null,
          ),
        ).toBeNull();
      });

      it('with no category, answers an active identity of any category, its own included', async () => {
        const own = h.newId();
        const wanted = source({ category_id: own });
        await h.store('sources', [
          source({ source: 'involve', active: false }),
          wanted,
        ]);

        expect(
          await port.activeSourceOfAnotherCategory(
            'contract source',
            null,
            null,
          ),
        ).toEqual(plain(wanted));
      });

      it('answers an identity that stores the category id as text: it is not the category id', async () => {
        if (h.supportsStringVsObjectId === false) return;
        const own = h.newId();
        await h.store('sources', [source({ category_id: text(own) })]);

        expect(
          (
            await port.activeSourceOfAnotherCategory(
              'contract source',
              text(own),
              null,
            )
          )?.category_id,
        ).toBe(text(own));
      });

      it("with a token it reads inside the run: the run's own identity is seen there, and with null not until the run commits; a missing key answers null there", async () => {
        const seen: unknown[] = [];
        const other = h.newId();

        await h.transactions().run(async (tx) => {
          await h.store('sources', [source({ category_id: other })], tx);
          seen.push(
            (
              await port.activeSourceOfAnotherCategory(
                'contract source',
                null,
                tx,
              )
            )?.source_key,
          );
          seen.push(
            await port.activeSourceOfAnotherCategory(
              'contract source',
              null,
              null,
            ),
          );
          seen.push(
            await port.activeSourceOfAnotherCategory(
              'missing source',
              null,
              tx,
            ),
          );
        });

        expect(seen).toEqual(['contract source', null, null]);
      });
    });

    describe('activeCategoryNamed', () => {
      it("answers an 'active' category with exactly the name; another name and the name in another case are stored first", async () => {
        const wanted = category('travel', { lifecycle_status: 'active' });
        await h.store('categories', [
          category('travel deals', { lifecycle_status: 'active' }),
          category('travel upper', {
            name_normalized: 'CONTRACT TRAVEL',
            lifecycle_status: 'active',
          }),
          wanted,
        ]);

        expect(
          await port.activeCategoryNamed('contract travel', null, null),
        ).toEqual(plain(wanted));
      });

      it('answers a category with no lifecycle_status through its own branch', async () => {
        const wanted = category('travel');
        await h.store('categories', [wanted]);

        expect(
          await port.activeCategoryNamed('contract travel', null, null),
        ).toEqual(plain(wanted));
      });

      it('answers null for the name on a retired, a purging and a null lifecycle_status', async () => {
        for (const lifecycle of ['retired', 'purging', null]) {
          await h.reset();
          await h.store('categories', [
            category('travel', { lifecycle_status: lifecycle }),
          ]);
          expect(
            await port.activeCategoryNamed('contract travel', null, null),
          ).toBeNull();
        }
      });

      it('leaves out the excluded category, and only it', async () => {
        const named = category('travel', { lifecycle_status: 'active' });
        await h.store('categories', [named]);

        expect(
          await port.activeCategoryNamed(
            'contract travel',
            text(named._id),
            null,
          ),
        ).toBeNull();
        expect(
          await port.activeCategoryNamed(
            'contract travel',
            text(h.newId()),
            null,
          ),
        ).toEqual(plain(named));
      });

      it("with a token it reads inside the run: the run's own category is seen there, and with null not until the run commits; a missing name answers null there", async () => {
        const seen: unknown[] = [];

        await h.transactions().run(async (tx) => {
          await h.store('categories', [category('travel')], tx);
          seen.push(
            (await port.activeCategoryNamed('contract travel', null, tx))?.name,
          );
          seen.push(
            await port.activeCategoryNamed('contract travel', null, null),
          );
          seen.push(
            await port.activeCategoryNamed('contract missing', null, tx),
          );
        });

        expect(seen).toEqual(['Contract travel', null, null]);
      });
    });

    describe('activeLegacyCategoryNames', () => {
      const legacy = (label: string, fields: Row = {}) =>
        without(category(label, fields), 'name_normalized');

      it('answers the id and name, and nothing else, of every active category that stores no normalised name; the decoys are stored first', async () => {
        const wantedActive = legacy('active one', {
          lifecycle_status: 'active',
        });
        const wantedLegacy = legacy('no lifecycle');
        await h.store('categories', [
          category('normalised', { lifecycle_status: 'active' }),
          category('normalised null', { name_normalized: null }),
          legacy('retired', { lifecycle_status: 'retired' }),
          legacy('purging', { lifecycle_status: 'purging' }),
          legacy('nulled', { lifecycle_status: null }),
          wantedActive,
          wantedLegacy,
        ]);

        const rows = await port.activeLegacyCategoryNames(null, null);

        expect(
          [...rows].sort((a, b) =>
            String(a.name).localeCompare(String(b.name)),
          ),
        ).toEqual(
          [wantedActive, wantedLegacy]
            .map((row) => ({ _id: text(row._id), name: row.name }))
            .sort((a, b) => String(a.name).localeCompare(String(b.name))),
        );
        for (const row of rows) expectExactPortRow(row, ['_id', 'name']);
      });

      it('leaves out the excluded category, and only it', async () => {
        const first = legacy('first');
        const second = legacy('second');
        await h.store('categories', [first, second]);

        expect(
          (await port.activeLegacyCategoryNames(text(first._id), null)).map(
            (row) => row._id,
          ),
        ).toEqual([text(second._id)]);
      });

      it('answers [] when every category stores a normalised name', async () => {
        await h.store('categories', [category('normalised')]);

        expect(await port.activeLegacyCategoryNames(null, null)).toEqual([]);
      });

      it("with a token it reads inside the run: the run's own legacy category is seen there, and with null not until the run commits", async () => {
        const seen: unknown[] = [];
        const inRun = legacy('in run');

        await h.transactions().run(async (tx) => {
          await h.store('categories', [category('normalised in run')], tx);
          seen.push(await port.activeLegacyCategoryNames(null, tx));
          await h.store('categories', [inRun], tx);
          seen.push(
            (await port.activeLegacyCategoryNames(null, tx)).map(
              (row) => row.name,
            ),
          );
          seen.push(await port.activeLegacyCategoryNames(null, null));
        });

        expect(seen).toEqual([[], [inRun.name], []]);
      });
    });

    describe('the save commit (#6462 Part 12B)', () => {
      const CONTENT = {
        primary_locale: 'th',
        translations: { th: 'ข้อความ', en: 'text' },
      };
      const MEDIA_UPLOAD = { object_key: ASSET.object_key };
      const RESPONSE = {
        category: { name: 'Saved', revision: 2 },
        policy: { terms: CONTENT },
      };
      const inRun = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
        h.transactions().run(fn);
      const media = (fields: Row = {}): Row =>
        command({
          upload_state: 'confirmed',
          planned_asset: { object_key: ASSET.object_key },
          ...fields,
        });
      const policy = (categoryId: unknown, fields: Row = {}): Row => ({
        _id: h.newId(),
        category_id: categoryId,
        banner: CONTENT,
        terms: CONTENT,
        createdAt: T0,
        updatedAt: T0,
        ...fields,
      });
      const banner = { url: ASSET.url, asset: ASSET };
      const newCategory = (label: string, fields: Row = {}) => ({
        category_id: text(h.newId()),
        name: `Saved ${label}`,
        name_normalized: `saved ${label}`,
        icon_key: 'default',
        banner: null,
        ...fields,
      });
      const categoriesRows = () => h.rows('categories');
      const policiesRows = () => h.rows('policies');
      const sourcesRows = () => h.rows('sources');
      const byId = (rows: Row[], id: unknown) =>
        rows.find((row) => text(row._id) === text(id));

      describe('ownedCommand', () => {
        const owned = (upload: { object_key: string } | null) =>
          inRun((tx) => port.ownedCommand(FENCE, upload, tx));

        it("without an upload, answers the attempt's processing command that carries no media, as a plain row; another request key is stored first", async () => {
          const wanted = command({ lease_expires_at: LIVE });
          const decoy = command({ request_key: `${KEY}-other` });
          await h.store('commands', [decoy, wanted]);

          const row = await owned(null);

          expectExactPortRow(row, Object.keys(wanted));
          expect(row).toEqual(plain(wanted));
        });

        it('without an upload, answers null for a planned object key, an upload state, an upload state stored null, another payload, another attempt and every other status', async () => {
          const stored = [
            command({ planned_asset: { object_key: 'k' } }),
            command({ upload_state: 'confirmed' }),
            ...(h.supportsExplicitNullVsAbsent === false
              ? []
              : [command({ upload_state: null })]),
            command({ payload_hash: 'c'.repeat(64) }),
            command({ attempt_token: 'another-attempt' }),
            ...['compensating', 'committed', 'failed'].map((status) =>
              command({ status }),
            ),
          ];
          for (const row of stored) {
            await h.reset();
            await h.store('commands', [row]);
            expect(await owned(null)).toBeNull();
          }
        });

        it('without an upload, a planned asset that holds no object key carries no media', async () => {
          const wanted = command({ planned_asset: { sha256: 'x' } });
          await h.store('commands', [wanted]);

          expect(await owned(null)).toEqual(plain(wanted));
        });

        it('with an upload, answers the processing command whose upload is confirmed under exactly its object key; the decoys are stored first', async () => {
          const wanted = media();
          await h.store('commands', [media({ request_key: 'd-key' }), wanted]);

          expect(await owned(MEDIA_UPLOAD)).toEqual(plain(wanted));
        });

        it('with an upload, answers null for a pending upload, another object key, no media, another payload, another attempt and every other status', async () => {
          const stored = [
            media({
              upload_state:
                h.supportsLegacyExtraFields === false ? 'planned' : 'pending',
            }),
            media({ planned_asset: { object_key: 'another/object.png' } }),
            command(),
            media({ payload_hash: 'c'.repeat(64) }),
            media({ attempt_token: 'another-attempt' }),
            ...['compensating', 'committed', 'failed'].map((status) =>
              media({ status }),
            ),
          ];
          for (const row of stored) {
            await h.reset();
            await h.store('commands', [row]);
            expect(await owned(MEDIA_UPLOAD)).toBeNull();
          }
        });

        it("reads inside the run: the run's own command is seen there", async () => {
          let seen: unknown;
          await inRun(async (tx) => {
            await port.createCommand(newCommand(), tx);
            seen = (await port.ownedCommand(FENCE, null, tx))?.request_key;
          });

          expect(seen).toBe(KEY);
        });
      });

      describe('commitCommand', () => {
        const commit = (upload: { object_key: string } | null = null) =>
          inRun((tx) => port.commitCommand(FENCE, upload, RESPONSE, tx));

        it("commits the attempt's processing command with the response, removes its lease, compensation and error, and answers it after the write; another request key stored first stays", async () => {
          const wanted = command({
            compensation_token: 'kept',
            compensation_claimed_at: T0,
            last_error: 'old',
          });

          const answer = await expectDecoyKeyKept(() => commit(), wanted);

          const expected = {
            ...without(
              plain(wanted),
              'lease_expires_at',
              'compensation_token',
              'compensation_claimed_at',
              'last_error',
            ),
            status: 'committed',
            response: RESPONSE,
            updatedAt: expect.any(Date),
          };
          expect(answer).toEqual(expected);
          expect(
            plain((await commands()).find((row) => row.request_key === KEY)!),
          ).toEqual(expected);
        });

        it('without an upload, commits whatever media the command carries: media is no clause of that write', async () => {
          for (const stored of [media(), command({ upload_state: null })]) {
            await h.reset();
            await h.store('commands', [stored]);

            expect((await commit())?.status).toBe('committed');
          }
        });

        it('with an upload, commits the command whose upload is confirmed under exactly its object key', async () => {
          await h.store('commands', [media({ request_key: 'd-key' }), media()]);

          expect((await commit(MEDIA_UPLOAD))?.status).toBe('committed');
        });

        it('with an upload, leaves a pending upload, another object key and no media', async () => {
          for (const stored of [
            media({
              upload_state:
                h.supportsLegacyExtraFields === false ? 'planned' : 'pending',
            }),
            media({ planned_asset: { object_key: 'another/object.png' } }),
            command(),
          ]) {
            await expectNoMatch(() => commit(MEDIA_UPLOAD), stored);
          }
        });

        it('leaves a command of another payload, another attempt, or in every other status', async () => {
          for (const stored of [
            command({ payload_hash: 'c'.repeat(64) }),
            command({ attempt_token: 'another-attempt' }),
            ...['compensating', 'committed', 'failed'].map((status) =>
              command({ status }),
            ),
          ]) {
            await expectNoMatch(() => commit(), stored);
          }
        });

        it('a run that throws after the write leaves the command as it was', async () => {
          await expectRolledBack(
            (tx) => port.commitCommand(FENCE, null, RESPONSE, tx),
            [command()],
          );
        });
      });

      describe('activeCategoryInRun', () => {
        it("answers an 'active' category and one with no lifecycle_status, each through its own branch, as plain rows; another category is stored first", async () => {
          const decoy = category('decoy', { lifecycle_status: 'active' });
          const active = category('active', { lifecycle_status: 'active' });
          const legacy = category('legacy');
          await h.store('categories', [decoy, active, legacy]);

          const row = await inRun((tx) =>
            port.activeCategoryInRun(text(active._id), tx),
          );
          expectExactPortRow(row, Object.keys(active));
          expect(row).toEqual(plain(active));
          expect(
            await inRun((tx) => port.activeCategoryInRun(text(legacy._id), tx)),
          ).toEqual(plain(legacy));
        });

        it('answers null for a retired, a purging, a null lifecycle_status, a missing category, and one stored with the id as text', async () => {
          const retired = category('retired', { lifecycle_status: 'retired' });
          const purging = category('purging', { lifecycle_status: 'purging' });
          const nulled = category('nulled', { lifecycle_status: null });
          const textId = h.newId();
          await h.store('categories', [
            retired,
            purging,
            nulled,
            ...(h.supportsStringVsObjectId === false
              ? []
              : [
                  category('text id', {
                    _id: text(textId),
                    lifecycle_status: 'active',
                  }),
                ]),
          ]);

          for (const id of [
            retired._id,
            purging._id,
            nulled._id,
            ...(h.supportsStringVsObjectId === false ? [] : [textId]),
            h.newId(),
          ]) {
            expect(
              await inRun((tx) => port.activeCategoryInRun(text(id), tx)),
            ).toBeNull();
          }
        });

        it("reads inside the run: the run's own category is seen there and not outside until it commits", async () => {
          const created = newCategory('seen');
          const seen: unknown[] = [];

          await inRun(async (tx) => {
            await port.createCategory(created, tx);
            seen.push(
              (await port.activeCategoryInRun(created.category_id, tx))?.name,
            );
            seen.push(await port.activeCategory(created.category_id));
          });

          expect(seen).toEqual([created.name, null]);
        });
      });

      describe('categoryPolicyInRun', () => {
        it("answers the category's policy as a plain row; another category's policy is stored first", async () => {
          const id = h.newId();
          const wanted = policy(id);
          await h.store('policies', [policy(h.newId()), wanted]);

          const row = await inRun((tx) =>
            port.categoryPolicyInRun(text(id), tx),
          );

          expectExactPortRow(row, Object.keys(wanted));
          expect(row).toEqual(plain(wanted));
        });

        it('answers null for a category with no policy, and for a policy stored with the category id as text', async () => {
          if (h.supportsStringVsObjectId === false) return;
          const id = h.newId();
          await h.store('policies', [policy(text(id)), policy(h.newId())]);

          expect(
            await inRun((tx) => port.categoryPolicyInRun(text(id), tx)),
          ).toBeNull();
        });

        it("reads inside the run: the run's own policy is seen there and not outside until it commits", async () => {
          const id = text(h.newId());
          const seen: unknown[] = [];

          await inRun(async (tx) => {
            await port.savePolicy(id, { $set: { terms: CONTENT } }, tx);
            seen.push((await port.categoryPolicyInRun(id, tx))?.terms);
            seen.push(await port.categoryPolicy(id));
          });

          expect(seen).toEqual([CONTENT, null]);
        });
      });

      describe('createCategory', () => {
        it('stores an active category at revision 1 with the banner it was given, stamped, when the run commits, and answers it as a plain row', async () => {
          const decoy = category('decoy', { lifecycle_status: 'active' });
          await h.store('categories', [decoy]);
          const given = newCategory('with banner', { banner });

          const answer = await inRun((tx) => port.createCategory(given, tx));

          const stored = byId(await categoriesRows(), given.category_id)!;
          const expected = {
            _id: given.category_id,
            name: given.name,
            name_normalized: given.name_normalized,
            icon_key: 'default',
            lifecycle_status: 'active',
            revision: 1,
            banner: ASSET.url,
            banner_asset: ASSET,
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
            ...(h.supportsMongooseVersionKey === false ? {} : { __v: 0 }),
          };
          expect(plain(stored)).toEqual(expected);
          expect(text(stored._id)).toBe(given.category_id);
          expectExactPortRow(answer, Object.keys(expected));
          expect(answer).toEqual(expected);
          expect(byId(await categoriesRows(), decoy._id)).toEqual(decoy);
          expect(await categoriesRows()).toHaveLength(2);
        });

        it('stores no banner when it was given none', async () => {
          const given = newCategory('no banner');

          const answer = await inRun((tx) => port.createCategory(given, tx));

          expect(Object.keys(answer)).not.toEqual(
            expect.arrayContaining(['banner']),
          );
          expect(answer).not.toHaveProperty('banner_asset');
          expect(
            byId(await categoriesRows(), given.category_id),
          ).not.toHaveProperty('banner');
        });

        it('a run that throws after the create stores nothing', async () => {
          await expect(
            inRun(async (tx) => {
              await port.createCategory(newCategory('rolled back'), tx);
              throw new Error('the run fails after the write');
            }),
          ).rejects.toThrow('the run fails after the write');

          expect(await categoriesRows()).toEqual([]);
        });

        it('a category already under the name, or under the normalised name, ends the run with DuplicateKeyError after one attempt, and nothing commits', async () => {
          const existing = category('taken', { lifecycle_status: 'active' });
          await h.store('categories', [existing]);
          for (const given of [
            newCategory('x', { name: existing.name }),
            newCategory('y', { name_normalized: existing.name_normalized }),
          ]) {
            let attempts = 0;

            const error = await settle(() =>
              inRun(async (tx) => {
                attempts += 1;
                await port.createCategory(given, tx);
              }),
            );

            expect(error).toBeInstanceOf(DuplicateKeyError);
            expect(attempts).toBe(1);
            expect(await categoriesRows()).toEqual([existing]);
          }
        });
      });

      describe('editCategory', () => {
        const edit = (fields: Row = {}) => ({
          name: 'Edited',
          name_normalized: 'edited',
          icon_key: 'beauty',
          banner: null,
          ...fields,
        });

        it("changes the active category's name, icon and lifecycle, adds one to its revision, restamps it, and answers it after the write; another category is stored first and stays", async () => {
          const decoy = category('decoy', { lifecycle_status: 'active' });
          const wanted = category('wanted', {
            lifecycle_status: 'active',
            banner: 'https://media.example/old.png',
          });
          await h.store('categories', [decoy, wanted]);

          const answer = await inRun((tx) =>
            port.editCategory(text(wanted._id), edit(), tx),
          );

          const expected = {
            ...plain(wanted),
            name: 'Edited',
            name_normalized: 'edited',
            icon_key: 'beauty',
            lifecycle_status: 'active',
            revision: 2,
            updatedAt: expect.any(Date),
          };
          expect(answer).toEqual(expected);
          expect((answer as Row).updatedAt).not.toEqual(T0);
          expect(plain(byId(await categoriesRows(), wanted._id)!)).toEqual(
            expected,
          );
          expect(byId(await categoriesRows(), decoy._id)).toEqual(decoy);
        });

        it('with a banner, sets the banner and its asset; without one, leaves the stored banner as it was', async () => {
          const wanted = category('wanted', {
            lifecycle_status: 'active',
            banner: 'https://media.example/old.png',
          });
          await h.store('categories', [wanted]);

          const kept = await inRun((tx) =>
            port.editCategory(text(wanted._id), edit(), tx),
          );
          expect(kept?.banner).toBe('https://media.example/old.png');
          expect(kept).not.toHaveProperty('banner_asset');

          const replaced = await inRun((tx) =>
            port.editCategory(text(wanted._id), edit({ banner }), tx),
          );
          expect(replaced).toEqual(
            expect.objectContaining({
              banner: ASSET.url,
              banner_asset: ASSET,
              revision: 3,
            }),
          );
        });

        it('edits a category with no lifecycle_status through its own branch and makes it active', async () => {
          const legacy = category('legacy');
          await h.store('categories', [legacy]);

          const answer = await inRun((tx) =>
            port.editCategory(text(legacy._id), edit(), tx),
          );

          expect(answer?.lifecycle_status).toBe('active');
          expect(answer?.revision).toBe(2);
        });

        it('answers null and leaves every row for a retired, a purging, a null lifecycle_status, a missing category, and one stored with the id as text', async () => {
          const textId = h.newId();
          const stored = [
            category('retired', { lifecycle_status: 'retired' }),
            category('purging', { lifecycle_status: 'purging' }),
            category('nulled', { lifecycle_status: null }),
            ...(h.supportsStringVsObjectId === false
              ? []
              : [
                  category('text id', {
                    _id: text(textId),
                    lifecycle_status: 'active',
                  }),
                ]),
          ];
          await h.store('categories', stored);
          const before = await categoriesRows();

          for (const id of [
            stored[0]._id,
            stored[1]._id,
            stored[2]._id,
            ...(h.supportsStringVsObjectId === false ? [] : [textId]),
            h.newId(),
          ]) {
            expect(
              await inRun((tx) => port.editCategory(text(id), edit(), tx)),
            ).toBeNull();
          }
          expect(await categoriesRows()).toEqual(before);
        });

        it('a name or a normalised name another category holds ends the run with DuplicateKeyError after one attempt, and nothing commits', async () => {
          const other = category('other', { lifecycle_status: 'active' });
          const wanted = category('wanted', { lifecycle_status: 'active' });
          await h.store('categories', [other, wanted]);
          const before = await categoriesRows();
          for (const change of [
            edit({ name: other.name }),
            edit({ name_normalized: other.name_normalized }),
          ]) {
            let attempts = 0;

            const error = await settle(() =>
              inRun(async (tx) => {
                attempts += 1;
                await port.editCategory(text(wanted._id), change, tx);
              }),
            );

            expect(error).toBeInstanceOf(DuplicateKeyError);
            expect(attempts).toBe(1);
            expect(await categoriesRows()).toEqual(before);
          }
        });

        it('a run that throws after the write leaves the category as it was', async () => {
          const wanted = category('wanted', { lifecycle_status: 'active' });
          await h.store('categories', [wanted]);
          const before = await categoriesRows();

          await expect(
            inRun(async (tx) => {
              expect(
                await port.editCategory(text(wanted._id), edit(), tx),
              ).not.toBeNull();
              throw new Error('the run fails after the write');
            }),
          ).rejects.toThrow('the run fails after the write');

          expect(await categoriesRows()).toEqual(before);
        });
      });

      describe('savePolicy', () => {
        it("creates the policy of a category that has none, stamped, and answers it as a plain row; another category's policy is stored first and stays", async () => {
          const decoy = policy(h.newId());
          await h.store('policies', [decoy]);
          const id = h.newId();

          const answer = await inRun((tx) =>
            port.savePolicy(
              text(id),
              { $set: { banner: CONTENT, terms: CONTENT } },
              tx,
            ),
          );

          const stored = (await policiesRows()).find(
            (row) => text(row.category_id) === text(id),
          )!;
          const expected = {
            _id: text(stored._id),
            category_id: text(id),
            banner: CONTENT,
            terms: CONTENT,
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
            ...(h.supportsMongooseVersionKey === false ? {} : { __v: 0 }),
          };
          expect(plain(stored)).toEqual(expected);
          expectExactPortRow(answer, Object.keys(expected));
          expect(answer).toEqual(expected);
          expect(byId(await policiesRows(), decoy._id)).toEqual(decoy);
          expect(await policiesRows()).toHaveLength(2);
        });

        it("changes only what the update sets in the category's own policy, and answers it after the write", async () => {
          const id = h.newId();
          const decoy = policy(h.newId());
          const wanted = policy(id);
          await h.store('policies', [decoy, wanted]);
          const next = { ...CONTENT, translations: { th: 'ใหม่' } };

          const answer = await inRun((tx) =>
            port.savePolicy(text(id), { $set: { banner: next } }, tx),
          );

          expect(answer).toEqual({
            ...plain(wanted),
            banner: next,
            updatedAt: expect.any(Date),
          });
          expect((answer as Row).updatedAt).not.toEqual(T0);
          expect(await policiesRows()).toHaveLength(2);
          expect(byId(await policiesRows(), decoy._id)).toEqual(decoy);
        });

        it('removes what the update unsets', async () => {
          const id = h.newId();
          await h.store('policies', [policy(id)]);

          const answer = await inRun((tx) =>
            port.savePolicy(
              text(id),
              { $set: { terms: CONTENT }, $unset: { banner: 1 } },
              tx,
            ),
          );

          expect(answer).not.toHaveProperty('banner');
          expect(answer.terms).toEqual(CONTENT);
        });

        it("a policy stored with the category id as text is not the category's: another policy is created", async () => {
          if (h.supportsStringVsObjectId === false) return;
          const id = h.newId();
          const textual = policy(text(id));
          await h.store('policies', [textual]);

          await inRun((tx) =>
            port.savePolicy(text(id), { $set: { terms: CONTENT } }, tx),
          );

          expect(await policiesRows()).toHaveLength(2);
          expect(byId(await policiesRows(), textual._id)).toEqual(textual);
        });

        it('a run that throws after the write stores and changes nothing', async () => {
          const id = h.newId();
          const wanted = policy(id);
          await h.store('policies', [wanted]);
          const before = await policiesRows();

          await expect(
            inRun(async (tx) => {
              await port.savePolicy(text(id), { $set: { terms: null } }, tx);
              await port.savePolicy(
                text(h.newId()),
                { $set: { terms: CONTENT } },
                tx,
              );
              throw new Error('the run fails after the write');
            }),
          ).rejects.toThrow('the run fails after the write');

          expect(await policiesRows()).toEqual(before);
        });
      });

      describe('saveSource', () => {
        it('creates the policy-admin identity of the category, stamped, with the request key; other identities are stored first and stay', async () => {
          const id = h.newId();
          const decoys = [
            source({ category_id: id, source_key: 'another source' }),
            source({ category_id: h.newId(), source: 'legacy' }),
            source({
              category_id: id,
              source: 'involve',
              source_key: 'contract source',
            }),
          ];
          await h.store('sources', decoys);

          const answer = await inRun((tx) =>
            port.saveSource(text(id), 'contract source', 'new-request', tx),
          );

          expect(answer).toBeUndefined();
          const created = (await sourcesRows()).filter(
            (row) =>
              text(row.category_id) === text(id) &&
              row.source === 'policy-admin' &&
              row.source_key === 'contract source',
          );
          expect(created).toHaveLength(1);
          expect(plain(created[0])).toEqual({
            _id: text(created[0]._id),
            category_id: text(id),
            source: 'policy-admin',
            source_key: 'contract source',
            request_key: 'new-request',
            active: true,
            tombstoned: false,
            revision: 1,
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
            ...(h.supportsMongooseVersionKey === false ? {} : { __v: 0 }),
          });
          expect(await sourcesRows()).toHaveLength(4);
          for (const decoy of decoys) {
            expect(byId(await sourcesRows(), decoy._id)).toEqual(decoy);
          }
        });

        it("updates the category's own identity: the request key is replaced and it is active again, but its tombstone and revision stay", async () => {
          const id = h.newId();
          const wanted = source({
            category_id: id,
            active: false,
            tombstoned: true,
            revision: 4,
          });
          await h.store('sources', [wanted]);

          await inRun((tx) =>
            port.saveSource(text(id), 'contract source', 'new-request', tx),
          );

          const rows = await sourcesRows();
          expect(rows).toHaveLength(1);
          expect(plain(rows[0])).toEqual({
            ...plain(wanted),
            request_key: 'new-request',
            active: true,
            updatedAt: expect.any(Date),
          });
          expect(rows[0].updatedAt).not.toEqual(T0);
        });

        it('an identity of another category under the same source and key ends the run with DuplicateKeyError after one attempt, and nothing commits', async () => {
          const other = source({ category_id: h.newId() });
          await h.store('sources', [other]);
          let attempts = 0;

          const error = await settle(() =>
            inRun(async (tx) => {
              attempts += 1;
              await port.saveSource(
                text(h.newId()),
                'contract source',
                'new-request',
                tx,
              );
            }),
          );

          expect(error).toBeInstanceOf(DuplicateKeyError);
          expect(attempts).toBe(1);
          expect(await sourcesRows()).toEqual([other]);
        });

        it('a run that throws after the write stores and changes nothing', async () => {
          const id = h.newId();
          const wanted = source({ category_id: id, active: false });
          await h.store('sources', [wanted]);
          const before = await sourcesRows();

          await expect(
            inRun(async (tx) => {
              await port.saveSource(text(id), 'contract source', 'next', tx);
              await port.saveSource(
                text(h.newId()),
                'another source',
                'next',
                tx,
              );
              throw new Error('the run fails after the write');
            }),
          ).rejects.toThrow('the run fails after the write');

          expect(await sourcesRows()).toEqual(before);
        });
      });
    });

    describe('the save upload (#6462 Part 12C)', () => {
      const PLAN = { asset: ASSET, lease_expires_at: NEW_LEASE };
      const MEDIA_UPLOAD = { object_key: ASSET.object_key };
      const inRun = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
        h.transactions().run(fn);
      const planned = (fields: Row = {}): Row =>
        command({
          upload_state: 'planned',
          planned_asset: { object_key: ASSET.object_key },
          ...fields,
        });

      describe('planUpload', () => {
        const plan = () => inRun((tx) => port.planUpload(FENCE, PLAN, tx));

        it("plans the attempt's processing command that carries no media, whatever its lease: the asset as given, the upload planned, the new lease; answers it after the write; another request key stored first stays", async () => {
          const wanted = command({ lease_expires_at: LIVE });

          const answer = await expectDecoyKeyKept(plan, wanted);

          const expected = {
            ...plain(wanted),
            planned_asset: ASSET,
            upload_state: 'planned',
            lease_expires_at: NEW_LEASE,
            updatedAt: expect.any(Date),
          };
          expectExactPortRow(answer, Object.keys(expected));
          expect(answer).toEqual(expected);
          expect(
            plain((await commands()).find((row) => row.request_key === KEY)!),
          ).toEqual(expected);
        });

        it('plans a command with no lease, and one whose planned asset holds no object key (it carries no media)', async () => {
          for (const stored of [
            without(command(), 'lease_expires_at'),
            command({ planned_asset: { sha256: 'x' } }),
          ]) {
            await h.reset();
            await h.store('commands', [stored]);

            const answer = await plan();

            expect(answer?.upload_state).toBe('planned');
            expect(answer?.planned_asset).toEqual(ASSET);
          }
        });

        it('leaves a planned object key, an object key stored null, an upload state, an upload state stored null, another payload, another attempt and every other status', async () => {
          for (const stored of [
            command({ planned_asset: { object_key: 'k' } }),
            command({ planned_asset: { object_key: null } }),
            command({ upload_state: 'confirmed' }),
            ...(h.supportsExplicitNullVsAbsent === false
              ? []
              : [command({ upload_state: null })]),
            command({ payload_hash: 'c'.repeat(64) }),
            command({ attempt_token: 'another-attempt' }),
            ...OTHER_STATUSES.processing.map((status) => command({ status })),
          ]) {
            await expectNoMatch(plan, stored);
          }
        });

        it('a run that throws after the write leaves the command as it was', async () => {
          await expectRolledBack(
            (tx) => port.planUpload(FENCE, PLAN, tx),
            [command()],
          );
        });
      });

      describe('confirmUpload', () => {
        const confirm = () =>
          inRun((tx) => port.confirmUpload(FENCE, MEDIA_UPLOAD, NEW_LEASE, tx));

        it("confirms the attempt's processing command planned under exactly the upload's object key, whatever its lease, with the new lease; answers it after the write; another request key stored first stays", async () => {
          const wanted = planned({ lease_expires_at: LIVE });

          const answer = await expectDecoyKeyKept(confirm, wanted);

          const expected = {
            ...plain(wanted),
            upload_state: 'confirmed',
            lease_expires_at: NEW_LEASE,
            updatedAt: expect.any(Date),
          };
          expectExactPortRow(answer, Object.keys(expected));
          expect(answer).toEqual(expected);
          expect(
            plain((await commands()).find((row) => row.request_key === KEY)!),
          ).toEqual(expected);
        });

        it('confirms a planned command with no lease', async () => {
          await h.store('commands', [without(planned(), 'lease_expires_at')]);

          expect((await confirm())?.upload_state).toBe('confirmed');
        });

        it('leaves a confirmed upload, no upload state, another object key, no media, another payload, another attempt and every other status', async () => {
          for (const stored of [
            planned({ upload_state: 'confirmed' }),
            without(planned(), 'upload_state'),
            planned({ planned_asset: { object_key: 'another/object.png' } }),
            command(),
            planned({ payload_hash: 'c'.repeat(64) }),
            planned({ attempt_token: 'another-attempt' }),
            ...OTHER_STATUSES.processing.map((status) => planned({ status })),
          ]) {
            await expectNoMatch(confirm, stored);
          }
        });

        it('a run that throws after the write leaves the command as it was', async () => {
          await expectRolledBack(
            (tx) => port.confirmUpload(FENCE, MEDIA_UPLOAD, NEW_LEASE, tx),
            [planned()],
          );
        });
      });
    });

    describe('a broken store', () => {
      it('the capability probe answers unsupported, never throws', async () => {
        expect(await h.brokenPort().inspectTransactionCapability()).toEqual({
          supported: false,
          topology: 'unavailable',
          reason: expect.any(String),
        });
      });

      it('every other method throws the store failure, never an empty answer, false or null', async () => {
        const broken = h.brokenPort();
        const id = text(h.newId());

        await expectStoreFailure(() => broken.expiredCommands(NOW, 25));
        await expectStoreFailure(() => broken.commandByRequestKey(KEY, null));
        await expectStoreFailure(() =>
          broken.moveExpiredToCompensation(FENCE, NOW, COMPENSATION, null),
        );
        await expectStoreFailure(() =>
          broken.renewExpiredCompensation(
            FENCE,
            'held',
            NOW,
            { compensation_token: 'next', lease_expires_at: NEW_LEASE },
            null,
          ),
        );
        await expectStoreFailure(() => broken.activeCategory(id));
        await expectStoreFailure(() => broken.categoryPolicy(id));
        await expectStoreFailure(() => broken.tombstonedSource('key', null));
        await expectStoreFailure(() =>
          broken.activeSourceOfAnotherCategory('key', id, null),
        );
        await expectStoreFailure(() =>
          broken.activeCategoryNamed('name', id, null),
        );
        await expectStoreFailure(() =>
          broken.activeLegacyCategoryNames(id, null),
        );
      });

      it('in a run, each method that takes a token throws the store failure and the run ends after one attempt', async () => {
        const broken = h.brokenPort();
        const id = text(h.newId());
        const renewal = {
          compensation_token: 'next',
          lease_expires_at: NEW_LEASE,
        };
        for (const call of [
          (tx: TransactionToken) => broken.commandByRequestKey(KEY, tx),
          (tx: TransactionToken) => broken.createCommand(newCommand(), tx),
          (tx: TransactionToken) =>
            broken.failExpiredAttempt(FENCE, NOW, 'expired', tx),
          (tx: TransactionToken) =>
            broken.reclaimExpiredAttempt(FENCE, NOW, CLAIM, tx),
          (tx: TransactionToken) =>
            broken.reclaimFailedAttempt(FENCE, CLAIM, tx),
          (tx: TransactionToken) =>
            broken.beginCompensation(FENCE, COMPENSATION, tx),
          (tx: TransactionToken) =>
            broken.moveExpiredToCompensation(FENCE, NOW, COMPENSATION, tx),
          (tx: TransactionToken) =>
            broken.renewExpiredCompensation(FENCE, 'held', NOW, renewal, tx),
          (tx: TransactionToken) => broken.tombstonedSource('key', tx),
          (tx: TransactionToken) =>
            broken.activeSourceOfAnotherCategory('key', id, tx),
          (tx: TransactionToken) => broken.activeCategoryNamed('name', id, tx),
          (tx: TransactionToken) => broken.activeLegacyCategoryNames(id, tx),
          (tx: TransactionToken) => broken.ownedCommand(FENCE, null, tx),
          (tx: TransactionToken) => broken.activeCategoryInRun(id, tx),
          (tx: TransactionToken) => broken.categoryPolicyInRun(id, tx),
          (tx: TransactionToken) =>
            broken.createCategory(
              {
                category_id: id,
                name: 'n',
                name_normalized: 'n',
                icon_key: 'default',
                banner: null,
              },
              tx,
            ),
          (tx: TransactionToken) =>
            broken.editCategory(
              id,
              {
                name: 'n',
                name_normalized: 'n',
                icon_key: 'default',
                banner: null,
              },
              tx,
            ),
          (tx: TransactionToken) => broken.savePolicy(id, { $set: {} }, tx),
          (tx: TransactionToken) => broken.saveSource(id, 'k', 'r', tx),
          (tx: TransactionToken) => broken.commitCommand(FENCE, null, {}, tx),
          (tx: TransactionToken) =>
            broken.planUpload(
              FENCE,
              { asset: ASSET, lease_expires_at: NEW_LEASE },
              tx,
            ),
          (tx: TransactionToken) =>
            broken.confirmUpload(
              FENCE,
              { object_key: ASSET.object_key },
              NEW_LEASE,
              tx,
            ),
        ]) {
          let attempts = 0;
          await expectStoreFailure(() =>
            h.transactions().run(async (tx) => {
              attempts += 1;
              return call(tx);
            }),
          );
          expect(attempts).toBe(1);
        }
      });
    });
  });
}
