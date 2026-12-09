import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  Req,
  Optional,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { InvolveService } from './involve.service';
import { ConversionIngestService } from './conversion-ingest.service';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { requireGlobalSettingWrite } from 'src/admin/scope/global-setting-write';
import { InvolvePostbackTokenGuard } from './involve-postback-token.guard';
import { sanitizePostbackQuery } from './involve-postback.mapper';
import {
  ActivateManualOfferDto,
  // ConversionData,
  CreateAffiliateAiDto,
  CreateAffiliateDto,
  ImportInvolveOfferDto,
  RegisterXtraClickDto,
  RequestGetConversion,
} from './dto/create-involve.dto';
import { UpdateInvolveDto } from './dto/update-involve.dto';
import {
  ApiBearerAuth,
  ApiBody,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminWriteOperation,
  AuthAdminGuard,
} from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { Roles } from 'src/admin/roles.decorator';
import { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { ApiKeyGuard } from 'src/common/api-key.guard';
import { activationDetailProperties } from '@gogocash/analytics-schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { extractAnalyticsContext } from 'src/analytics/analytics-context';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  TrackingTapContext,
  TrackingTapService,
} from 'src/tracking-tap/tracking-tap.service';
import { readTapClient } from 'src/tracking-tap/tap-client';

/**
 * Product-safe mint budget: twenty attempts per authenticated member/minute
 * plus a 100/min client ceiling. The second dimension keeps direct-origin and
 * multi-account abuse bounded even when the edge-auth header is unavailable,
 * while one shared `edge-unverified` bucket no longer starves unrelated users.
 *
 * Raised 10 -> 20 (#1243): a fail-closed mint hard-blocks the click-out behind
 * the "Cashback tracking unavailable" wall, so a legit member re-tapping a slow
 * merchant (each timeout/network retry is a fresh mint attempt, #1251) could
 * self-inflict a 429 and lose attribution. Cost-safe: same-destination re-mints
 * coalesce on the destination cache before any paid `/deeplink/generate` call
 * (see InvolveService.createAffiliateForUser), so the wider per-member cap costs
 * no extra provider uniques against the 1,000/30-day cap. The 100/min client
 * ceiling is unchanged, so the abuse bound holds. If the guard's new `bucket`
 * field (RateLimitGuard) shows the 429s land on `client-fallback` rather than
 * `principal`, the principal is going missing on this route and THAT is the fix,
 * not a further widen.
 */
export const CREATE_AFFILIATE_RATE_LIMIT = {
  key: 'affiliate:tracking-link',
  windowMs: 60_000,
  max: 20,
  authenticatedPrincipal: { maxPerClient: 100 },
} as const;

/**
 * Postback budget. Deliberately generous: this route is the vendor's
 * server-to-server conversion feed, the guard keys per source IP, and Involve
 * posts from a small IP set — a tight cap would silently drop real
 * conversions. It exists to bound abuse of a leaked token, not to shape
 * normal traffic. Tighten only after observing the real peak (see the
 * `rate-limit hit` warn log emitted by RateLimitGuard).
 *
 * COUPLED TO AN UNINDEXED SCAN — tune the two together. Every request here
 * runs `ConversionIngestService.hasIssuedMint`, which is a full collection
 * scan of `deeplinks` (the only candidate index is partial on
 * `destination_hash` and cannot serve the `source: { $exists: false }` branch
 * — see the comment on that method). So this ceiling is simultaneously a
 * ~600-collection-scans/min/IP ceiling on the money ingest path, which is what
 * makes a leaked postback token a database-amplification lever as well as a
 * forged-attribution one. Whoever adds the follow-up `(user_id, offer_id)`
 * index should revisit this number; whoever changes this number should check
 * whether that index has landed.
 */
export const POSTBACK_RATE_LIMIT = {
  windowMs: 60_000,
  max: 600,
} as const;

