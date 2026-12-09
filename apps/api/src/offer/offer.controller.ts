import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
  UnauthorizedException,
} from '@nestjs/common';
import { OfferService } from './offer.service';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiSecurity,
} from '@nestjs/swagger';
import { Request } from 'express';
import { CreateAdminOfferDto } from './dto/create-admin-offer.dto';
import {
  GetMissingOrderDto,
  GetMyOfferDto,
  SaveMissingOrderDto,
} from './dto/create-offer.dto';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { AdminMcpRead } from 'src/admin/admin-mcp-write';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Roles } from 'src/admin/roles.decorator';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { UpdateCouponDto } from './dto/update-offer.dto';

interface AuthenticatedUser {
  sub?: string;
  email?: string;
  [key: string]: unknown;
}

interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

import {
  FileFieldsInterceptor,
  FilesInterceptor,
} from '@nestjs/platform-express';
import { multerLimits } from 'src/common/multer-limits';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';
import {
  MISSING_ORDER_EVIDENCE_MAX_FILES,
  resolveMissingOrderEvidenceMaxBytes,
} from './missing-order-evidence.constraints';
import { resolveDeploymentProof } from './deployment-proof';
import { resolveIsolationAttestation } from './isolation-attestation';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';

/**
 * Public browse paging bounds.
 *
 * `findAll` passed `limit`/`page` straight to `.limit()`/`.skip()`, so
 * `?limit=100000` returned the whole catalogue in one response and
 * `?page=1e9` became an unindexed skip. `Number()` also let `limit=abc`
 * reach Mongo as NaN and `page=-3` as a negative skip.
 *
 * Clamped HERE, not in `offerService.findAll`: `findAllAdmin` shares that
 * service method and the admin console legitimately requests `limit: 300`
 * (QuestTable) and `200` (pending review). The largest legitimate PUBLIC
 * request is 80 (CATEGORY_OFFER_BROWSE_LIMIT), so 100 leaves headroom.
 */
const OFFER_PUBLIC_MAX_LIMIT = 100;
const OFFER_PUBLIC_DEFAULT_LIMIT = 10;
const OFFER_PUBLIC_MAX_PAGE = 1000;

/**
 * Admin list (`GET /offer/admin`) page-size ceiling. The console's largest
 * request is 300 (QuestTable brand list; pending review asks for 200), so 500
 * leaves headroom. Clamped rather than rejected, like the public list, so a
 * future larger console request is truncated instead of failing outright.
 */
const OFFER_ADMIN_MAX_LIMIT = 500;
const OFFER_ADMIN_DEFAULT_LIMIT = 10;
const OFFER_ADMIN_MAX_PAGE = 10_000;

