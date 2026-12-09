import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { partnerPaymentOverdueMongoMatch } from 'src/withdraw/cronjob/involve-reconciliation-cohorts';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import {
  liveCompanionMongoFilter,
  notSelfVoidedMongoFilter,
} from 'src/withdraw/withdraw-dual-payout';

import {
  AlertDigestsPort,
  type AdminRecipient,
  type CompanionWithdrawal,
  type OfferTrackingWindow,
  type OnHoldConversion,
  type PaymentOverdueConversion,
  type PendingBankWithdrawal,
  type PendingConversion,
} from './alert-digests.port';
import { PostgresAlertDigestsAdapter } from './alert-digests.postgres.adapter';

type StoredRow = Record<string, unknown>;

/** The listed fields a row has. A field it lacks stays absent, and one stored as null stays null. */
function present<K extends string>(
  row: StoredRow,
  fields: readonly K[],
): Partial<Record<K, unknown>> {
  const copy: Partial<Record<K, unknown>> = {};
  for (const field of fields) {
    if (field in row) copy[field] = row[field];
  }
  return copy;
}

/** The field as the text of its value, when the row has one: an id crosses the port as text. */
function asText(row: StoredRow, field: string): Record<string, string> {
  const value = row[field];
  return value === undefined || value === null
    ? {}
    : { [field]: String(value) };
}

/**
 * The freeze reason the on-hold digest reports.
 *
 * Other quarantine causes (an activation mismatch, an out-of-range amount) are
 * different problems with different fixes and different copy. Folding them in
 * would produce one email telling the reader to press a Release button that is
 * not present on half the rows.
 */
const UNMATCHED_ATTRIBUTION = 'unmatched_attribution';

/** A fresh filter on every call, because Mongoose changes the object it is given. */
const onHoldFilter = () => ({
  conversion_status: 'quarantined',
  flag_reason: UNMATCHED_ATTRIBUTION,
});

/**
 * `AlertDigestsPort` on MongoDB (#6401 Part 9). The commands are the ones the
 * on-hold digest, the overdue-confirmation and payment-overdue digests, the
 * withdrawal SLA reminder and the recipients' lookup sent before the move, call
 * for call: the same filters, selections, sorts and limits, no `maxTimeMS` and
 * no `hint` on any of them, and no `.exec()` where the service had none. The
 * reads that took the whole stored document before (the pending withdrawals and
 * their halves) still send no selection: the adapter keeps only the fields its
 * caller reads. The Mongo-only filter builders stay in the withdraw module and
 * are imported from there: the payment-overdue match, the live-companion filter
 * and the not-voided filter. A row id, a member id and a parent id cross the
 * port as text, and a parent id is an ObjectId again where the companion read
 * filters on it. A store error reaches the caller as it came.
 */
