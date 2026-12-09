import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { UserErasurePort } from './user-erasure.port';

const lower = new Types.ObjectId('639908a00000000000000010');
const member = new Types.ObjectId('639908a00000000000000020');
const second = new Types.ObjectId('639908a00000000000000025');
const higher = new Types.ObjectId('639908a00000000000000030');
const actor = 'fixture-actor-key';

type Row = Record<string, unknown> & { _id: Types.ObjectId };
export type ErasureMethod = keyof UserErasurePort;

export const ERASURE_METHODS = [
  'deleteQuestActivity',
  'deleteWithdrawMethods',
  'deleteDataExportClaim',
  'deleteNotificationLedger',
  'deletePushDevices',
  'deleteNotificationPreferences',
  'deletePushRetries',
] as const satisfies readonly ErasureMethod[];

export type UserErasureContractHarness = {
  port(): UserErasurePort;
  brokenPort(): UserErasurePort;
  /** Runs one method on a port missing that method's collection. */
  withoutCollection?: (
    method: ErasureMethod,
    run: (port: UserErasurePort) => Promise<void>,
  ) => Promise<void>;
  reset(method: ErasureMethod): Promise<void>;
  seed(method: ErasureMethod, rows: Row[]): Promise<void>;
  stored(method: ErasureMethod): Promise<Row[]>;
  /**
   * Optional Postgres capability flags when the SQL schema normalizes
   * `user_id` to lowercase 24-hex text `NOT NULL` without `user_id_kind`.
   */
  supportsStringOwnerDecoy?: boolean;
  supportsNullOrMissingOwner?: boolean;
  brokenPortErrorMatch?: Record<string, unknown>;
};

function fixture(method: ErasureMethod, supportsStringOwnerDecoy: boolean) {
  if (method === 'deleteDataExportClaim') {
    return {
      targets: [{ _id: member, user_id: lower }],
      decoys: [{ _id: lower, user_id: member }, { _id: higher }],
    };
  }

  const quest = method === 'deleteQuestActivity';
  const key = quest ? 'actor_key' : 'user_id';
  const target = quest ? actor : member;
  const targets = [{ _id: member, [key]: target, account_no: 'fixture-a' }];
  if (method !== 'deleteNotificationPreferences') {
    targets.push({ _id: second, [key]: target, account_no: 'fixture-b' });
  }
  const decoys: Array<Record<string, unknown> & { _id: Types.ObjectId }> = [
    { _id: lower, [key]: quest ? 'other-actor-lower' : lower },
    { _id: higher, [key]: quest ? 'other-actor-higher' : higher },
  ];
  if (quest || supportsStringOwnerDecoy) {
    decoys.push({ _id: new Types.ObjectId(), [key]: String(member) });
  }
  return {
    targets,
    decoys,
  };
}

/*
 * Fix round 2 (M4): rows whose owner field is missing or null. A delete
 * widened to also match a null owner (on MongoDB `null` also matches a
 * missing field) takes them with the member's rows. The production
 * preference index (unique `user_id`) treats null and missing as one key, so
 * preferences store each row in its own seed. The claim's key is its `_id`.
 */
function ownerlessSeeds(method: ErasureMethod): Array<[string, Row[]]> {
  if (method === 'deleteDataExportClaim') return [];
  const key = method === 'deleteQuestActivity' ? 'actor_key' : 'user_id';
  const missing = { _id: new Types.ObjectId('639908a00000000000000022') };
  const nulled = {
    _id: new Types.ObjectId('639908a00000000000000027'),
    [key]: null,
  };
  return method === 'deleteNotificationPreferences'
    ? [
        ['a row without an owner', [missing]],
        ['a row with a null owner', [nulled]],
      ]
    : [
        [
          'a row without an owner and a row with a null owner',
          [missing, nulled],
        ],
      ];
}

export function describeUserErasurePortContract(
  name: string,
  harness: UserErasureContractHarness,
): void {
  const supportsStringOwnerDecoy = harness.supportsStringOwnerDecoy ?? true;
  const supportsNullOrMissingOwner = harness.supportsNullOrMissingOwner ?? true;
  const brokenPortErrorMatch = harness.brokenPortErrorMatch ?? {
    name: 'MongoServerError',
    code: 166,
  };

  describe(`UserErasurePort (${name})`, () => {
    describe.each(ERASURE_METHODS)('%s', (method) => {
      const { targets, decoys } = fixture(method, supportsStringOwnerDecoy);
      const remove = (port: UserErasurePort) =>
        method === 'deleteQuestActivity'
          ? port[method](actor)
          : port[method](member);

      beforeEach(async () => {
        await harness.reset(method);
        await harness.seed(method, [decoys[0], ...targets, ...decoys.slice(1)]);
      });

      it('deletes exactly the matched rows and reports the count', async () => {
        const result = await remove(harness.port());
        expectPlainRow(result);
        expect(result).toStrictEqual({ deletedCount: targets.length });
        expect(await harness.stored(method)).toStrictEqual(decoys);
      });

      const ownerless = supportsNullOrMissingOwner
        ? ownerlessSeeds(method)
        : [];
      if (ownerless.length > 0) {
        it.each(ownerless)(
          'keeps %s beside the deleted rows',
          async (_, rows) => {
            await harness.reset(method);
            await harness.seed(method, [
              decoys[0],
              ...rows,
              ...targets,
              ...decoys.slice(1),
            ]);
            expect(await remove(harness.port())).toStrictEqual({
              deletedCount: targets.length,
            });
            expect(await harness.stored(method)).toStrictEqual([
              decoys[0],
              ...rows,
              ...decoys.slice(1),
            ]);
          },
        );
      }

      it('is a no-op for an absent member and when a successful purge is replayed', async () => {
        const port = harness.port();
        const miss =
          method === 'deleteQuestActivity'
            ? await port[method]('absent-actor')
            : await port[method](
                new Types.ObjectId('639908a00000000000000028'),
              );
        expect(miss).toStrictEqual({ deletedCount: 0 });
        await remove(port);
        expect(await remove(port)).toStrictEqual({ deletedCount: 0 });
        expect(await harness.stored(method)).toStrictEqual(decoys);
      });

      it('propagates a server refusal without deleting a row', async () => {
        await expect(remove(harness.brokenPort())).rejects.toMatchObject(
          brokenPortErrorMatch,
        );
        expect(await harness.stored(method)).toStrictEqual([
          decoys[0],
          ...targets,
          ...decoys.slice(1),
        ]);
      });

      if (harness.withoutCollection) {
        const runWithoutCollection = harness.withoutCollection;
        if (
          method !== 'deleteQuestActivity' &&
          method !== 'deleteWithdrawMethods'
        ) {
          it('reports zero without its optional collection', async () => {
            await runWithoutCollection(method, async (port) => {
              expect(await remove(port)).toStrictEqual({ deletedCount: 0 });
            });
            expect(await harness.stored(method)).toStrictEqual([
              decoys[0],
              ...targets,
              ...decoys.slice(1),
            ]);
          });
        } else {
          it('rejects when the required collection was not provided', async () => {
            await runWithoutCollection(method, async (port) => {
              await expect(remove(port)).rejects.toBeInstanceOf(TypeError);
            });
            expect(await harness.stored(method)).toStrictEqual([
              decoys[0],
              ...targets,
              ...decoys.slice(1),
            ]);
          });
        }
      }
    });
  });
}
