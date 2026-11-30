import { Types, type Schema } from 'mongoose';

import { MembershipSchema } from 'src/admin/membership/schemas/membership.schema';
import { CommerceOrderSchema } from 'src/catalog/schemas/order.schema';
import { GoGoPassEnrollmentPermitSchema } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import { GototrackActivationEventSchema } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { GototrackUserSettingsSchema } from 'src/gototrack/schemas/gototrack-user-settings.schema';
import { AffiliateMintReservationSchema } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { TermsAcceptanceSchema } from 'src/legal-documents/schemas/terms-acceptance.schema';
import { TermsDecisionSchema } from 'src/legal-documents/schemas/terms-decision.schema';
import { FavoriteOfferSchema } from 'src/offer/schemas/favorite-offer.schema';
import { MissionOrderSchema } from 'src/offer/schemas/missing-order.schema';
import { PointSchema } from 'src/point/schemas/point.schema';
import { SocialRewardSchema } from 'src/point/schemas/social-reward.schema';
import { SpendCategorySchema } from 'src/spend-data/schemas/spend-category.schema';
import { SpendTxSchema } from 'src/spend-data/schemas/spend-tx.schema';
import { SpendWalletSchema } from 'src/spend-data/schemas/spend-wallet.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { UserMyCashbackSchema } from 'src/user/schemas/user-my-cashback.schema';
import { UserSchema } from 'src/user/schemas/user.schema';
import { createFakeCollection } from 'src/user/testing/fake-gogopass-lifecycle';
import { WithdrawMethodSchema } from 'src/withdraw/schemas/withdrawMethod.schema';
import { WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoPdpaGatherAdapter } from './pdpa-gather.mongo.adapter';
import {
  describePdpaGatherMongoIdContract,
  describePdpaGatherPortContract,
  StoredId,
  type PdpaGatherSection,
} from './pdpa-gather.port.contract';

/**
 * The gather contract on an in-memory fake (#6399 Part 4). CI runs this file;
 * `pdpa-gather.port.contract.mongo.spec.ts` runs the same contract on a real
 * replica set and skips in CI. The real adapter runs over fakes of its 20
 * models. A fake does not cast: an ObjectId matches only an equal ObjectId and
 * a text only an equal text (the shared `mongoFilterMatches`, which throws on
 * an operator it does not know). It answers `find` and `findOne` with fresh
 * copies, in the order the rows were stored, and leaves out the paths the
 * model's schema hides from a default read (`select: false`), as Mongoose
 * does, read from the real schema.
 */

type Row = Record<string, unknown>;

const STORE_DOWN = new Error('database unavailable');

/** Each section's schema, in the adapter's constructor order. */
const SECTIONS: ReadonlyArray<[PdpaGatherSection, Schema]> = [
  ['members', UserSchema],
  ['myCashbacks', UserMyCashbackSchema],
  ['withdrawMethods', WithdrawMethodSchema],
  ['withdrawals', WithdrawSchema],
  ['favoriteOffers', FavoriteOfferSchema],
  ['missingOrderClaims', MissionOrderSchema],
  ['points', PointSchema],
  ['socialRewards', SocialRewardSchema],
  ['deeplinks', DeeplinkSchema],
  ['affiliateMintReservations', AffiliateMintReservationSchema],
  ['offerActivations', GototrackActivationEventSchema],
  ['gototrackSettings', GototrackUserSettingsSchema],
  ['termsAcceptances', TermsAcceptanceSchema],
  ['termsDecisions', TermsDecisionSchema],
  ['goGoPassMemberships', MembershipSchema],
  ['goGoPassEnrollmentPermits', GoGoPassEnrollmentPermitSchema],
  ['spendWallets', SpendWalletSchema],
  ['spendCategories', SpendCategorySchema],
  ['spendTransactions', SpendTxSchema],
  ['commerceOrders', CommerceOrderSchema],
];

