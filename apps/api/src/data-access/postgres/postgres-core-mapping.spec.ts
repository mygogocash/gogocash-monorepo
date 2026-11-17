import type { Schema } from 'mongoose';

import { WalletAdjustmentSchema } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  RewardKeyRefusalSchema,
  RewardKeyReleaseSchema,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { ScheduledRewardSchema } from 'src/admin/rewards/schemas/scheduled-reward.schema';
import { UserSchema } from 'src/user/schemas/user.schema';
import { ConversionSchema } from 'src/withdraw/schemas/conversion.schema';
import { GoGoPassBenefitRedemptionSchema } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { PayoutRecordSchema } from 'src/withdraw/schemas/payout-record.schema';
import { WithdrawFeeCouponRedemptionSchema } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawFeeCouponSchema } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethodSchema } from 'src/withdraw/schemas/withdrawMethod.schema';

import { MONEY_CORE_TABLES, readCoreMapping } from './money-core.testing';

/**
 * #6409 (Neon S2.2): docs/migration/postgres-core-mapping.md covers every
 * field of the money collections, checked against the Mongoose schemas
 * themselves, so a field added to a schema without a row fails here. (The
 * Postgres side of the same rows is checked in schema-drift.postgres.spec.ts.)
 */
const SCHEMAS: Record<string, Schema> = {
  users: UserSchema,
  conversions: ConversionSchema,
  withdraws: WithdrawSchema,
  walletadjustments: WalletAdjustmentSchema,
  payout_records: PayoutRecordSchema,
  withdrawmethods: WithdrawMethodSchema,
  scheduled_rewards: ScheduledRewardSchema,
  reward_key_refusals: RewardKeyRefusalSchema,
  reward_key_releases: RewardKeyReleaseSchema,
  withdraw_fee_coupons: WithdrawFeeCouponSchema,
  withdraw_fee_coupon_redemptions: WithdrawFeeCouponRedemptionSchema,
  gogopass_benefit_redemptions: GoGoPassBenefitRedemptionSchema,
};

/**
 * Fields the document maps that no schema path declares: `phone` and
 * `wallet_address` carry unique indexes on production users (#6348) with no
 * prop in the schema.
 */
const PRODUCTION_ONLY: Record<string, readonly string[]> = {
  users: ['phone', 'wallet_address'],
};

/** Every stored path of a schema: the fields of an embedded sub-document, not the sub-document itself. */
function storedPaths(schema: Schema, prefix = ''): string[] {
  const paths: string[] = [];
  schema.eachPath((name, type) => {
    const nested = (type as { schema?: Schema }).schema;
    if (type.instance === 'Embedded' && nested) {
      paths.push(...storedPaths(nested, `${prefix}${name}.`));
      return;
    }
    paths.push(`${prefix}${name}`);
  });
  return paths;
}

const mapping = readCoreMapping();

describe('docs/migration/postgres-core-mapping.md (#6409)', () => {
  it('has a section for exactly the money collections', () => {
    const sections = [...new Set(mapping.rows.map((row) => row.collection))];
    expect(sections.sort()).toEqual(Object.keys(SCHEMAS).sort());
  });

  it.each(Object.keys(SCHEMAS))(
    'maps every field of %s once, and nothing else',
    (collection) => {
      const schema = SCHEMAS[collection];
      const expected = [
        ...storedPaths(schema),
        ...(PRODUCTION_ONLY[collection] ?? []),
        ...(schema.get('versionKey')
          ? [schema.get('versionKey') as string]
          : []),
      ].sort();
      const listed = mapping.rows
        .filter((row) => row.collection === collection && row.field !== '-')
        .map((row) => row.field)
        .sort();
      expect(listed).toEqual(expected);
    },
  );

  it('maps rows only to the money core tables', () => {
    const tables = new Set<string>([...MONEY_CORE_TABLES, '-']);
    expect(mapping.rows.filter((row) => !tables.has(row.table))).toEqual([]);
  });

  it('lists each unique key once, each on a money core table', () => {
    const names = mapping.keys.map((key) => `${key.table}.${key.name}`);
    expect(new Set(names).size).toBe(names.length);
    const tables = new Set<string>(MONEY_CORE_TABLES);
    expect(mapping.keys.filter((key) => !tables.has(key.table))).toEqual([]);
    expect(mapping.keys.filter((key) => !(key.collection in SCHEMAS))).toEqual(
      [],
    );
  });
});