@Injectable()
export class MongoAlertDigestsAdapter extends AlertDigestsPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(UserAdmin.name)
    private readonly adminModel: Model<UserAdmin>,
  ) {
    super();
  }

  async onHoldConversions(limit: number): Promise<OnHoldConversion[]> {
    const rows = (await this.conversionModel
      .find(onHoldFilter())
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        ({
          ...present(row, [
            'conversion_id',
            'offer_name',
            'source',
            'datetime_conversion',
          ]),
          ...asText(row, 'user_id'),
        }) as OnHoldConversion,
    );
  }

  async countOnHoldConversions(): Promise<number> {
    return await this.conversionModel.countDocuments(onHoldFilter());
  }

  async overdueCandidateConversions(
    cutoff: Date,
  ): Promise<PendingConversion[]> {
    const rows = (await this.conversionModel
      .find({
        conversion_status: 'pending',
        // A minted referral bonus waits as pending for its friend's order. It
        // has no shop, so it is not a partner order to chase (#3484 S2a).
        offer_name: { $ne: REFERRAL_BONUS_OFFER_NAME },
        datetime_conversion: {
          $type: 'date',
          $lte: cutoff,
        },
      })
      .select({
        conversion_id: 1,
        offer_id: 1,
        offer_name: 1,
        source: 1,
        datetime_conversion: 1,
      })
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        present(row, [
          'conversion_id',
          'offer_id',
          'offer_name',
          'source',
          'datetime_conversion',
        ]) as PendingConversion,
    );
  }

  async offerTrackingWindows(
    offerIds: readonly number[],
  ): Promise<OfferTrackingWindow[]> {
    const rows = (await this.offerModel
      .find({ offer_id: { $in: [...offerIds] } })
      .select({
        offer_id: 1,
        offer_name: 1,
        offer_name_display: 1,
        tracking_period_mode: 1,
        tracking_mode: 1,
        confirm_mode: 1,
        tracking_days: 1,
        confirm_days: 1,
        validation_terms: 1,
        payment_terms: 1,
        flow_type: 1,
      })
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        present(row, [
          'offer_id',
          'offer_name',
          'offer_name_display',
          'tracking_period_mode',
          'tracking_mode',
          'confirm_mode',
          'tracking_days',
          'confirm_days',
          'validation_terms',
          'payment_terms',
          'flow_type',
        ]) as OfferTrackingWindow,
    );
  }

  async countPaymentOverdueConversions(approvedBy: Date): Promise<number> {
    return await this.conversionModel.countDocuments(
      partnerPaymentOverdueMongoMatch(approvedBy) as never,
    );
  }

  async paymentOverdueConversions(
    approvedBy: Date,
    limit: number,
  ): Promise<PaymentOverdueConversion[]> {
    const rows = (await this.conversionModel
      .find(partnerPaymentOverdueMongoMatch(approvedBy) as never)
      .select({
        conversion_id: 1,
        offer_id: 1,
        offer_name: 1,
        partner_approved_at: 1,
      })
      .sort({ partner_approved_at: 1 })
      .limit(limit)
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        present(row, [
          'conversion_id',
          'offer_id',
          'offer_name',
          'partner_approved_at',
        ]) as PaymentOverdueConversion,
    );
  }

  async pendingBankWithdrawals(
    limit: number,
  ): Promise<PendingBankWithdrawal[]> {
    const rows = (await this.withdrawModel
      .find({
        status: 'pending',
        method: 'bank_transfer',
        $or: [
          { parent_withdraw_id: { $exists: false } },
          { parent_withdraw_id: null },
        ],
        // #4809: a row whose own MyCashback void stamp is set (#810) is never
        // paged. Left out in the read, so voided rows cannot fill the batch.
        ...notSelfVoidedMongoFilter(),
      })
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        ({
          _id: String(row._id),
          ...asText(row, 'user_id'),
          ...present(row, [
            'method',
            'currency',
            'amount_total',
            'withdraw_fee_final',
            'createdAt',
            'status',
            'sla_paused_bank_days',
            'payout_correction_requested_at',
            'payout_correction_corrected_at',
          ]),
        }) as PendingBankWithdrawal,
    );
  }

  async liveCompanionWithdrawals(
    parentIds: readonly string[],
  ): Promise<CompanionWithdrawal[]> {
    // `parent_withdraw_id` is a Mixed path in the schema, so Mongoose casts
    // nothing: the ObjectIds go in here, as they did when the service passed
    // the ids it had read.
    const rows = (await this.withdrawModel
      .find(
        liveCompanionMongoFilter({
          $in: parentIds.map((id) => new Types.ObjectId(id)),
        }),
      )
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        ({
          parent_withdraw_id: String(row.parent_withdraw_id),
          ...present(row, ['amount_total', 'status']),
        }) as CompanionWithdrawal,
    );
  }

  async adminsWithRoles(roles: readonly string[]): Promise<AdminRecipient[]> {
    const rows = (await this.adminModel
      .find({ role: { $in: [...roles] } })
      .select({ _id: 0, email: 1, role: 1 })
      .lean()) as unknown as StoredRow[];
    return rows.map((row) => present(row, ['email', 'role']) as AdminRecipient);
  }
}

/** The digests port, selecting MongoDB or PostgreSQL from `DATA_STORE`. */
export const ALERT_DIGESTS_PORT_PROVIDER: FactoryProvider = {
  provide: AlertDigestsPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(UserAdmin.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    conversionModel: Model<Conversion> | undefined,
    offerModel: Model<Offer> | undefined,
    withdrawModel: Model<Withdraw> | undefined,
    adminModel: Model<UserAdmin> | undefined,
  ): AlertDigestsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAlertDigestsAdapter(pool);
    }
    if (!conversionModel || !offerModel || !withdrawModel || !adminModel) {
      throw new Error(
        'Mongo models Conversion, Offer, Withdraw, and UserAdmin are required for MongoAlertDigestsAdapter',
      );
    }
    return new MongoAlertDigestsAdapter(
      conversionModel,
      offerModel,
      withdrawModel,
      adminModel,
    );
  },
};