/**
 * `create-affiliate-ai` reaches the same private `createAffiliateForUser`
 * mint as `/involve/create-affiliate`, `/gototrack/activate`, and
 * `/agent/v1/gototrack/activate-cashback`. This route carried only
 * ApiKeyGuard, making it a fourth, uncapped front door to the same paid
 * external Involve call. Match the sibling per-route budget.
 *
 * PER-ROUTE, NOT SHARED — read this before sizing provider spend. Importing or
 * matching a budget value does NOT share a bucket: RateLimitGuard keys on
 * `opts.key || req.route.path`, and neither this constant nor
 * CREATE_AFFILIATE_RATE_LIMIT sets `key`. So the two Involve routes get
 * independent 10/min buckets per edge IP — a combined ceiling of 20/min here,
 * and 30/min across all four routes reaching the mint once the gototrack pair
 * (which DO share one bucket via `key: 'gototrack:activate-mint'`, see
 * gototrack/gototrack-rate-limit.ts) is counted.
 *
 * That separation is deliberate: `create-affiliate-ai` is a server-to-server
 * caller behind a shared API key, so it arrives from one or few IPs. Sharing a
 * bucket with user traffic would let either side starve the other. If you ever
 * do want one combined ceiling, give both constants the same explicit `key`.
 */
export const CREATE_AFFILIATE_AI_RATE_LIMIT = {
  windowMs: 60_000,
  max: 10,
} as const;

/**
 * Xtra click-registration budget. Generous on purpose and NOT shared with any
 * mint bucket: this route is a single local upsert with no provider call, and a
 * member browsing an Xtra directory legitimately fires it once per shop they
 * open. Sizing it like the paid mint (10/min) would make ordinary browsing fail
 * to register clicks, which silently costs the member their cashback — the exact
 * failure this route exists to prevent.
 *
 * Still bounded, because each call writes to `deeplinks`, the collection the
 * postback path already collection-scans (see
 * `ConversionIngestService.hasIssuedMint`).
 */
export const XTRA_CLICK_RATE_LIMIT = {
  windowMs: 60_000,
  max: 60,
} as const;

