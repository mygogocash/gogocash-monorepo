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
  withoutCollection(
    method: ErasureMethod,
    run: (port: UserErasurePort) => Promise<void>,
  ): Promise<void>;
  reset(method: ErasureMethod): Promise<void>;
  seed(method: ErasureMethod, rows: Row[]): Promise<void>;
  stored(method: ErasureMethod): Promise<Row[]>;
};

function fixture(method: ErasureMethod) {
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
  return {
    targets,
    decoys: [
      { _id: lower, [key]: quest ? 'other-actor-lower' : lower },
      { _id: higher, [key]: quest ? 'other-actor-higher' : higher },
      { _id: new Types.ObjectId(), [key]: String(member) },
    ],
  };
}

export function describeUserErasurePortContract(
  name: string,
  harness: UserErasureContractHarness,
): void {
  describe(`UserErasurePort (${name})`, () => {
    describe.each(ERASURE_METHODS)('%s', (method) => {
      const { targets, decoys } = fixture(method);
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
        await expect(remove(harness.brokenPort())).rejects.toMatchObject({
          name: 'MongoServerError',
          code: 166,
        });
        expect(await harness.stored(method)).toStrictEqual([
          decoys[0],
          ...targets,
          ...decoys.slice(1),
        ]);
      });

      if (
        method !== 'deleteQuestActivity' &&
        method !== 'deleteWithdrawMethods'
      ) {
        it('reports zero without its optional collection', async () => {
          await harness.withoutCollection(method, async (port) => {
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
          await harness.withoutCollection(method, async (port) => {
            await expect(remove(port)).rejects.toBeInstanceOf(TypeError);
          });
          expect(await harness.stored(method)).toStrictEqual([
            decoys[0],
            ...targets,
            ...decoys.slice(1),
          ]);
        });
      }
    });
  });
}
