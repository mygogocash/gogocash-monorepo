import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { Roles } from '../admin/roles.decorator';
import { RequirePermission } from '../admin/permissions.decorator';
import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AdminRoleService } from '../admin/roles/admin-role.service';
import { permissionsForAdminRole } from '../admin/roles/built-in-admin-roles';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { RateLimit } from '../auth/rate-limit.decorator';
import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import { TermsAccess } from '../legal-documents/terms-access.decorator';
import { multerLimits } from 'src/common/multer-limits';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';
import { CatalogMediaService } from './media.service';
import { CatalogService } from './catalog.service';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { HQ_ACCESS } from '../admin/scope/admin-geo-scope';
import { CommerceService } from './commerce.service';
import {
  CreateCatalogBannerDto,
  CreateCatalogProductDto,
  CreateCheckoutSessionDto,
  ListCatalogDto,
  ShopSlugCheckQueryDto,
  UpdateCatalogBannerDto,
  UpdateCatalogProductDto,
  UpdateOrderStatusDto,
  UpdateShopDto,
  UpsertCartItemDto,
} from './dto/catalog.dto';

const CATALOG_UPLOAD_LIMITS = {
  limits: multerLimits({
    fileSize: Math.min(resolveMaxUploadBytes(), 5_242_880),
    files: 1,
  }),
};

type RequestUser = {
  userId?: string;
  uid?: string;
  sub?: string;
  email?: string;
  role?: string;
  permissions?: unknown;
};

const REFUND_PERMISSION = 'payments:refund';
const REFUND_FORBIDDEN =
  "You don't have permission to mark an order as refunded. Ask an administrator if you need access.";

function requestUserId(req: { user?: RequestUser }) {
  return req.user?.userId || req.user?.uid || req.user?.sub;
}

function requestActor(req: { user?: RequestUser }) {
  return { userId: requestUserId(req), email: req.user?.email };
}

@ApiTags('Catalog')
@Controller('catalog')
@UseGuards(RateLimitGuard)
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get('home')
  @RateLimit({ windowMs: 60_000, max: 120 })
  getHome(@Query() query: ListCatalogDto) {
    return this.catalogService.getHome(query);
  }

  @Get('shops')
  @RateLimit({ windowMs: 60_000, max: 120 })
  getShops(@Query() query: ListCatalogDto) {
    return this.catalogService.listPublishedShops(query);
  }

  @Get('products')
  @RateLimit({ windowMs: 60_000, max: 120 })
  getProducts(@Query() query: ListCatalogDto) {
    return this.catalogService.listPublishedProducts(query);
  }

  @Get('products/:slug')
  getProduct(@Param('slug') slug: string) {
    return this.catalogService.getPublishedProduct(slug);
  }
}

@ApiTags('Admin Catalog')
@Controller('admin/catalog')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('viewer')
@ApiBearerAuth()
@ApiSecurity('access-token')
export class AdminCatalogController {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly mediaService: CatalogMediaService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get('banners')
  listBanners(@Query() query: ListCatalogDto) {
    return this.catalogService.listAdminBanners(query);
  }

  /** #4255: as-you-type shop link name check (viewer+). */
  @Get('shops/slug-check')
  checkShopSlug(@Query() query: ShopSlugCheckQueryDto) {
    return this.catalogService.checkShopSlug(query.slug, query.brand_id);
  }

  @Post('banners')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  createBanner(
    @Body() dto: CreateCatalogBannerDto,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.catalogService.createBanner(dto, requestActor(req), access),
      );
  }

  @Put('banners/:id')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  updateBanner(
    @Param('id') id: string,
    @Body() dto: UpdateCatalogBannerDto,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.catalogService.updateBanner(id, dto, requestActor(req), access),
      );
  }

  @Delete('banners/:id')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  archiveBanner(@Param('id') id: string, @Req() req: { user?: RequestUser }) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.catalogService.archiveBanner(id, requestActor(req), access),
      );
  }

  @Get('brands')
  listBrands(
    @Query() query: ListCatalogDto,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) => this.catalogService.listAdminBrands(query, access));
  }

  @Get('shops')
  listShops(
    @Query() query: ListCatalogDto,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) => this.catalogService.listAdminShops(query, access));
  }

  @Put('shops/:brandId')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  updateShop(
    @Param('brandId') brandId: string,
    @Body() dto: UpdateShopDto,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.catalogService.updateShop(brandId, dto, requestActor(req), access),
      );
  }

  @Get('products')
  listProducts(
    @Query() query: ListCatalogDto,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) => this.catalogService.listAdminProducts(query, access));
  }

  @Post('products')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  createProduct(
    @Body() dto: CreateCatalogProductDto,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.catalogService.createProduct(dto, requestActor(req), access),
      );
  }

  @Put('products/:id')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  updateProduct(
    @Param('id') id: string,
    @Body() dto: UpdateCatalogProductDto,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.catalogService.updateProduct(id, dto, requestActor(req), access),
      );
  }

  @Delete('products/:id')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  archiveProduct(@Param('id') id: string, @Req() req: { user?: RequestUser }) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.catalogService.archiveProduct(id, requestActor(req), access),
      );
  }

  /**
   * #4255: store banner/product picture upload. Multipart `file` + optional
   * `folder` (banner|brand|shop|product), same R2 path other admin pages use.
   * The old signed-URL stub never landed bytes; nothing in-repo consumed it.
   *
   * #5862 P-L1: 10 a minute; head office and region leads only, like the
   * banner writes; PNG, JPEG or WebP bytes only (CatalogMediaService).
   */
  @Post('media/uploads')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @UseInterceptors(FileInterceptor('file', CATALOG_UPLOAD_LIMITS))
  createMediaUpload(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body('folder') folder: string | undefined,
    @Req() req: { user?: RequestUser },
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.mediaService.uploadCatalogMedia(file, folder, access),
      );
  }
}