@ApiTags('Involve')
@Controller('involve')
@TermsAccess('current_required')
export class InvolveController {
  constructor(
    private readonly involveService: InvolveService,
    private readonly analytics: AnalyticsService,
    private readonly conversionIngestService: ConversionIngestService,
    // #2873 — optional so a missing wire degrades to "not recorded", never to
    // a failed click-out. Recording is fire-and-forget after the outcome.
    @Optional() private readonly trackingTaps?: TrackingTapService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /**
   * Record this tap's outcome; returns the same settlement as `work`. #3109 —
   * a successful result's `deeplink` also carries this tap's ID in `aff_sub3`
   * when the tap ID slot is on (tap-id.ts); every other field is unchanged.
   */
  private async recordTap<T>(
    context: TrackingTapContext,
    work: Promise<T>,
  ): Promise<T> {
    const taps = this.trackingTaps;
    if (!taps) return work;
    const tap: TrackingTapContext = { ...context, tapId: new Types.ObjectId() };
    const value = await taps.observe(tap, work);
    return typeof taps.stampResult === 'function'
      ? taps.stampResult(tap, value)
      : value;
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @ApiResponse({ status: 201, description: 'User login successfully' })
  // This GET pages the provider feed and persists commercial offer fields.
  // Preserve the legacy URL, but authorize it as the superadmin sync it is.
  @Roles('superadmin')
  @AdminWriteOperation()
  @Get()
  async findAll(@Req() req?: Request) {
    await requireGlobalSettingWrite(this.adminScope, req);
    return this.involveService.findAll();
  }

  // #2885 — import ONE Involve-approved brand as a review draft, so launching
  // a brand no longer waits for the monthly sync or a catalogue-wide resync.
  // Same tier as the full sync above; insert-only, never touches other brands.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ImportInvolveOfferDto })
  @Roles('superadmin')
  @AdminWriteOperation()
  @Post('import-offer')
  async importOffer(@Body() dto: ImportInvolveOfferDto, @Req() req?: Request) {
    await requireGlobalSettingWrite(this.adminScope, req);
    return this.involveService.importOfferFromFeed(dto.offer_id);
  }

  // V-5/stubs: admin-only. Per-method guards (this controller has no class-level
  // guard), so each previously-open route must be locked individually.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @Get('checkOfferDuplicate')
  checkOfferDuplicate() {
    return this.involveService.checkOfferDuplicate();
  }

  // Involve Asia server-to-server GET postback (real-time conversion notifications).
  // Guarded by INVOLVE_POSTBACK_SECRET query token; always returns 200 OK for valid
  // auth so Involve does not disable the URL after repeated 4xx/5xx responses.
  @UseGuards(InvolvePostbackTokenGuard, RateLimitGuard)
  @RateLimit(POSTBACK_RATE_LIMIT)
  @Get('postback')
  async handlePostback(@Req() req: Request): Promise<string> {
    await this.conversionIngestService.upsertFromPostback(
      sanitizePostbackQuery(req.query as Record<string, unknown>),
    );
    return 'OK';
  }

  // Affiliate records drive commission attribution, so editing or deleting one
  // is a money-config change — the same tier BrandController already requires
  // of its affiliate integration routes.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() updateInvolveDto: UpdateInvolveDto,
    @Req() req?: Request,
  ) {
    await requireGlobalSettingWrite(this.adminScope, req);
    return this.involveService.update(+id, updateInvolveDto);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req?: Request) {
    await requireGlobalSettingWrite(this.adminScope, req);
    return this.involveService.remove(+id);
  }

  // Authentication must run first so unauthenticated traffic never consumes
  // mint-handler capacity or reaches the external affiliate provider.
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(CREATE_AFFILIATE_RATE_LIMIT)
  @ApiBody({ type: CreateAffiliateDto })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @ApiResponse({ status: 201, description: 'User login successfully' })
  @Post('create-affiliate')
  createAffiliate(
    @Body() createInvolveDto: CreateAffiliateDto,
    @Req() req: Request,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    const analyticsContext = extractAnalyticsContext(req, {
      userId: id,
    });

    return this.recordTap(
      {
        flow: 'involve_create_affiliate',
        partner: 'involve',
        userId: id,
        offerId: Number(createInvolveDto.offer_id),
        merchantId: Number(createInvolveDto.merchant_id),
        client: readTapClient(req),
      },
      // #2835: refuse what the member mint refuses before anything is minted.
      // Inside the tap's work, so a refusal is recorded like any failed mint.
      this.involveService
        .checkLegacyMintDestination(createInvolveDto)
        .then(() => this.involveService.createAffiliate(createInvolveDto, id)),
    ).then(async (deeplink) => {
      await this.analytics.capture(
        'affiliate_deeplink_generated',
        analyticsContext,
        {
          offer_id: createInvolveDto.offer_id,
          merchant_id: createInvolveDto.merchant_id,
          source_flow: 'web_app',
          ...activationDetailProperties({
            inventoryKind: 'offer',
            destinationUrl: createInvolveDto.deeplink,
          }),
        },
      );

      return deeplink;
    });
  }

  /**
   * Record an Involve Xtra click-out. See `InvolveService.registerXtraClick` for
   * why this exists: the Xtra flow never mints, so without this row the postback
   * attribution gate quarantines legitimate Xtra purchases as forgeries.
   *
   * Auth runs before the limiter so unauthenticated traffic can never consume a
   * member's click budget. The owner is `req.user.sub` from the verified token —
   * never the body.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(XTRA_CLICK_RATE_LIMIT)
  @ApiBody({ type: RegisterXtraClickDto })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiResponse({ status: 201, description: 'Xtra click recorded' })
  @Post('xtra-click')
  async registerXtraClick(
    @Body() dto: RegisterXtraClickDto,
    @Req() req: Request,
  ): Promise<{ deeplink: string }> {
    const user = req['user'] as { sub?: string } | undefined;
    // `sub` is present because FirebaseAuthGuard already rejected anything
    // without a verified token; the cast records that invariant rather than
    // asserting past a real case. Should it ever be absent, the service's
    // `requireObjectId` fails closed with a 400 rather than writing a row.
    // `offer_id` needs no `+`: @IsInt on the DTO plus the global ValidationPipe
    // (main.ts) means it arrives as a number or never reaches this handler.
    const analyticsContext = extractAnalyticsContext(req, {
      userId: user?.sub,
    });
    const result = await this.recordTap(
      {
        flow: 'involve_xtra_click',
        partner: 'involve',
        userId: user?.sub,
        offerId: dto.offer_id,
        shopId: dto.shop_id,
        client: readTapClient(req),
      },
      this.involveService.registerXtraClick(
        user?.sub as string,
        dto.offer_id,
        dto.shop_id,
      ),
    );
    try {
      await this.analytics.capture(
        'affiliate_deeplink_generated',
        analyticsContext,
        {
          offer_id: dto.offer_id,
          merchant_id: result.merchantId,
          source_flow: 'xtra_click',
          ...activationDetailProperties({
            inventoryKind: 'xtra_shop',
            brandName: result.brandName,
            shopId: dto.shop_id,
            shopName: result.shopName,
          }),
        },
      );
    } catch {
      // Attribution already wrote. Telemetry must not fail a paid click-out.
    }
    return { deeplink: result.deeplink };
  }

  /**
   * Admin-created offers already contain a publisher tracking link, but their
   * catalogue ids are synthetic and must never reach `/deeplink/generate`.
   * The service decorates the stored link with the authenticated member plus a
   * durable activation receipt used by postback attribution.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(XTRA_CLICK_RATE_LIMIT)
  @ApiBody({ type: ActivateManualOfferDto })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiResponse({ status: 201, description: 'Manual offer click activated' })
  @Post('manual-click')
  activateManualOffer(
    @Body() dto: ActivateManualOfferDto,
    @Req() req: Request,
  ): Promise<{ activationEventId: string; deeplink: string }> {
    const user = req['user'] as { sub?: string } | undefined;
    return this.recordTap(
      {
        flow: 'involve_manual_click',
        partner: 'manual',
        userId: user?.sub,
        offerId: dto.offer_id,
        client: readTapClient(req),
      },
      this.involveService.activateManualOffer(
        user?.sub as string,
        dto.offer_id,
      ),
    );
  }

  // V-5: was fully open — minted Involve affiliate deeplinks for any email
  // (email enumeration + affiliate-API cost abuse). This is an external/AI
  // integration endpoint, so it's guarded by a shared API key (x-api-key header
  // vs INVOLVE_AI_API_KEY), fail-closed when the secret is unset. The key check
  // must run before the rate limiter so an unauthenticated caller never
  // consumes the shared per-IP mint budget.
  @UseGuards(ApiKeyGuard, RateLimitGuard)
  @RateLimit(CREATE_AFFILIATE_AI_RATE_LIMIT)
  @Post('create-affiliate-ai/:email')
  createAffiliateAi(
    @Body() createInvolveDto: CreateAffiliateAiDto,
    @Param('email') email: string,
    @Req() req?: Request,
  ) {
    // No member id: this API-key caller names a member by email, and the tap
    // record must not hold an email (PDPA).
    return this.recordTap(
      {
        flow: 'involve_create_affiliate_ai',
        partner: 'involve',
        offerId: Number(createInvolveDto.offer_id),
        merchantId: Number(createInvolveDto.merchant_id),
        client: readTapClient(req),
      },
      this.involveService.createAffiliateAi(createInvolveDto, email),
    );
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiBody({ type: RequestGetConversion })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @ApiResponse({ status: 201, description: 'User login successfully' })
  @Post('conversion/:offer_id')
  async getConversion(
    @Param('offer_id') offer_id: string,
    @Body() body: RequestGetConversion,
    @Req() req: Request,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.involveService.getConversion(offer_id, body, id);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiBody({ type: RequestGetConversion })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @ApiResponse({ status: 201, description: 'User login successfully' })
  @Post('conversion-all')
  async getConversionAll(
    @Body() body: RequestGetConversion,
    @Req() req: Request,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.involveService.getConversationAllPage(body, id);
  }
}
