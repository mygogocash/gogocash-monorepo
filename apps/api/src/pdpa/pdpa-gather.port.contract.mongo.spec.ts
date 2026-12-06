import mongoose, { Types, type Connection, type Model } from 'mongoose';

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
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { UserMyCashbackSchema } from 'src/user/schemas/user-my-cashback.schema';
import { UserSchema } from 'src/user/schemas/user.schema';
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
 * The gather contract on a real replica set (#6399 Part 4). It skips without
 * one, as in CI; `pdpa-gather.port.contract.fake.spec.ts` runs the same
 * contract there. The connection has `autoIndex` and `autoCreate` off. The
 * port only reads, so no index is built: an index never changes which rows a
 * read returns, and the contract stores rows (two members with one email, say)
 * that another module's unique index would refuse. The broken port reads
 * views that fail on every row, so each failure test stores a row first.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Each section's model, in the adapter's constructor order. */
const SECTIONS: ReadonlyArray<
  [PdpaGatherSection, string, mongoose.Schema, string]
> = [
  ['members', 'User', UserSchema, 'users'],
  ['myCashbacks', 'UserMyCashback', UserMyCashbackSchema, 'usermycashbacks'],
  [
    'withdrawMethods',
    'WithdrawMethod',
    WithdrawMethodSchema,
    'withdrawmethods',
  ],
  ['withdrawals', 'Withdraw', WithdrawSchema, 'withdraws'],
  ['favoriteOffers', 'FavoriteOffer', FavoriteOfferSchema, 'favoriteoffers'],
  ['missingOrderClaims', 'MissionOrder', MissionOrderSchema, 'missionorders'],
  ['points', 'Point', PointSchema, 'points'],
  ['socialRewards', 'SocialReward', SocialRewardSchema, 'socialrewards'],
  ['deeplinks', 'Deeplink', DeeplinkSchema, 'deeplinks'],
  [
    'affiliateMintReservations',
    'AffiliateMintReservation',
    AffiliateMintReservationSchema,
    'affiliate_mint_reservations',
  ],
  [
    'offerActivations',
    'GototrackActivationEvent',
    GototrackActivationEventSchema,
    'gogosense_activation_events',
  ],
  [
    'gototrackSettings',
    'GototrackUserSettings',
    GototrackUserSettingsSchema,
    'gogosense_user_settings',
  ],
  [
    'termsAcceptances',
    'TermsAcceptance',
    TermsAcceptanceSchema,
    'terms_acceptances',
  ],
  ['termsDecisions', 'TermsDecision', TermsDecisionSchema, 'terms_decisions'],
  ['goGoPassMemberships', 'Membership', MembershipSchema, 'memberships'],
  [
    'goGoPassEnrollmentPermits',
    'GoGoPassEnrollmentPermit',
    GoGoPassEnrollmentPermitSchema,
    'gogopass_enrollment_permits',
  ],
  ['spendWallets', 'SpendWallet', SpendWalletSchema, 'spend_wallets'],
  ['spendCategories', 'SpendCategory', SpendCategorySchema, 'spend_categories'],
  ['spendTransactions', 'SpendTx', SpendTxSchema, 'spend_txs'],
  ['commerceOrders', 'CommerceOrder', CommerceOrderSchema, 'commerce_orders'],
];

/** A seed value as MongoDB stores it: each `StoredId` an ObjectId, every key kept. */
function storedValue(value: unknown): unknown {
  if (value instanceof StoredId) return new Types.ObjectId(value.text);
  if (Array.isArray(value)) return value.map(storedValue);
  if (value === null || typeof value !== 'object' || value instanceof Date) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(out, key, {
      value: storedValue(item),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

describeLocalMongo('MongoPdpaGatherAdapter on a real replica set', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  const models = new Map<PdpaGatherSection, Model<unknown>>();
  const down = new Map<PdpaGatherSection, Model<unknown>>();

  const adapterOver = (pick: Map<PdpaGatherSection, Model<unknown>>) =>
    new MongoPdpaGatherAdapter(
      ...(SECTIONS.map(([section]) =>
        pick.get(section),
      ) as unknown as ConstructorParameters<typeof MongoPdpaGatherAdapter>),
    );

  beforeAll(async () => {
    const database = `pdpa_gather_contract_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    for (const [section, name, schema] of SECTIONS) {
      const model = connection.model(name, schema) as unknown as Model<unknown>;
      await model.createCollection();
      if (
        section === 'goGoPassMemberships' ||
        section === 'goGoPassEnrollmentPermits'
      ) {
        await model.createIndexes();
      }
      models.set(section, model);
      const failing = `${model.collection.name}_failing`;
      await createFailingView(connection, model.collection.name, failing);
      down.set(
        section,
        connection.model(
          `${name}Down`,
          schema,
          failing,
        ) as unknown as Model<unknown>,
      );
    }
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  it('reads the collections the export has always read', () => {
    expect(
      SECTIONS.map(([section]) => models.get(section)!.collection.name),
    ).toEqual(SECTIONS.map(([, , , collection]) => collection));
  });

  const harness = () => ({
    port: () => adapterOver(models),
    reset: async () => {
      for (const model of models.values()) {
        await model.collection.deleteMany({});
      }
    },
    store: async (
      section: PdpaGatherSection,
      rows: readonly Record<string, unknown>[],
    ) => {
      if (rows.length === 0) return;
      await models
        .get(section)!
        .collection.insertMany(rows.map((row) => storedValue(row)) as never);
    },
    brokenPort: () => adapterOver(down),
    isStoreFailure: (error: unknown) =>
      (error as { name?: unknown })?.name === 'MongoServerError' &&
      (error as { code?: unknown }).code === 2,
  });

  describePdpaGatherPortContract('MongoDB', harness);
  describePdpaGatherMongoIdContract('MongoDB', harness);
});
