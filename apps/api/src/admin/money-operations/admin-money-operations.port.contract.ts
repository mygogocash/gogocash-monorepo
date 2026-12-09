import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminMoneyOperationsPort,
  MoneyOperationOutcome,
  NewMoneyOperationPreview,
  NewMoneyOperationRun,
} from './admin-money-operations.port';

/**
 * The behaviour every `AdminMoneyOperationsPort` adapter keeps (#6405 Part 3),
 * written against the port only.
 * `admin-money-operations.port.contract.fake.spec.ts` runs it in CI on the
 * MongoDB adapter over in-memory models, and
 * `admin-money-operations.port.contract.mongo.spec.ts` on a real replica set.
 *
 * Seeds and stored rows carry ids as 24 hex digits (`id`/`_id`). Stored rows
 * leave out the schema's `createdAt`, `updatedAt` and `__v`: Mongoose writes
 * them, not the adapter. A row the port inserts is compared on the fields the
 * call gave, since the store also keeps the schema's defaults.
 */
export type SeedRow = { id: string } & Record<string, unknown>;
export type StoredRow = { _id: string } & Record<string, unknown>;

/**
 * One index, store-neutral: its keys in order, whether it is unique, the
 * rows it covers (`onlyWhere`, every row when absent) and how long a row
 * lives past the date in its key (`forgetAfterSeconds`).
 */
export type IndexShape = {
  keys: Record<string, 1 | -1>;
  unique: boolean;
  onlyWhere?: Record<string, unknown>;
  forgetAfterSeconds?: number;
};

export type AdminMoneyOperationsContractHarness = {
  port(): AdminMoneyOperationsPort;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): AdminMoneyOperationsPort;
  /** Empties both collections; their indexes stay built. */
  reset(): Promise<void>;
  seedRuns(rows: readonly SeedRow[]): Promise<void>;
  seedPreviews(rows: readonly SeedRow[]): Promise<void>;
  /** Every run as stored, in `_id` order. */
  storedRuns(): Promise<StoredRow[]>;
  /** Every preview as stored, in `_id` order. */
  storedPreviews(): Promise<StoredRow[]>;
  /** Drops every index but the id's from both collections. */
  dropIndexes(): Promise<void>;
  /** Each collection's indexes but the id's, in any order. */
  indexes(): Promise<{ runs: IndexShape[]; previews: IndexShape[] }>;
  isStoreDuplicate(error: unknown): boolean;
};

/** `n` as a 24-hex-digit id. */
export const idOf = (n: number): string => n.toString(16).padStart(24, '0');

const MINUTE = 60_000;
const T0 = new Date('2026-11-20T03:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);

function pick(
  row: object | null | undefined,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (row && Object.prototype.hasOwnProperty.call(row, key)) {
      out[key] = (row as Record<string, unknown>)[key];
    }
  }
  return out;
}

const byKeys = (a: IndexShape, b: IndexShape) =>
  JSON.stringify(a.keys).localeCompare(JSON.stringify(b.keys));

/** A run as the service starts it. */
function newRun(
  key: string,
  lock: string,
  overrides: Partial<NewMoneyOperationRun> = {},
): NewMoneyOperationRun {
  return {
    idempotency_key: key,
    operation: 'held_conversion.release',
    lock_key: lock,
    actor_id: 'admin-1',
    actor_label: 'Admin One',
    reason: 'Checked the partner report.',
    params_key: `{"target":"${lock}"}`,
    preview_token: `preview-${key}`,
    started_at: at(0),
    ...overrides,
  };
}

/** A stored run, `status` and every field set. */
function storedRun(
  n: number,
  key: string,
  lock: string,
  status: string,
  extra: Record<string, unknown> = {},
): SeedRow {
  return {
    id: idOf(n),
    ...newRun(key, lock),
    status,
    ...extra,
  };
}

function newPreview(
  token: string,
  overrides: Partial<NewMoneyOperationPreview> = {},
): NewMoneyOperationPreview {
  return {
    token,
    kind: 'held_conversion',
    actor_id: 'admin-1',
    params_key: '{"conversion_id":"7"}',
    state_hash: 'hash-1',
    summary: { rows: 1, payout: '12.50' },
    expires_at: at(15),
    ...overrides,
  };
}

