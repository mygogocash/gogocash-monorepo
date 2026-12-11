import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, type Types } from 'mongoose';

import { mongoFilter, requireTrimmedString } from 'src/common/mongo-query';
import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import { MongoOfferCashbackAllowedAdapter } from 'src/offer/offer-cashback-allowed.mongo.adapter';
import type { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';
import { Offer } from 'src/offer/schemas/offer.schema';

import { GototrackActivationDuplicateError } from './gototrack-activation-duplicate.error';
import { GototrackPort, type LeanMerchant } from './gototrack.port';
import type { LiveCatalogOffer } from './public-merchant';
import {
  GototrackActivationEvent,
  type GototrackActivationEventDocument,
} from './schemas/gototrack-activation-event.schema';
import {
  GototrackDetectionEvent,
  type GototrackDetectionEventDocument,
} from './schemas/gototrack-detection-event.schema';
import {
  GototrackMerchant,
  type GototrackMerchantDocument,
} from './schemas/gototrack-merchant.schema';
import {
  GototrackScreenshotJob,
  type GototrackScreenshotJobDocument,
} from './schemas/gototrack-screenshot-job.schema';
import {
  GototrackUserSettings,
  type GototrackUserSettingsDocument,
} from './schemas/gototrack-user-settings.schema';

function plainCreatedRow(created: unknown): Record<string, unknown> {
  if (
    created !== null &&
    typeof created === 'object' &&
    typeof (created as { toObject?: unknown }).toObject === 'function'
  ) {
    return (created as { toObject: () => Record<string, unknown> }).toObject();
  }
  return created as Record<string, unknown>;
}

/**
 * `GototrackPort` on MongoDB (#6398 Part 6). The queries are the ones
 * `GototrackService` sent before the move. A store error is rethrown as the
 * driver raised it.
 */
@Injectable()
export class MongoGototrackAdapter extends GototrackPort {
  private readonly cashbackAllowedReads: OfferCashbackAllowedPort;

  constructor(
    @InjectModel(GototrackMerchant.name)
    private readonly merchantModel: Model<GototrackMerchantDocument>,
    @InjectModel(GototrackDetectionEvent.name)
    private readonly detectionEventModel: Model<GototrackDetectionEventDocument>,
    @InjectModel(GototrackActivationEvent.name)
    private readonly activationEventModel: Model<GototrackActivationEventDocument>,
    @InjectModel(GototrackScreenshotJob.name)
    private readonly screenshotJobModel: Model<GototrackScreenshotJobDocument>,
    @InjectModel(GototrackUserSettings.name)
    private readonly userSettingsModel: Model<GototrackUserSettingsDocument>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {
    super();
    this.cashbackAllowedReads = new MongoOfferCashbackAllowedAdapter(
      offerModel,
    );
  }

  listEnabledMerchants(): Promise<LeanMerchant[]> {
    return this.merchantModel.find({ enabled: true }).lean() as Promise<
      LeanMerchant[]
    >;
  }

  readLiveCatalogOffers(
    liveFilter: Record<string, unknown>,
  ): Promise<LiveCatalogOffer[]> {
    return this.offerModel
      .find(liveFilter)
      .select(
        'offer_id offer_name offer_name_display source preview_url commission_store product_type logo logo_desktop logo_mobile logo_circle banner banner_mobile',
      )
      .lean() as Promise<LiveCatalogOffer[]>;
  }

  async readUserSettings(
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    return (await this.userSettingsModel
      .findOne({ user_id: userId })
      .lean()) as unknown as Record<string, unknown> | null;
  }

  async insertDetectionEvent(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const created = await this.detectionEventModel.create(row);
    return plainCreatedRow(created);
  }

  async findActivationByUserAndDetection(
    userId: string,
    detectionEventIdHex: string,
  ): Promise<Record<string, unknown> | null> {
    return (await this.activationEventModel
      .findOne(
        mongoFilter({
          user_id: userId,
          detection_event_id: detectionEventIdHex,
        }),
      )
      .lean()) as unknown as Record<string, unknown> | null;
  }

  async insertActivationEvent(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      return plainCreatedRow(await this.activationEventModel.create(row));
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        throw new GototrackActivationDuplicateError({ cause: error });
      }
      throw error;
    }
  }

  async patchActivationDeeplink(
    activationId: Types.ObjectId,
    deeplink: string,
  ): Promise<Record<string, unknown> | null> {
    const query = this.activationEventModel.findByIdAndUpdate(
      activationId,
      { deeplink },
      {
        returnDocument: 'after',
        lean: true,
      },
    );
    if (
      query != null &&
      typeof (query as { lean?: unknown }).lean === 'function'
    ) {
      return (await (
        query as { lean: () => Promise<unknown> }
      ).lean()) as unknown as Record<string, unknown> | null;
    }
    return (await query) as unknown as Record<string, unknown> | null;
  }

  async deleteActivationById(id: Types.ObjectId): Promise<void> {
    await this.activationEventModel.deleteOne({ _id: id });
  }

  async findEnabledMerchant(merchantId: string): Promise<LeanMerchant | null> {
    return (await this.merchantModel
      .findOne(
        mongoFilter({
          merchant_id: requireTrimmedString(merchantId, 128, 'merchant id'),
          enabled: true,
        }),
      )
      .lean()) as LeanMerchant | null;
  }

  async findMatchedDetection(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    return (await this.detectionEventModel
      .findOne(mongoFilter(filter))
      .lean()) as unknown as Record<string, unknown> | null;
  }

  listMemberDetections(userId: string): Promise<Record<string, unknown>[]> {
    return this.detectionEventModel
      .find({ user_id: userId })
      .sort({ observed_at: -1 })
      .limit(50)
      .lean() as unknown as Promise<Record<string, unknown>[]>;
  }

  listMemberActivations(userId: string): Promise<Record<string, unknown>[]> {
    return this.activationEventModel
      .find({ user_id: userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean() as unknown as Promise<Record<string, unknown>[]>;
  }

  async insertScreenshotJob(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const created = await this.screenshotJobModel.create(row);
    return plainCreatedRow(created);
  }

  async findActiveScreenshotJob(
    jobId: Types.ObjectId,
    userId: string,
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    return (await this.screenshotJobModel
      .findOne({
        _id: jobId,
        user_id: userId,
        expires_at: { $gt: now },
      })
      .lean()) as unknown as Record<string, unknown> | null;
  }

  async upsertUserSettings(
    userId: string,
    update: Record<string, boolean>,
  ): Promise<Record<string, unknown>> {
    return (await this.userSettingsModel
      .findOneAndUpdate(
        { user_id: userId },
        { $set: update },
        { returnDocument: 'after', upsert: true },
      )
      .lean()) as unknown as Record<string, unknown>;
  }

  offerCashbackAllowedReads(): OfferCashbackAllowedPort {
    return this.cashbackAllowedReads;
  }
}

/** The gototrack port, on MongoDB, for the gototrack module's providers. */
export const GOTOTRACK_PORT_PROVIDER: Provider = {
  provide: GototrackPort,
  useClass: MongoGototrackAdapter,
};