@ApiTags('Commerce')
@Controller('commerce')
@UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
@TermsAccess('current_required')
@ApiBearerAuth()
export class CommerceController {
  constructor(private readonly commerceService: CommerceService) {}

  @Get('cart')
  getCart(@Req() req: { user?: RequestUser }) {
    return this.commerceService.getCart(requestUserId(req) || '');
  }

  @Put('cart/items')
  upsertCartItem(
    @Req() req: { user?: RequestUser },
    @Body() dto: UpsertCartItemDto,
  ) {
    return this.commerceService.upsertCartItem(requestUserId(req) || '', dto);
  }

  @Post('cart/items')
  postCartItem(
    @Req() req: { user?: RequestUser },
    @Body() dto: UpsertCartItemDto,
  ) {
    return this.commerceService.upsertCartItem(requestUserId(req) || '', dto);
  }

  @Delete('cart/items/:productId/:variantSku')
  removeCartItem(
    @Req() req: { user?: RequestUser },
    @Param('productId') productId: string,
    @Param('variantSku') variantSku: string,
  ) {
    return this.commerceService.removeCartItem(
      requestUserId(req) || '',
      productId,
      variantSku,
    );
  }

  @Post('checkout/session')
  @RateLimit({ windowMs: 60_000, max: 10 })
  createCheckoutSession(
    @Req() req: { user?: RequestUser },
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreateCheckoutSessionDto,
  ) {
    return this.commerceService.createCheckoutSession(
      requestUserId(req) || '',
      dto,
      idempotencyKey || dto.idempotency_key,
    );
  }

  @Get('orders')
  listOrders(@Req() req: { user?: RequestUser }) {
    return this.commerceService.listCustomerOrders(requestUserId(req) || '');
  }
}

@ApiTags('Admin Commerce')
@Controller('admin/commerce')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('viewer')
@ApiBearerAuth()
@ApiSecurity('access-token')
export class AdminCommerceController {
  constructor(
    private readonly commerceService: CommerceService,
    @Optional() private readonly adminScope?: AdminScopeService,
    @Optional() private readonly adminRoles?: AdminRoleService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  /**
   * #4255 / D6: Mark as refunded needs `payments:refund` in addition to the
   * route's `orders:manage` / approver floor (custom roles with only
   * orders:manage must not refund).
   */
  private async assertRefundPermission(req?: Request): Promise<void> {
    const user = (req as { user?: RequestUser } | undefined)?.user;
    const attached = Array.isArray(user?.permissions)
      ? user.permissions.filter(
          (entry): entry is string => typeof entry === 'string',
        )
      : [];
    const catalog = this.adminRoles
      ? await this.adminRoles.permissionsForRole(user?.role)
      : permissionsForAdminRole(user?.role);
    const holdsCatalog = catalog.includes(REFUND_PERMISSION);
    const holdsAttached =
      attached.length === 0 || attached.includes(REFUND_PERMISSION);
    if (holdsCatalog && holdsAttached) return;
    throw new ForbiddenException(REFUND_FORBIDDEN);
  }

  @Get('orders')
  async listOrders(
    @Query() query: { status?: string; limit?: number },
    @Req() req?: Request,
  ) {
    return this.commerceService.listAdminOrders(
      query,
      await this.resolveAccess(req),
    );
  }

  @Put('orders/:id/status')
  @Roles('approver')
  @RequirePermission('orders:manage')
  async updateOrderStatus(
    @Param('id') id: string,
    @Body() dto: UpdateOrderStatusDto,
    @Req() req?: Request,
  ) {
    if (dto.status === 'refunded') {
      await this.assertRefundPermission(req);
    }
    return this.commerceService.updateOrderStatus(
      id,
      dto,
      await this.resolveAccess(req),
      requireAdminActor(req),
    );
  }
}

@ApiTags('Commerce Payments')
@Controller('commerce/payments')
export class CommercePaymentsController {
  constructor(private readonly commerceService: CommerceService) {}

  @Post('stripe/webhook')
  handleStripeWebhook(
    @Req() req: { rawBody?: Buffer; body?: unknown },
    @Headers('stripe-signature') signature?: string,
  ) {
    return this.commerceService.handleWebhook(
      req.rawBody || req.body,
      signature,
    );
  }
}