const RUN_FIELDS = [
  'idempotency_key',
  'operation',
  'lock_key',
  'status',
  'actor_id',
  'actor_label',
  'reason',
  'params_key',
  'preview_token',
  'started_at',
] as const;

const PREVIEW_FIELDS = [
  'token',
  'kind',
  'actor_id',
  'params_key',
  'state_hash',
  'summary',
  'expires_at',
] as const;

/** The indexes the run journal and the previews hold. */
const RUN_INDEXES: IndexShape[] = [
  { keys: { idempotency_key: 1 }, unique: true },
  { keys: { lock_key: 1 }, unique: true, onlyWhere: { status: 'running' } },
  { keys: { operation: 1, started_at: -1 }, unique: false },
];
const PREVIEW_INDEXES: IndexShape[] = [
  { keys: { token: 1 }, unique: true },
  { keys: { expires_at: 1 }, unique: false, forgetAfterSeconds: 0 },
];

/** The answer, or the rejection, of one call. */
async function settle(
  call: Promise<unknown>,
): Promise<{ ok: boolean; error?: unknown }> {
  return call.then(
    () => ({ ok: true }),
    (error: unknown) => ({ ok: false, error }),
  );
}

export function describeAdminMoneyOperationsPortContract(
  name: string,
  makeHarness: () => AdminMoneyOperationsContractHarness,
): void {
  describe(`AdminMoneyOperationsPort contract (${name})`, () => {
    let harness: AdminMoneyOperationsContractHarness;
    let port: AdminMoneyOperationsPort;

    beforeEach(async () => {
      harness = makeHarness();
      await harness.reset();
      port = harness.port();
    });

    describe('ensureIndexes', () => {
      it('builds the run and preview fences', async () => {
        await harness.dropIndexes();
        await port.ensureIndexes();
        const { runs, previews } = await harness.indexes();
        expect([...runs].sort(byKeys)).toEqual([...RUN_INDEXES].sort(byKeys));
        expect([...previews].sort(byKeys)).toEqual(
          [...PREVIEW_INDEXES].sort(byKeys),
        );
      });

      it('can run again once they are built', async () => {
        await port.ensureIndexes();
        await expect(port.ensureIndexes()).resolves.toBeUndefined();
      });

      it('rejects when the store fails', async () => {
        await expect(harness.brokenPort().ensureIndexes()).rejects.toThrow();
      });
    });

    describe('insertPreview and findPreview', () => {
      it('stores the preview it is given and reads it back as a plain row', async () => {
        await expect(
          port.insertPreview(newPreview('tok-1')),
        ).resolves.toBeUndefined();
        const stored = await harness.storedPreviews();
        expect(stored).toHaveLength(1);
        expect(pick(stored[0], PREVIEW_FIELDS)).toEqual(newPreview('tok-1'));

        const found = await port.findPreview('tok-1');
        expectPlainRow(found);
        expect(pick(found, PREVIEW_FIELDS)).toEqual(newPreview('tok-1'));
        expect(found?.expires_at).toBeInstanceOf(Date);
      });

      it('refuses a token already stored, and keeps the first preview', async () => {
        await port.insertPreview(newPreview('tok-1'));
        const refused = await settle(
          port.insertPreview(newPreview('tok-1', { state_hash: 'hash-2' })),
        );
        expect(refused.ok).toBe(false);
        expect(harness.isStoreDuplicate(refused.error)).toBe(true);
        const stored = await harness.storedPreviews();
        expect(stored.map((row) => row.state_hash)).toEqual(['hash-1']);
      });

      it('refuses a kind outside the preview kinds, and stores nothing', async () => {
        const refused = await settle(
          port.insertPreview(
            newPreview('tok-1', { kind: 'not.a.kind' as never }),
          ),
        );
        expect(refused.ok).toBe(false);
        expect(harness.isStoreDuplicate(refused.error)).toBe(false);
        expect(await harness.storedPreviews()).toEqual([]);
      });

      it('refuses a preview without its expiry, and stores nothing', async () => {
        const refused = await settle(
          port.insertPreview(
            newPreview('tok-1', { expires_at: undefined as never }),
          ),
        );
        expect(refused.ok).toBe(false);
        expect(await harness.storedPreviews()).toEqual([]);
      });

      it('answers null for a token it does not hold', async () => {
        await harness.seedPreviews([{ id: idOf(1), ...newPreview('tok-1') }]);
        await expect(port.findPreview('tok-2')).resolves.toBeNull();
      });

      it('answers a preview whose expiry has passed, as stored', async () => {
        const expired = newPreview('tok-old', {
          expires_at: new Date(Date.now() - 1_000),
        });
        await harness.seedPreviews([{ id: idOf(1), ...expired }]);
        const found = await port.findPreview('tok-old');
        expect(pick(found, PREVIEW_FIELDS)).toEqual(expired);
      });

      it('rejects on a failing store instead of answering', async () => {
        const broken = harness.brokenPort();
        await expect(
          broken.insertPreview(newPreview('tok-1')),
        ).rejects.toThrow();
        await expect(broken.findPreview('tok-1')).rejects.toThrow();
      });
    });

    describe('startRun', () => {
      it('stores a running run with the fields it is given', async () => {
        await expect(port.startRun(newRun('k1', 'held:7'))).resolves.toBe(
          'started',
        );
        const stored = await harness.storedRuns();
        expect(stored).toHaveLength(1);
        expect(pick(stored[0], RUN_FIELDS)).toEqual({
          ...newRun('k1', 'held:7'),
          status: 'running',
        });
      });

      it('answers duplicate for a request id already used, and stores nothing', async () => {
        await harness.seedRuns([storedRun(1, 'k1', 'held:7', 'completed')]);
        await expect(port.startRun(newRun('k1', 'held:8'))).resolves.toBe(
          'duplicate',
        );
        const stored = await harness.storedRuns();
        expect(
          stored.map((row) => [row.idempotency_key, row.lock_key]),
        ).toEqual([['k1', 'held:7']]);
      });

      it('answers duplicate while another run holds the lock, and stores nothing', async () => {
        await harness.seedRuns([storedRun(1, 'k1', 'held:7', 'running')]);
        await expect(port.startRun(newRun('k2', 'held:7'))).resolves.toBe(
          'duplicate',
        );
        expect(
          (await harness.storedRuns()).map((row) => row.idempotency_key),
        ).toEqual(['k1']);
      });

      it('takes a lock whose earlier runs all ended', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'completed'),
          storedRun(2, 'k2', 'held:7', 'refused'),
          storedRun(3, 'k3', 'held:7', 'failed'),
          storedRun(4, 'k4', 'held:7', 'abandoned'),
        ]);
        await expect(port.startRun(newRun('k5', 'held:7'))).resolves.toBe(
          'started',
        );
        const running = (await harness.storedRuns()).filter(
          (row) => row.status === 'running',
        );
        expect(running.map((row) => row.idempotency_key)).toEqual(['k5']);
      });

      it('lets one of two runs started at once on one lock in, and answers duplicate to the other', async () => {
        for (let round = 0; round < 5; round += 1) {
          await harness.reset();
          const answers = await Promise.all([
            port.startRun(newRun(`a${round}`, 'involve:2026-11')),
            port.startRun(newRun(`b${round}`, 'involve:2026-11')),
          ]);
          expect([...answers].sort()).toEqual(['duplicate', 'started']);
          const stored = await harness.storedRuns();
          expect(stored).toHaveLength(1);
          expect(stored[0].idempotency_key).toBe(
            answers[0] === 'started' ? `a${round}` : `b${round}`,
          );
        }
      });

      it('lets one of two starts of one request id in, and answers duplicate to the other', async () => {
        for (let round = 0; round < 5; round += 1) {
          await harness.reset();
          const answers = await Promise.all([
            port.startRun(newRun(`k${round}`, 'held:1')),
            port.startRun(newRun(`k${round}`, 'held:2')),
          ]);
          expect([...answers].sort()).toEqual(['duplicate', 'started']);
          expect(await harness.storedRuns()).toHaveLength(1);
        }
      });

      it('refuses an operation outside the kinds with an error, not duplicate, and stores nothing', async () => {
        const refused = await settle(
          port.startRun(newRun('k1', 'held:7', { operation: 'x' as never })),
        );
        expect(refused.ok).toBe(false);
        expect(harness.isStoreDuplicate(refused.error)).toBe(false);
        expect(await harness.storedRuns()).toEqual([]);
      });

      it('rejects on a failing store instead of answering duplicate', async () => {
        await expect(
          harness.brokenPort().startRun(newRun('k1', 'held:7')),
        ).rejects.toThrow();
      });
    });

    describe('findRun and findRunningRun', () => {
      it('findRun answers the run with every stored field, as a plain row', async () => {
        const run = storedRun(1, 'k1', 'held:7', 'abandoned', {
          result: { released: 1 },
          before: { status: 'quarantined' },
          after: { status: 'pending' },
          progress: [{ conversion_id: '1', outcome: 'same' }],
          error: 'lock expired',
          late_outcome: { status: 'completed', result: { released: 1 } },
          finished_at: at(5),
        });
        await harness.seedRuns([
          run,
          storedRun(2, 'k2', 'held:8', 'completed'),
        ]);
        const found = await port.findRun('k1');
        expectPlainRow(found);
        const { id, ...fields } = run;
        expect(pick(found, Object.keys(fields))).toEqual(fields);
        expect(String((found as { _id: unknown })._id)).toBe(id);
      });

      it('findRun answers null for a request id it does not hold', async () => {
        await harness.seedRuns([storedRun(1, 'k1', 'held:7', 'running')]);
        await expect(port.findRun('k2')).resolves.toBeNull();
      });

      it('findRunningRun answers the running holder, not an earlier run that ended on the same lock', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'completed'),
          storedRun(2, 'k2', 'held:8', 'running'),
          storedRun(3, 'k3', 'held:7', 'running'),
        ]);
        const holder = await port.findRunningRun('held:7');
        expectPlainRow(holder);
        expect(holder?.idempotency_key).toBe('k3');
      });

      it('findRunningRun answers null when no run on the lock is running', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'abandoned'),
          storedRun(2, 'k2', 'held:8', 'running'),
        ]);
        await expect(port.findRunningRun('held:7')).resolves.toBeNull();
      });

      it('both reject on a failing store instead of answering null', async () => {
        const broken = harness.brokenPort();
        await expect(broken.findRun('k1')).rejects.toThrow();
        await expect(broken.findRunningRun('held:7')).rejects.toThrow();
      });
    });

    describe('pushRunProgress', () => {
      it('appends entries to its own run in order, and changes nothing else', async () => {
        // The target is the second stored run, so a write that loses its
        // request-id filter lands on the first run and is seen.
        await harness.seedRuns([
          storedRun(1, 'k1', 'involve-ids:1', 'running', {
            progress: [{ conversion_id: '9' }],
          }),
          storedRun(2, 'k2', 'involve-ids:2', 'running'),
        ]);
        await port.pushRunProgress('k2', { conversion_id: '1', after: 'a' });
        await port.pushRunProgress('k2', { conversion_id: '2', after: 'b' });
        const [first, second] = await harness.storedRuns();
        expect(second.progress).toEqual([
          { conversion_id: '1', after: 'a' },
          { conversion_id: '2', after: 'b' },
        ]);
        expect(second.status).toBe('running');
        expect(first.progress).toEqual([{ conversion_id: '9' }]);
      });

      it('writes nothing for a request id it does not hold', async () => {
        await port.pushRunProgress('missing', { conversion_id: '1' });
        expect(await harness.storedRuns()).toEqual([]);
      });

      it('rejects on a failing store', async () => {
        await expect(
          harness.brokenPort().pushRunProgress('k1', { conversion_id: '1' }),
        ).rejects.toThrow();
      });
    });

    describe('finishRun', () => {
      const outcome: MoneyOperationOutcome = {
        status: 'completed',
        result: { released: 1 },
        before: { status: 'quarantined' },
        after: { status: 'pending' },
        finished_at: at(3),
      };

      it('sets the outcome on a running run and answers finished', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'running'),
          storedRun(2, 'k2', 'held:8', 'running'),
        ]);
        await expect(port.finishRun('k1', outcome)).resolves.toBe('finished');
        const [first, second] = await harness.storedRuns();
        expect(pick(first, Object.keys(outcome))).toEqual(outcome);
        expect(second.status).toBe('running');
        expect(second).not.toHaveProperty('result');
      });

      it('leaves a run that is not running as it is, and answers not_running', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'abandoned', {
            error: 'lock expired',
            finished_at: at(2),
          }),
          storedRun(2, 'k2', 'held:8', 'completed', { result: { kept: 1 } }),
        ]);
        const before = await harness.storedRuns();
        await expect(port.finishRun('k1', outcome)).resolves.toBe(
          'not_running',
        );
        await expect(port.finishRun('k2', outcome)).resolves.toBe(
          'not_running',
        );
        expect(await harness.storedRuns()).toEqual(before);
      });

      it('answers not_running for a request id it does not hold, and stores nothing', async () => {
        await expect(port.finishRun('missing', outcome)).resolves.toBe(
          'not_running',
        );
        expect(await harness.storedRuns()).toEqual([]);
      });

      it('rejects on a failing store instead of answering not_running', async () => {
        await expect(
          harness.brokenPort().finishRun('k1', outcome),
        ).rejects.toThrow();
      });
    });

    describe('recordLateOutcome', () => {
      const late: MoneyOperationOutcome = {
        status: 'failed',
        error: 'partner timed out',
        finished_at: at(95),
      };

      it('keeps the late outcome beside an abandoned run, which stays abandoned', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'involve:2026-11', 'abandoned', {
            error: 'lock expired',
          }),
        ]);
        await port.recordLateOutcome('k1', late);
        const [run] = await harness.storedRuns();
        expect(run.late_outcome).toEqual(late);
        expect(run.status).toBe('abandoned');
        expect(run.error).toBe('lock expired');
      });

      it('leaves running and finished runs as they are', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'running'),
          storedRun(2, 'k2', 'held:8', 'completed'),
        ]);
        const before = await harness.storedRuns();
        await port.recordLateOutcome('k1', late);
        await port.recordLateOutcome('k2', late);
        await port.recordLateOutcome('missing', late);
        expect(await harness.storedRuns()).toEqual(before);
      });

      it('rejects on a failing store', async () => {
        await expect(
          harness.brokenPort().recordLateOutcome('k1', late),
        ).rejects.toThrow();
      });
    });

    describe('abandonStaleRun', () => {
      it('ends a running run that started before the bound, which frees its lock', async () => {
        await harness.seedRuns([storedRun(1, 'k1', 'held:7', 'running')]);
        await port.abandonStaleRun('k1', at(1), at(30));
        const [run] = await harness.storedRuns();
        expect(pick(run, ['status', 'finished_at', 'error'])).toEqual({
          status: 'abandoned',
          finished_at: at(30),
          error: 'lock expired',
        });
        await expect(port.startRun(newRun('k2', 'held:7'))).resolves.toBe(
          'started',
        );
      });

      it('leaves a run that started at or after the bound as it is', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'running'),
          storedRun(2, 'k2', 'held:8', 'running', { started_at: at(5) }),
        ]);
        const before = await harness.storedRuns();
        await port.abandonStaleRun('k1', at(0), at(30));
        await port.abandonStaleRun('k2', at(1), at(30));
        expect(await harness.storedRuns()).toEqual(before);
      });

      it('leaves a run that already ended as it is', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'completed', {
            result: { kept: 1 },
            finished_at: at(2),
          }),
          storedRun(2, 'k2', 'held:8', 'failed', { error: 'refused' }),
        ]);
        const before = await harness.storedRuns();
        await port.abandonStaleRun('k1', at(60), at(90));
        await port.abandonStaleRun('k2', at(60), at(90));
        expect(await harness.storedRuns()).toEqual(before);
      });

      it('touches only the run with its own request id', async () => {
        await harness.seedRuns([
          storedRun(1, 'k1', 'held:7', 'running'),
          storedRun(2, 'k2', 'held:8', 'running'),
        ]);
        await port.abandonStaleRun('k1', at(1), at(30));
        const [first, second] = await harness.storedRuns();
        expect(first.status).toBe('abandoned');
        expect(second.status).toBe('running');
        expect(second).not.toHaveProperty('error');
      });

      it('rejects on a failing store', async () => {
        await expect(
          harness.brokenPort().abandonStaleRun('k1', at(1), at(30)),
        ).rejects.toThrow();
      });
    });
  });
}