function define(out: Row, key: string, value: unknown): void {
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * A value as the fake keeps it or hands it out: `StoredId` becomes an
 * ObjectId, a date a new date, and every key stays a key.
 */
function copyValue(value: unknown): unknown {
  if (value instanceof StoredId) return new Types.ObjectId(value.text);
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value.id);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(copyValue);
  if (value === null || typeof value !== 'object') return value;
  const out: Row = {};
  for (const [key, item] of Object.entries(value)) {
    define(out, key, copyValue(item));
  }
  return out;
}

/** The top-level paths a schema hides from a default read (`select: false`). */
function hiddenPaths(schema: Schema): string[] {
  const hidden: string[] = [];
  schema.eachPath((path, type) => {
    if (
      (type as { options?: { select?: unknown } }).options?.select === false
    ) {
      hidden.push(path);
    }
  });
  return hidden;
}

/** A promise-like that runs on `then`, `catch`, `finally` or `exec`, as a query does. */
function query(run: () => Promise<unknown>): Row {
  const q: Row = {
    exec: () => run(),
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => run().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) =>
      run().catch(onRejected),
    finally: (onFinally?: () => void) => run().finally(onFinally),
  };
  q.lean = () => q;
  return q;
}

/** One model over one list of rows: `find` and `findOne`, and nothing else. */
function fakeModel(rows: Row[], hidden: readonly string[]) {
  const read = (filter: Row, one: boolean) =>
    query(async () => {
      const found = rows
        .filter((row) => mongoFilterMatches(row, filter))
        .map((row) => {
          const copy = copyValue(row) as Row;
          for (const path of hidden) delete copy[path];
          return copy;
        });
      return one ? (found[0] ?? null) : found;
    });
  return {
    find: (filter: Row) => read(filter, false),
    findOne: (filter: Row) => read(filter, true),
  };
}

/** A model whose every read fails with `error`, as a database that is down. */
function brokenModel(error: Error) {
  const read = () => query(() => Promise.reject(error));
  return { find: read, findOne: read };
}

describe('MongoPdpaGatherAdapter on the fake store (CI)', () => {
  const fencedStores = new Map<
    PdpaGatherSection,
    ReturnType<typeof createFakeCollection>
  >([
    ['goGoPassMemberships', createFakeCollection(MembershipSchema)],
    [
      'goGoPassEnrollmentPermits',
      createFakeCollection(GoGoPassEnrollmentPermitSchema),
    ],
  ]);
  const stores = new Map<PdpaGatherSection, Row[]>(
    SECTIONS.map(([section]) => [
      section,
      fencedStores.get(section)?.rows ?? [],
    ]),
  );

  const adapterOf = (models: unknown[]) =>
    new MongoPdpaGatherAdapter(
      ...(models as unknown as ConstructorParameters<
        typeof MongoPdpaGatherAdapter
      >),
    );

  const harness = () => ({
    port: () =>
      adapterOf(
        SECTIONS.map(([section, schema]) =>
          fakeModel(stores.get(section)!, hiddenPaths(schema)),
        ),
      ),
    reset: async () => {
      for (const rows of stores.values()) rows.length = 0;
    },
    store: async (section: PdpaGatherSection, rows: readonly Row[]) => {
      const fenced = fencedStores.get(section);
      for (const row of rows) {
        const stored = copyValue(row) as Row;
        if (fenced) fenced.insert(stored);
        else stores.get(section)!.push(stored);
      }
    },
    brokenPort: () => adapterOf(SECTIONS.map(() => brokenModel(STORE_DOWN))),
    isStoreFailure: (error: unknown) => error === STORE_DOWN,
  });

  it('hides the withdrawal fields Mongoose leaves out of a default read', () => {
    expect(hiddenPaths(WithdrawSchema).sort()).toEqual([
      'return_evidence_file',
      'return_reason',
    ]);
  });

  describePdpaGatherPortContract('fake store', harness);
  describePdpaGatherMongoIdContract('fake store', harness);
});
