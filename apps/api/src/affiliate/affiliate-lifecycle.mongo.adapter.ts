import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import type { BrandMainLink } from 'src/brand/schemas/brand.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';

import type { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';
import type { NetworkSource } from './affiliate-provider.interface';
import type { BackupMintRequest } from './backup-partner';
import { AffiliateLifecyclePort } from './affiliate-lifecycle.port';

/** Row shape the backup lookup reads from Offer. */
export type BackupLinkRow = {
  _id: Types.ObjectId;
  brand_id?: Types.ObjectId | null;
  source?: string | null;
  offer_id?: unknown;
  merchant_id?: unknown;
  offer_name?: unknown;
  countries?: string | null;
  countries_iso?: string[] | null;
  is_global?: boolean;
  tracking_link?: unknown;
  provider_offer_id?: unknown;
};

function involveSourceFilter(source: string): Record<string, unknown> {
  return source === 'involve'
    ? { $or: [{ source: 'involve' }, { source: { $exists: false } }] }
    : { source };
}

export async function mongoBackupFindPrimaryRow(
  offerModel: Model<Offer>,
  primary: BackupMintRequest,
  maxTimeMs: number,
): Promise<BackupLinkRow | null> {
  const sourceFilter = involveSourceFilter(primary.source);
  return offerModel
    .findOne({
      ...sourceFilter,
      offer_id: primary.offer_id,
      merchant_id: primary.merchant_id,
    })
    .select(
      '_id brand_id source countries countries_iso is_global tracking_link provider_offer_id',
    )
    .maxTimeMS(maxTimeMs)
    .lean<BackupLinkRow | null>()
    .exec();
}

export async function mongoBackupFindCandidateRows(
  offerModel: Model<Offer>,
  input: {
    brandId: Types.ObjectId;
    primaryId: Types.ObjectId;
    primarySource: string;
    otherSources: readonly NetworkSource[];
    maxTimeMs: number;
  },
): Promise<BackupLinkRow[]> {
  const candidateSource: Record<string, unknown> =
    input.primarySource === 'involve'
      ? { source: { $in: input.otherSources } }
      : {
          $or: [
            { source: { $in: input.otherSources } },
            { source: { $exists: false } },
          ],
        };
  return offerModel
    .find({
      brand_id: input.brandId,
      _id: { $ne: input.primaryId },
      ...candidateSource,
      ...ACTIVE_OFFER_FILTER,
    })
    .select(
      '_id source offer_id merchant_id offer_name countries countries_iso is_global',
    )
    .limit(20)
    .maxTimeMS(input.maxTimeMs)
    .lean()
    .exec() as Promise<BackupLinkRow[]>;
}

export async function mongoBackupFindBrandMainLinks(
  brandModel: Model<Brand>,
  brandId: Types.ObjectId,
  maxTimeMs: number,
): Promise<{ main_links?: BrandMainLink[] } | null> {
  return brandModel
    .findById(brandId)
    .select('main_links')
    .maxTimeMS(maxTimeMs)
    .lean<{ main_links?: BrandMainLink[] } | null>()
    .exec();
}

export async function mongoBackupCashbackRefusedExists(
  offerModel: Model<Offer>,
  primary: BackupMintRequest,
  programmeIds: number[],
  maxTimeMs: number,
): Promise<boolean> {
  const flagged = await offerModel
    .exists({
      source: {
        $in:
          primary.source === 'involve' ? ['involve', null] : [primary.source],
      },
      cashback_allowed: false,
      $or: programmeIds.flatMap((id) => [
        { offer_id: id },
        { provider_offer_id: id },
      ]),
    })
    .maxTimeMS(maxTimeMs);
  return flagged !== null;
}

export type TrackingActiveOfferRow = Pick<
  Offer,
  | 'source'
  | 'offer_id'
  | 'merchant_id'
  | 'preview_url'
  | 'tracking_link'
  | 'merchant_domains'
  | 'shop_now_url'
>;

export async function mongoTrackingFindActiveOffer(
  offerModel: Model<Offer>,
  request: Pick<CreateTrackingLinkDto, 'source' | 'offer_id' | 'merchant_id'>,
): Promise<TrackingActiveOfferRow | null> {
  const sourceFilter = involveSourceFilter(request.source);
  return offerModel
    .findOne({
      ...sourceFilter,
      offer_id: request.offer_id,
      merchant_id: request.merchant_id,
      ...ACTIVE_OFFER_FILTER,
    })
    .select(
      'source offer_id merchant_id preview_url tracking_link merchant_domains shop_now_url',
    )
    .lean<TrackingActiveOfferRow | null>()
    .exec();
}

export async function mongoTrackingFindUnmanagedOffer(
  offerModel: Model<Offer>,
  request: Pick<CreateTrackingLinkDto, 'offer_id' | 'merchant_id'>,
): Promise<{ source?: unknown } | null> {
  return offerModel
    .findOne({
      offer_id: request.offer_id,
      merchant_id: request.merchant_id,
    })
    .select('source')
    .lean()
    .exec() as Promise<{ source?: unknown } | null>;
}

export type AutoReturnCandidate = Record<string, unknown>;

export async function mongoAutoReturnFindCandidates(
  offerModel: Model<Offer>,
  filter: Record<string, unknown>,
  limit: number,
): Promise<AutoReturnCandidate[]> {
  return offerModel
    .find(filter as never)
    .select(
      '_id source offer_id offer_name offer_name_display tracking_link cashback_allowed commission_store product_type partner_hidden_reason partner_hidden_was_live consecutive_mint_failures mint_circuit_last_failure_at',
    )
    .sort({ tracking_hop_probed_at: 1, _id: 1 })
    .limit(limit)
    .lean()
    .exec() as unknown as Promise<AutoReturnCandidate[]>;
}

export async function mongoAutoReturnCompareSetReturn(
  offerModel: Model<Offer>,
  filter: Record<string, unknown>,
  update: Record<string, unknown>,
): Promise<number> {
  const result = await offerModel.updateOne(filter as never, update);
  return result?.matchedCount ?? 0;
}

export async function mongoAutoReturnUpdateHopProbe(
  offerModel: Model<Offer>,
  id: Types.ObjectId,
  update: Record<string, unknown>,
): Promise<void> {
  await offerModel.updateOne({ _id: id }, update);
}

export async function mongoAutoReturnReadReturnLanded(
  offerModel: Model<Offer>,
  id: Types.ObjectId,
): Promise<{
  partner_availability?: unknown;
  tracking_liveness_applied_by_id?: unknown;
  tracking_liveness_applied_at?: unknown;
} | null> {
  return offerModel
    .findOne({ _id: id })
    .select(
      'partner_availability tracking_liveness_applied_by_id tracking_liveness_applied_at',
    )
    .lean()
    .exec() as Promise<{
    partner_availability?: unknown;
    tracking_liveness_applied_by_id?: unknown;
    tracking_liveness_applied_at?: unknown;
  } | null>;
}

export async function mongoAutoLiveFindWaitingCandidates(
  offerModel: Model<Offer>,
  offerIds: number[],
  waitingRow: Record<string, unknown>,
  projection: string,
): Promise<Record<string, unknown>[]> {
  return offerModel
    .find({ ...waitingRow, offer_id: { $in: offerIds } } as never)
    .select(projection)
    .sort({ _id: 1 })
    .lean()
    .exec() as unknown as Promise<Record<string, unknown>[]>;
}

export async function mongoAutoLiveCompareSetLive(
  offerModel: Model<Offer>,
  id: Types.ObjectId,
  waitingRow: Record<string, unknown>,
): Promise<number> {
  const result = await offerModel.updateOne(
    { _id: id, ...waitingRow } as never,
    { $set: { status: 'approved', disabled: false } },
  );
  return result?.matchedCount ?? 0;
}

export async function mongoAutoLiveFindBrandLogos(
  brandModel: Model<Brand>,
  ids: Types.ObjectId[],
  projection: string,
): Promise<Record<string, unknown>[]> {
  return brandModel
    .find({ _id: { $in: ids } } as never)
    .select(projection)
    .lean()
    .exec() as unknown as Promise<Record<string, unknown>[]>;
}

@Injectable()
export class MongoAffiliateLifecycleAdapter extends AffiliateLifecyclePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {
    super();
  }

  backupFindPrimaryRow(
    primary: BackupMintRequest,
    maxTimeMs: number,
  ): Promise<BackupLinkRow | null> {
    return mongoBackupFindPrimaryRow(this.offerModel, primary, maxTimeMs);
  }

  backupFindCandidateRows(
    input: Parameters<AffiliateLifecyclePort['backupFindCandidateRows']>[0],
  ): Promise<BackupLinkRow[]> {
    return mongoBackupFindCandidateRows(this.offerModel, input);
  }

  backupFindBrandMainLinks(
    brandId: Types.ObjectId,
    maxTimeMs: number,
  ): Promise<{ main_links?: BrandMainLink[] } | null> {
    return mongoBackupFindBrandMainLinks(this.brandModel, brandId, maxTimeMs);
  }

  backupCashbackRefusedExists(
    primary: BackupMintRequest,
    programmeIds: number[],
    maxTimeMs: number,
  ): Promise<boolean> {
    return mongoBackupCashbackRefusedExists(
      this.offerModel,
      primary,
      programmeIds,
      maxTimeMs,
    );
  }

  trackingFindActiveOffer(
    request: Pick<CreateTrackingLinkDto, 'source' | 'offer_id' | 'merchant_id'>,
  ): Promise<TrackingActiveOfferRow | null> {
    return mongoTrackingFindActiveOffer(this.offerModel, request);
  }

  trackingFindUnmanagedOffer(
    request: Pick<CreateTrackingLinkDto, 'offer_id' | 'merchant_id'>,
  ): Promise<{ source?: unknown } | null> {
    return mongoTrackingFindUnmanagedOffer(this.offerModel, request);
  }

  autoReturnFindCandidates(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<AutoReturnCandidate[]> {
    return mongoAutoReturnFindCandidates(this.offerModel, filter, limit);
  }

  autoReturnCompareSetReturn(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number> {
    return mongoAutoReturnCompareSetReturn(this.offerModel, filter, update);
  }

  autoReturnUpdateHopProbe(
    id: Types.ObjectId,
    update: Record<string, unknown>,
  ): Promise<void> {
    return mongoAutoReturnUpdateHopProbe(this.offerModel, id, update);
  }

  autoReturnReadReturnLanded(
    id: Types.ObjectId,
  ): ReturnType<AffiliateLifecyclePort['autoReturnReadReturnLanded']> {
    return mongoAutoReturnReadReturnLanded(this.offerModel, id);
  }

  autoLiveFindWaitingCandidates(
    offerIds: number[],
    waitingRow: Record<string, unknown>,
    projection: string,
  ): Promise<Record<string, unknown>[]> {
    return mongoAutoLiveFindWaitingCandidates(
      this.offerModel,
      offerIds,
      waitingRow,
      projection,
    );
  }

  autoLiveCompareSetLive(
    id: Types.ObjectId,
    waitingRow: Record<string, unknown>,
  ): Promise<number> {
    return mongoAutoLiveCompareSetLive(this.offerModel, id, waitingRow);
  }

  autoLiveFindBrandLogos(
    ids: Types.ObjectId[],
    projection: string,
  ): Promise<Record<string, unknown>[]> {
    return mongoAutoLiveFindBrandLogos(this.brandModel, ids, projection);
  }
}

export const AFFILIATE_LIFECYCLE_PORT_PROVIDER: Provider = {
  provide: AffiliateLifecyclePort,
  useClass: MongoAffiliateLifecycleAdapter,
};
