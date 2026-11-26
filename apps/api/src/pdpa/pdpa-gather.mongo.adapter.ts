import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { CommerceOrder } from 'src/catalog/schemas/order.schema';
import { GoGoPassEnrollmentPermit } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import {
  GototrackActivationEvent,
  MANUAL_OFFER_ACTIVATION_SOURCE,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { GototrackUserSettings } from 'src/gototrack/schemas/gototrack-user-settings.schema';
import { AffiliateMintReservation } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { TermsAcceptance } from 'src/legal-documents/schemas/terms-acceptance.schema';
import { TermsDecision } from 'src/legal-documents/schemas/terms-decision.schema';
import { FavoriteOffer } from 'src/offer/schemas/favorite-offer.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Point } from 'src/point/schemas/point.schema';
import { SocialReward } from 'src/point/schemas/social-reward.schema';
import { SpendCategory } from 'src/spend-data/schemas/spend-category.schema';
import { SpendTx } from 'src/spend-data/schemas/spend-tx.schema';
import { SpendWallet } from 'src/spend-data/schemas/spend-wallet.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { PdpaGatherPort, type PdpaGatherRow } from './pdpa-gather.port';

/**
 * The MongoDB side of `PdpaGatherPort` (#6399 Part 4). Each method sends the
 * read `PdpaGatherService` sent before the move, call for call: the same
 * model, filter, lean read and no `.exec()`, so the schema's own projection
 * (the withdrawals' `select: false` fields) and casts apply as before. The
 * member id goes out as an ObjectId where the read sent one and as text where
 * it sent text; the recordings in `test-support/recorded/pdpa-gather` pin
 * each command.
 */
@Injectable()
export class MongoPdpaGatherAdapter extends PdpaGatherPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel: Model<WithdrawMethod>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(FavoriteOffer.name)
    private readonly favoriteOfferModel: Model<FavoriteOffer>,
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel: Model<MissionOrder>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(SocialReward.name)
    private readonly socialRewardModel: Model<SocialReward>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(AffiliateMintReservation.name)
    private readonly affiliateMintReservationModel: Model<AffiliateMintReservation>,
    @InjectModel(GototrackActivationEvent.name)
    private readonly gototrackActivationEventModel: Model<GototrackActivationEvent>,
    @InjectModel(GototrackUserSettings.name)
    private readonly gototrackSettingsModel: Model<GototrackUserSettings>,
    @InjectModel(TermsAcceptance.name)
    private readonly termsAcceptanceModel: Model<TermsAcceptance>,
    @InjectModel(TermsDecision.name)
    private readonly termsDecisionModel: Model<TermsDecision>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassEnrollmentPermit.name)
    private readonly enrollmentPermitModel: Model<GoGoPassEnrollmentPermit>,
    @InjectModel(SpendWallet.name)
    private readonly spendWalletModel: Model<SpendWallet>,
    @InjectModel(SpendCategory.name)
    private readonly spendCategoryModel: Model<SpendCategory>,
    @InjectModel(SpendTx.name)
    private readonly spendTxModel: Model<SpendTx>,
    @InjectModel(CommerceOrder.name)
    private readonly commerceOrderModel: Model<CommerceOrder>,
  ) {
    super();
  }

  async findMember(userId: string): Promise<PdpaGatherRow | null> {
    // The WHOLE document on purpose, with no projection: the service
    // allowlists the profile and reads `mycashback_linked_ids` and `locale`
    // from it (see `PdpaGatherService.gatherForUser`).
    const row = await this.userModel
      .findOne({ _id: new Types.ObjectId(userId) })
      .lean();
    return row ? portRow(row) : null;
  }

  async listMyCashbacks(ids: readonly string[]): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.myCashbackModel
        .find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } })
        .lean(),
    );
  }

  async listWithdrawMethods(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.withdrawMethodModel
        .find({ user_id: memberOid(userId) })
        .lean(),
    );
  }

  async listWithdrawals(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.withdrawModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listFavoriteOffers(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.favoriteOfferModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listMissingOrderClaims(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.missionOrderModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listPoints(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.pointModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listSocialRewards(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.socialRewardModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listDeeplinks(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.deeplinkModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listAffiliateMintReservations(
    userId: string,
  ): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.affiliateMintReservationModel
        .find({ user_id: memberOid(userId) })
        .lean(),
    );
  }

  async listManualOfferActivations(userId: string): Promise<PdpaGatherRow[]> {
    // The activation events key the member by text.
    return portRows(
      await this.gototrackActivationEventModel
        .find({
          user_id: userId,
          source: MANUAL_OFFER_ACTIVATION_SOURCE,
        })
        .lean(),
    );
  }

  async findGototrackSettings(userId: string): Promise<PdpaGatherRow | null> {
    // The settings key the member by text.
    const row = await this.gototrackSettingsModel
      .findOne({ user_id: userId })
      .lean();
    return row ? portRow(row) : null;
  }

  async listTermsAcceptances(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.termsAcceptanceModel
        .find({ user_id: memberOid(userId) })
        .lean(),
    );
  }

  async listTermsDecisions(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.termsDecisionModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async findGoGoPassMembership(userId: string): Promise<PdpaGatherRow | null> {
    const row = await this.membershipModel
      .findOne({ user_id: memberOid(userId) })
      .lean();
    return row ? portRow(row) : null;
  }

  async findGoGoPassEnrollmentPermit(
    userId: string,
  ): Promise<PdpaGatherRow | null> {
    const row = await this.enrollmentPermitModel
      .findOne({ user_id: memberOid(userId) })
      .lean();
    return row ? portRow(row) : null;
  }

  async listSpendWallets(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.spendWalletModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listSpendCategories(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.spendCategoryModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listSpendTransactions(userId: string): Promise<PdpaGatherRow[]> {
    return portRows(
      await this.spendTxModel.find({ user_id: memberOid(userId) }).lean(),
    );
  }

  async listCommerceOrders(userId: string): Promise<PdpaGatherRow[]> {
    // `CommerceOrder.user_id` is a plain string, not an ObjectId: querying it
    // with an ObjectId matches nothing and yields an empty section that reads
    // as "this member has no orders".
    return portRows(
      await this.commerceOrderModel.find({ user_id: userId }).lean(),
    );
  }
}

export const PDPA_GATHER_PORT_PROVIDER = {
  provide: PdpaGatherPort,
  useClass: MongoPdpaGatherAdapter,
};

/** The member id as the ObjectId the reads that key by id sent. */
function memberOid(userId: string): Types.ObjectId {
  return new Types.ObjectId(userId);
}

function isObjectId(value: object): value is { toHexString(): string } {
  const candidate = value as { _bsontype?: unknown; toHexString?: unknown };
  return (
    candidate._bsontype === 'ObjectId' &&
    typeof candidate.toHexString === 'function'
  );
}

/**
 * A stored value as the port answers it: an ObjectId as its 24-hex text
 * wherever it sits, and every other value as stored. Only plain objects and
 * arrays are walked, so a date, a buffer or a decimal leaves as it came. Each
 * key is defined, not assigned: assigning a key named `__proto__` sets the
 * copy's prototype and loses the key, and the export writes these rows whole,
 * so it may not lose one. (`offer/offer-plain-rows.ts` assigns.)
 */
function portValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (isObjectId(value)) return value.toHexString();
  if (Array.isArray(value)) return value.map((item) => portValue(item));
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  const out: PdpaGatherRow = {};
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(out, key, {
      value: portValue(item),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function portRow(row: object): PdpaGatherRow {
  return portValue(row) as PdpaGatherRow;
}

function portRows(rows: readonly object[]): PdpaGatherRow[] {
  return rows.map((row) => portRow(row));
}
