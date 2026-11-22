import { Types } from 'mongoose';

import type { BrandMainLink } from 'src/brand/schemas/brand.schema';

import type { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';
import type { NetworkSource } from './affiliate-provider.interface';
import type { BackupMintRequest } from './backup-partner';
import type {
  AutoReturnCandidate,
  BackupLinkRow,
  TrackingActiveOfferRow,
} from './affiliate-lifecycle.mongo.adapter';

/**
 * Store operations for backup-partner, affiliate-tracking mint reads,
 * catalogue-auto-return, and programme-auto-live (#6398 Part 7b).
 */
export abstract class AffiliateLifecyclePort {
  abstract backupFindPrimaryRow(
    primary: BackupMintRequest,
    maxTimeMs: number,
  ): Promise<BackupLinkRow | null>;

  abstract backupFindCandidateRows(input: {
    brandId: Types.ObjectId;
    primaryId: Types.ObjectId;
    primarySource: string;
    otherSources: readonly NetworkSource[];
    maxTimeMs: number;
  }): Promise<BackupLinkRow[]>;

  abstract backupFindBrandMainLinks(
    brandId: Types.ObjectId,
    maxTimeMs: number,
  ): Promise<{ main_links?: BrandMainLink[] } | null>;

  abstract backupCashbackRefusedExists(
    primary: BackupMintRequest,
    programmeIds: number[],
    maxTimeMs: number,
  ): Promise<boolean>;

  abstract trackingFindActiveOffer(
    request: Pick<CreateTrackingLinkDto, 'source' | 'offer_id' | 'merchant_id'>,
  ): Promise<TrackingActiveOfferRow | null>;

  abstract trackingFindUnmanagedOffer(
    request: Pick<CreateTrackingLinkDto, 'offer_id' | 'merchant_id'>,
  ): Promise<{ source?: unknown } | null>;

  abstract autoReturnFindCandidates(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<AutoReturnCandidate[]>;

  abstract autoReturnCompareSetReturn(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number>;

  abstract autoReturnUpdateHopProbe(
    id: Types.ObjectId,
    update: Record<string, unknown>,
  ): Promise<void>;

  abstract autoReturnReadReturnLanded(id: Types.ObjectId): Promise<{
    partner_availability?: unknown;
    tracking_liveness_applied_by_id?: unknown;
    tracking_liveness_applied_at?: unknown;
  } | null>;

  abstract autoLiveFindWaitingCandidates(
    offerIds: number[],
    waitingRow: Record<string, unknown>,
    projection: string,
  ): Promise<Record<string, unknown>[]>;

  abstract autoLiveCompareSetLive(
    id: Types.ObjectId,
    waitingRow: Record<string, unknown>,
  ): Promise<number>;

  abstract autoLiveFindBrandLogos(
    ids: Types.ObjectId[],
    projection: string,
  ): Promise<Record<string, unknown>[]>;
}
