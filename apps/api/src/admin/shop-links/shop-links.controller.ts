import {
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { requireAdminActor } from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  ApplyXtraImportDto,
  CreateShopLinkDto,
  ListShopLinksQueryDto,
  PreviewXtraImportDto,
  ShopLinkProgrammesQueryDto,
  UpdateShopLinkDto,
} from './dto/shop-links.dto';
import { ShopLinksXtraImportService } from './shop-links-xtra-import.service';
import { ShopLinksService } from './shop-links.service';

/**
 * #2835 — admin Shops page: shops inside Shopee / Lazada.
 *
 * Reads are open to every admin viewer. Writes are superadmin only with no
 * catalog permission — the same bar as the brand page and the offer update —
 * because a shop link sets a customer cashback rate and picks the programme
 * whose tracking the order is attributed through.
 */
@ApiTags('Admin Shop Links')
@Controller('admin/shop-links')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class ShopLinksController {
  constructor(
    private readonly shopLinks: ShopLinksService,
    private readonly xtraImport: ShopLinksXtraImportService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('viewer')
  @Get('/')
  async list(@Query() query: ListShopLinksQueryDto, @Req() req?: Request) {
    return this.shopLinks.list(query, await this.resolveAccess(req));
  }

  // Declared before ':id' so `programmes` is never read as a shop id.
  @Roles('viewer')
  @Get('programmes')
  async programmes(
    @Query() query: ShopLinkProgrammesQueryDto,
    @Req() req?: Request,
  ) {
    return this.shopLinks.programmes(query, await this.resolveAccess(req));
  }

  /**
   * What an Xtra import would create, update and skip for one country.
   * Writes nothing. Superadmin, like every shop-link write, since the next
   * step is the write itself. Declared before ':id' routes.
   */
  @Roles('superadmin')
  @Post('xtra-import/preview')
  async previewXtraImport(
    @Body() dto: PreviewXtraImportDto,
    @Req() req?: Request,
  ) {
    return this.xtraImport.preview(dto, await this.resolveAccess(req));
  }

  /** Applies a previewed Xtra import; needs its `plan_hash` and `confirm`. */
  @Roles('superadmin')
  @Post('xtra-import')
  async applyXtraImport(@Body() dto: ApplyXtraImportDto, @Req() req: Request) {
    return this.xtraImport.apply(
      dto,
      await this.resolveAccess(req),
      requireAdminActor(req),
    );
  }

  @Roles('viewer')
  @Get(':id')
  async get(@Param('id') id: string, @Req() req?: Request) {
    return this.shopLinks.get(id, await this.resolveAccess(req));
  }

  @Roles('superadmin')
  @Post('/')
  async create(@Body() dto: CreateShopLinkDto, @Req() req: Request) {
    return this.shopLinks.create(
      dto,
      await this.resolveAccess(req),
      requireAdminActor(req),
    );
  }

  @Roles('superadmin')
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateShopLinkDto,
    @Req() req: Request,
  ) {
    return this.shopLinks.update(
      id,
      dto,
      await this.resolveAccess(req),
      requireAdminActor(req),
    );
  }
}