/** Clamp to [1, max], mapping NaN/0/negative to `fallback`. */
function clampPositiveInt(raw: unknown, fallback: number, max: number): number {
  const parsed = Math.floor(Number(raw));
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

/**
 * #4361: how the admin category list reads `search`, shared by the list and
 * its summary so the rows and the counts read the same text. Never trimmed,
 * as the list has never trimmed it.
 */
function adminCategorySearch(request: Request): string {
  return request.query.search ? request.query.search?.toString() : '';
}

@Controller('offer')
@TermsAccess('current_required')
export class OfferController {
  constructor(
    private readonly offerService: OfferService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get('deployment-proof')
  getDeploymentProof() {
    return resolveDeploymentProof();
  }

  @Get('isolation-attestation')
  getIsolationAttestation() {
    return resolveIsolationAttestation();
  }

  @Get('extra-point')
  getOfferExtraPoint() {
    return this.offerService.getOfferExtraPoint();
  }

  @Get('banner-home')
  getBannerHome(@Query('country') country?: string) {
    return this.offerService.getBannerHome(country);
  }

  @Get('banner-all-brand-page')
  getAllBrandBanner() {
    return this.offerService.getAllBrandBanner();
  }

  @Get('banner-specific-page/:target')
  getSpecificPageBanner(
    @Param('target') target: string,
    @Query('country') country?: string,
  ) {
    return this.offerService.getSpecificPageBanner(target, country);
  }

  @Get('top-brands')
  getTopBrands(@Query('country') country?: string) {
    // Public home "top brands" — admin-curated via PUT /admin/top-brands.
    // ?country selects the market curation; absent → TH (M0.5).
    return this.offerService.getDisplayTopBrands(country);
  }

  @Get('landing-rails')
  getLandingRails(@Query('country') country?: string) {
    // Public home curated rails — admin-managed via PUT /admin/landing-rails.
    // ?country selects the market rail set; absent → TH (M0.5).
    return this.offerService.getDisplayLandingRails(country);
  }

  @UseInterceptors(
    // prod-readiness F11: cap multipart body size at the multer layer (Multer
    // buffers each field into memory before validation runs).
    FileFieldsInterceptor(
      [
        { name: 'logo_desktop', maxCount: 1 },
        { name: 'logo_mobile', maxCount: 1 },
        { name: 'banner', maxCount: 1 },
        { name: 'logo_circle', maxCount: 1 },
        { name: 'banner_mobile', maxCount: 1 },
      ],
      { limits: multerLimits({ fileSize: resolveMaxUploadBytes() }) },
    ),
  )
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('brands:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post()
  createOffer(
    @Body() body: CreateAdminOfferDto,
    @UploadedFiles()
    files: {
      banner_mobile?: Express.Multer.File[];
      logo_desktop?: Express.Multer.File[];
      logo_mobile?: Express.Multer.File[];
      banner?: Express.Multer.File[];
      logo_circle?: Express.Multer.File[];
    } = {},
    @Req() req: Request,
  ) {
    return this.adminScope
      .resolveFromRequest(req ?? {})
      .then((access) =>
        this.offerService.createAdminOffer(body, files, access),
      );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get('get-coupon')
  async getCoupon(
    @Req() request: Request,
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Query('search') search: string,
  ) {
    // const user = request['user'] as any;
    // const id = user?.sub;
    return this.adminScope
      .resolveFromRequest(request ?? {})
      .then((access) =>
        this.offerService.getCoupon(page, limit, search, access),
      );
  }

  @Get('get-coupon-id/:offerId')
  async getCouponId(
    @Req() request: Request,
    @Param('offerId') offerId: string,
  ) {
    // const user = request['user'] as any;
    // const id = user?.sub;
    return this.offerService.getCouponId(offerId);
  }

  /**
   * Every live brand coupon, for the customer browse screen (#2611).
   *
   * Unauthenticated on purpose, and with no `@TermsAccess` override, so it
   * matches `get-coupon-id/:offerId` above exactly — the two coupon reads
   * should not differ in who may reach them. Do not confuse this with
   * `get-coupon`, which is the ADMIN list and is guarded accordingly.
   */
  @Get('public-coupons')
  async getPublicCoupons() {
    return this.offerService.getPublicCoupons();
  }

  // Editing a coupon must not be cheaper than deleting one: archiveCoupon
  // (DELETE /offer/coupons/:id) below already requires approver.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('coupon:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: UpdateCouponDto })
  @Post('update-coupon')
  async updateCoupon(@Req() request: Request, @Body() body: UpdateCouponDto) {
    // #3960: the save records who saved it in the same transaction, so a
    // session with no admin identity gets 401 before anything is read.
    const actor = requireAdminActor(request ?? {});
    return this.adminScope
      .resolveFromRequest(request ?? {})
      .then((access) => this.offerService.updateCoupon(body, access, actor));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('coupon:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Delete('coupons/:id')
  async archiveCoupon(@Req() request: Request, @Param('id') id: string) {
    const user = request['user'] as
      { email?: string; sub?: string } | undefined;
    if (!user?.sub) {
      throw new UnauthorizedException(
        'Authenticated admin identity is required to delete a coupon.',
      );
    }

    return this.adminScope.resolveFromRequest(request ?? {}).then((access) =>
      this.offerService.archiveCoupon(
        id,
        {
          adminEmail: user.email,
          adminId: user.sub,
        },
        access,
      ),
    );
  }

  @Get()
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number for pagination',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Number of items per page',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Search offer name',
  })
  @ApiQuery({
    name: 'category',
    required: false,
    type: String,
    description: 'Category offer',
  })
  @ApiQuery({
    name: 'country',
    required: false,
    type: String,
    description: 'Country offer',
  })
  findAll(@Req() request: Request) {
    const page = clampPositiveInt(request.query.page, 1, OFFER_PUBLIC_MAX_PAGE);
    const limit = clampPositiveInt(
      request.query.limit,
      OFFER_PUBLIC_DEFAULT_LIMIT,
      OFFER_PUBLIC_MAX_LIMIT,
    );
    const search = request.query.search ? request.query.search?.toString() : '';
    const country = request.query.country
      ? request.query.country?.toString()
      : '';
    const category = request.query.category
      ? request.query.category?.toString()
      : '';

    return this.offerService.findAll(page, limit, search, category, country);
  }

  @Get('extra')
  findAllExtra() {
    return this.offerService.findAllExtra();
  }

  @Get('search/featured')
  getFeaturedSearchTerms() {
    return this.offerService.getFeaturedSearchTerms();
  }

  /**
   * #1093 — brand options for the Missing Conversions claim form: EVERY brand,
   * live or not, because a claim is filed against a past purchase and the brand
   * may have gone offline since. Public browse (`GET /offer`) must keep hiding
   * non-live offers, so this is its own route with a name-only projection.
   *
   * Declared above `@Get(':id')`: Nest matches routes in declaration order, and
   * the id route would otherwise swallow this path.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('claim-brands')
  @ApiQuery({
    name: 'country',
    required: false,
    type: String,
    description: 'Country filter, same semantics as the browse list',
  })
  listClaimBrandOptions(@Req() request: Request) {
    const country = request.query.country
      ? request.query.country.toString()
      : '';
    return this.offerService.listClaimBrandOptions(country);
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard)
  @Roles('viewer')
  @AdminMcpRead()
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('admin')
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number for pagination',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Number of items per page',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Search offer name',
  })
  @ApiQuery({
    name: 'category',
    required: false,
    type: String,
    description: 'Category offer',
  })
  @ApiQuery({
    name: 'country',
    required: false,
    type: String,
    description: 'Country offer',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['pending_review', 'approved', 'rejected'],
    description: 'Admin-only curation status filter.',
  })
  @ApiQuery({
    name: 'source',
    required: false,
    enum: ['involve', 'optimise', 'manual', 'accesstrade', 'impact'],
    description: 'Admin-only affiliate network filter.',
  })
  @ApiQuery({
    name: 'market',
    required: false,
    enum: ['TH', 'VN', 'PH', 'LA'],
    description:
      'Admin-only launch-market scope. An unsupported value is ignored (the full list is returned) rather than rejected.',
  })
  findAllAdmin(@Req() request: Request) {
    const page = clampPositiveInt(request.query.page, 1, OFFER_ADMIN_MAX_PAGE);
    const limit = clampPositiveInt(
      request.query.limit,
      OFFER_ADMIN_DEFAULT_LIMIT,
      OFFER_ADMIN_MAX_LIMIT,
    );
    const search = request.query.search ? request.query.search?.toString() : '';
    const category = request.query.category
      ? request.query.category?.toString()
      : '';
    const country = request.query.country
      ? request.query.country?.toString()
      : '';
    const status = request.query.status
      ? request.query.status?.toString()
      : undefined;
    const source = request.query.source
      ? request.query.source?.toString()
      : undefined;
    // #1890 — shared admin launch-market scope. Distinct from `country` above:
    // `country` is the free-form catalogue country browse the customer app also
    // uses, `market` is the operator's TH/VN/PH/LA console scope.
    const market = request.query.market
      ? request.query.market?.toString()
      : undefined;

    return this.adminScope.resolveFromRequest(request).then((access) =>
      this.offerService.findAll(page, limit, search, category, country, true, {
        status,
        source,
        market,
        countrySet: access.countrySet,
      }),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard)
  @Roles('viewer')
  @AdminMcpRead()
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('admin/:id')
  findOneAdmin(@Param('id') id: string, @Req() req: Request) {
    return this.adminScope
      .resolveFromRequest(req ?? {})
      .then((access) => this.offerService.findOneAdmin(id, access));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin', 'approver')
  @RequirePermission('brands:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Delete(':id')
  removeOffer(@Param('id') id: string, @Req() req: Request) {
    return this.adminScope
      .resolveFromRequest(req ?? {})
      .then((access) =>
        this.offerService.removeOffer(id, access, requireAdminActor(req)),
      );
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.offerService.findOne(id);
  }

  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Search Category name',
  })
  @ApiOperation({
    summary:
      'Public: active categories as { _id, name, icon_key?, image? } only.',
  })
  @Get('get-category/list')
  getCategoryList(@Req() request: Request) {
    const search = request.query.search ? request.query.search?.toString() : '';
    return this.offerService.getCategoryList(search);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @AdminMcpRead()
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Search Category name',
  })
  @ApiOperation({
    summary:
      'Admin: active categories with revision, lifecycle and banner for editing.',
  })
  @Get('admin/category/list')
  getAdminCategoryList(@Req() request: Request) {
    return this.offerService.getAdminCategoryList(adminCategorySearch(request));
  }

  /**
   * #4361 (BE-02, pages 33 and 38): per category the list above shows for the
   * same search, its live brands and the live brands on its terms. It has the
   * list's guards exactly (viewer, readable through the admin MCP, no
   * permission, no rate limit) and the list's reading of `search`; every other
   * query key is ignored, as on the list. Categories are global, like the
   * list, so no country scope is read. No read row: the list writes none, and
   * no member data is counted.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @AdminMcpRead()
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Search Category name',
  })
  @ApiOperation({
    summary:
      'Admin: per listed category, its live brands and the live brands on its terms.',
  })
  @Get('admin/category/list/summary')
  getAdminCategoryListSummary(@Req() request: Request) {
    return this.offerService.getAdminCategoryListSummary(
      adminCategorySearch(request),
    );
  }

  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number for pagination',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Number of items per page',
  })
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('my-offers')
  myOffers(@Req() request: AuthenticatedRequest, @Body() body: GetMyOfferDto) {
    const id = request.user?.sub ?? '';
    return this.offerService.findMyOffer(id, body);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('favorite/:offerId')
  async favoriteOffer(
    @Req() request: AuthenticatedRequest,
    @Param('offerId') offerId: string,
  ) {
    const id = request.user?.sub ?? '';
    return this.offerService.favoriteOfferByUser(id, offerId);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get('favorite/:page/:limit')
  async getFavoriteOffer(
    @Req() request: AuthenticatedRequest,
    @Param('page') page: number,
    @Param('limit') limit: number,
  ) {
    const id = request.user?.sub ?? '';
    return this.offerService.getFavoriteOfferByUser(id, page, limit);
  }

  // prod-readiness F11 / #1861: cap BOTH the file count and the per-file body
  // size at the multer layer. Multer buffers each field into memory before any
  // guard-passed handler or service code runs, so without these an
  // authenticated caller (10 req/min below) could stream unbounded bytes into
  // API heap and only then be told evidence upload is unavailable. The count
  // and byte ceilings are the shared contract values, not route-local numbers —
  // see missing-order-evidence.constraints.ts.
  @UseInterceptors(
    FilesInterceptor('documents', MISSING_ORDER_EVIDENCE_MAX_FILES, {
      limits: multerLimits({ fileSize: resolveMissingOrderEvidenceMaxBytes() }),
    }),
  )
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('saveMissingOrder')
  async saveMissingOrder(
    @Req() request: AuthenticatedRequest,
    @Body() body: SaveMissingOrderDto,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    const id = request.user?.sub ?? '';
    return this.offerService.saveMissingOrder(id, body, files);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('missing-order')
  @ApiBody({ type: GetMissingOrderDto })
  async getMissingOrder(
    @Req() request: AuthenticatedRequest,
    @Body() body: GetMissingOrderDto,
  ) {
    const id = request.user?.sub ?? '';
    const { page, limit, search, status, dateFrom, dateTo } = body;
    // The id comes from the verified token, never the body — filters narrow a member's own
    // claims, they can never reach someone else's.
    return this.offerService.getMissingOrder(page, limit, search, id, {
      status,
      dateFrom,
      dateTo,
    });
  }
}
