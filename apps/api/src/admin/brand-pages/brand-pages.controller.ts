import {
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Patch,
  Put,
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
import { BrandPagesService } from './brand-pages.service';
import {
  BrandListSummaryQueryDto,
  ListBrandPagesQueryDto,
  SetBrandMainLinkDto,
  SetBrandProgramOrderDto,
  UpdateBrandPageInfoDto,
} from './dto/brand-pages.dto';

/**
 * Brand-country pages: Brands › country › brand › programmes.
 *
 * Reads are open to every admin viewer. Writes are superadmin only with no
 * catalog permission, because they save through the programme page's own
 * superadmin-only offer update.
 */
@ApiTags('Admin Brand Pages')
@Controller('admin/brand-pages')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class BrandPagesController {
  constructor(
    private readonly brandPages: BrandPagesService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('viewer')
  @Get('/')
  async list(@Query() query: ListBrandPagesQueryDto, @Req() req?: Request) {
    return this.brandPages.list(query, await this.resolveAccess(req));
  }

  /**
   * #3971: count frames and country-tab totals for the redesigned Brands list.
   * Declared before `:brandId/:country` so `/summary` is never read as an id.
   */
  @Roles('viewer')
  @Get('summary')
  async summary(
    @Query() query: BrandListSummaryQueryDto,
    @Req() req?: Request,
  ) {
    return this.brandPages.summary(query, await this.resolveAccess(req));
  }

  @Roles('viewer')
  @Get(':brandId/:country')
  async get(
    @Param('brandId') brandId: string,
    @Param('country') country: string,
    @Req() req?: Request,
  ) {
    return this.brandPages.get(brandId, country, await this.resolveAccess(req));
  }

  @Roles('superadmin')
  @Patch(':brandId/:country')
  async updateInfo(
    @Param('brandId') brandId: string,
    @Param('country') country: string,
    @Body() dto: UpdateBrandPageInfoDto,
    @Req() req: Request,
  ) {
    return this.brandPages.updateInfo(
      brandId,
      country,
      dto,
      await this.resolveAccess(req),
      requireAdminActor(req),
    );
  }

  @Roles('superadmin')
  @Put(':brandId/:country/main-link')
  async setMainLink(
    @Param('brandId') brandId: string,
    @Param('country') country: string,
    @Body() dto: SetBrandMainLinkDto,
    @Req() req: Request,
  ) {
    return this.brandPages.setMainLink(
      brandId,
      country,
      dto.offer_id,
      await this.resolveAccess(req),
      requireAdminActor(req),
    );
  }

  /**
   * #4537: move one program to a place in a country's order (0 = Primary).
   * The same roles as the main-link save.
   */
  @Roles('superadmin')
  @Put(':brandId/:country/order')
  async setOrder(
    @Param('brandId') brandId: string,
    @Param('country') country: string,
    @Body() dto: SetBrandProgramOrderDto,
    @Req() req: Request,
  ) {
    return this.brandPages.setOrder(
      brandId,
      country,
      dto.offer_id,
      dto.place,
      await this.resolveAccess(req),
      requireAdminActor(req),
    );
  }
}
