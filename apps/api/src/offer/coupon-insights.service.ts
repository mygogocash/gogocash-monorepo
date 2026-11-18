import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { requireObjectId } from 'src/common/mongo-query';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  assertOfferReadable,
  assertOfferWritable,
  isHqCountrySet,
  tokensFromOffer,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import {
  CouponInsightsQueryDto,
  RecordCouponEngagementDto,
  RecordCouponRedemptionDto,
} from './dto/coupon-activity.dto';
import {
  CouponInsightsPort,
  type InsightsOffer,
  type OfferCountries,
} from './coupon-insights.port';

type RedemptionActor = {
  adminEmail?: string;
  adminId: string;
};

function offerNameOf(offer: InsightsOffer | null | undefined): string {
  if (!offer) return '';
  return offer.offer_name_display?.trim() || offer.offer_name?.trim() || '';
}

/**
 * The three coupon insight routes. Since #6463 Part 14 every read and write
 * goes through `CouponInsightsPort`: this class keeps the decisions (the id
 * check, the dedupe key, the admin's country scope, the page and its bounds, the
 * usage and the copy rate) and holds no model.
 */
@Injectable()
export class CouponInsightsService {
  constructor(private readonly insights: CouponInsightsPort) {}

  async recordEngagement(
    id: string,
    dto: RecordCouponEngagementDto,
  ): Promise<{ recorded: boolean }> {
    const couponId = requireObjectId(id, 'coupon id').toHexString();
    await this.requireCoupon(couponId);
    const dedupeKey = `${couponId}:${dto.eventType}:${dto.eventId}`;

    return this.insights.recordEngagementOnce({
      couponId,
      dedupeKey,
      eventType: dto.eventType,
      occurredAt: new Date(),
    });
  }

  async recordRedemption(
    id: string,
    dto: RecordCouponRedemptionDto,
    actor: RedemptionActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ recorded: boolean }> {
    const couponId = requireObjectId(id, 'coupon id').toHexString();
    await this.requireCouponForAccess(couponId, access, 'write');
    const dedupeKey = `${couponId}:redemption:${dto.referenceId}`;

    const { recorded } = await this.insights.recordRedemptionOnce({
      couponId,
      dedupeKey,
      occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : new Date(),
      referenceId: dto.referenceId,
      recordedByAdminEmail: actor.adminEmail,
      recordedByAdminId: actor.adminId,
      userEmail: dto.userEmail,
      userId: dto.userId,
    });

    // Keep the operational coupon counter at least as high as the auditable
    // event count. The port keeps any legacy quantity_used baseline that
    // predates coupon_activities instead of silently reducing it. This runs on
    // a retry too (`recorded: false`), so a row saved by an earlier call that
    // failed before this step is counted exactly once, by its count.
    const trackedRedemptions = await this.insights.countActivities(
      couponId,
      'redemption',
    );
    await this.insights.raiseQuantityUsed(couponId, trackedRedemptions);

    return { recorded };
  }

  async getInsights(
    id: string,
    query: CouponInsightsQueryDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const couponId = requireObjectId(id, 'coupon id').toHexString();
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
    const coupon = await this.insights.findCouponForInsights(couponId);

    if (!coupon) {
      throw new NotFoundException('Coupon not found.');
    }
    this.assertOfferAccess(coupon.offer_id, access, 'read');

    const [detailViews, codeCopies, redemptionTotal, redemptionRows] =
      await Promise.all([
        this.insights.countActivities(couponId, 'view'),
        this.insights.countActivities(couponId, 'copy'),
        this.insights.countActivities(couponId, 'redemption'),
        this.insights.listRedemptions(couponId, {
          skip: (page - 1) * limit,
          limit,
        }),
      ]);

    const legacyUsage = Number.isFinite(Number(coupon.quantity_used))
      ? Math.max(0, Number(coupon.quantity_used))
      : 0;
    const usageAmount = Math.max(legacyUsage, redemptionTotal);
    const copyRate =
      detailViews > 0
        ? Number(((codeCopies / detailViews) * 100).toFixed(1))
        : 0;

    return {
      coupon: {
        code: coupon.code ?? '',
        discount: coupon.discount ?? 0,
        id: String(coupon._id),
        name: coupon.name,
        offerName: offerNameOf(coupon.offer_id),
      },
      metrics: {
        codeCopies,
        copyRate,
        detailViews,
        usageAmount,
        usageUnit: 'redemptions' as const,
      },
      redemptions: {
        data: redemptionRows.map((row) => ({
          id: String(row._id),
          referenceId: row.reference_id ?? '',
          status: 'redeemed' as const,
          usedAt: new Date(row.occurred_at).toISOString(),
        })),
        limit,
        page,
        total: redemptionTotal,
        totalPages:
          redemptionTotal > 0 ? Math.ceil(redemptionTotal / limit) : 0,
      },
    };
  }

  private async requireCoupon(couponId: string): Promise<void> {
    const exists = await this.insights.couponExists(couponId);
    if (!exists) throw new NotFoundException('Coupon not found.');
  }

  private async requireCouponForAccess(
    couponId: string,
    access: AdminGeoAccess,
    mode: 'read' | 'write',
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) {
      await this.requireCoupon(couponId);
      return;
    }
    const coupon = await this.insights.findCouponOfferScope(couponId);
    if (!coupon) throw new NotFoundException('Coupon not found.');
    this.assertOfferAccess(coupon.offer_id, access, mode);
  }

  /**
   * The coupon's offer, as the port joined it: the offer, `null` when the coupon
   * names an offer that is not stored (or stores `null`), and nothing when it
   * names none. Head office reads any coupon; every other admin needs an offer
   * their countries cover.
   */
  private assertOfferAccess(
    offer: OfferCountries | null | undefined,
    access: AdminGeoAccess,
    mode: 'read' | 'write',
  ): void {
    if (isHqCountrySet(access.countrySet)) return;
    if (!offer) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const tokens = tokensFromOffer(offer);
    if (mode === 'write') {
      assertOfferWritable(tokens, access);
      return;
    }
    assertOfferReadable(tokens, access.countrySet);
  }
}
