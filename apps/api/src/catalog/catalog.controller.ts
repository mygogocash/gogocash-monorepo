import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { Roles } from '../admin/roles.decorator';
import { RequirePermission } from '../admin/permissions.decorator';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { RateLimit } from '../auth/rate-limit.decorator';
import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import { TermsAccess } from '../legal-documents/terms-access.decorator';
import { CatalogMediaService } from './media.service';
import { CatalogService } from './catalog.service';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { HQ_ACCESS } from '../admin/scope/admin-geo-scope';
import { CommerceService } from './commerce.service';
import {
  CreateCatalogBannerDto,
  CreateCatalogProductDto,
  CreateCheckoutSessionDto,
  CreateMediaUploadDto,
  ListCatalogDto,
  UpdateCatalogBannerDto,
  UpdateCatalogProductDto,
  UpdateOrderStatusDto,
  UpdateShopDto,
  UpsertCartItemDto,
} from './dto/catalog.dto';
import { ConsumesRawBody } from '../common/consumes-raw-body.decorator';

type RequestUser = {
  userId?: string;
  uid?: string;
  sub?: string;
  email?: string;
};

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

  @Post('media/uploads')
  @Roles('approver')
  @RequirePermission('catalog:manage')
  createMediaUpload(@Body() dto: CreateMediaUploadDto) {
    return this.mediaService.createSignedUpload(dto);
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
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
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
    return this.commerceService.updateOrderStatus(
      id,
      dto,
      await this.resolveAccess(req),
    );
  }
}

@ApiTags('Commerce Payments')
@Controller('commerce/payments')
export class CommercePaymentsController {
  constructor(private readonly commerceService: CommerceService) {}

  @ConsumesRawBody()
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
