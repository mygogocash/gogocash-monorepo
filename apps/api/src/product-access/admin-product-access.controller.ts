import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { requireGlobalSettingWrite } from '../admin/scope/global-setting-write';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { recordAdminRead } from '../admin/activity/admin-activity-read';
import { RateLimit } from '../auth/rate-limit.decorator';
import { RateLimitGuard } from '../auth/rate-limit.guard';

import {
  AddProductAccessGrantDto,
  UpdateProductAccessModeDto,
} from './dto/update-product-access.dto';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { ProductAccessService } from './product-access.service';

/** #5302: the list and the member list refuse rather than read as head office. */
const PRODUCT_ACCESS_UNAVAILABLE = 'Product access is unavailable right now.';

/** #5342: a grant add or remove refuses rather than write as head office. */
const PRODUCT_ACCESS_WRITE_UNAVAILABLE =
  'The product access list cannot be changed right now. Nothing was saved.';

const writePipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@ApiTags('Admin Product Access')
@Controller('admin/product-access')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminProductAccessController {
  constructor(
    private readonly productAccess: ProductAccessService,
    private readonly adminActivity: AdminActivityService,
    private readonly summaryService: ProductAccessSummaryService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /*
   * #4361, #5302: the admin's countries, for the reach, the list's counts and
   * the member list. A session with no admin identity is refused first
   * (401). Without the scope service, or when the scope cannot be read, the
   * call fails: nothing is read as head office.
   */
  private async requireAccess(
    req: Request,
    unavailable: string,
  ): Promise<AdminGeoAccess> {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(unavailable);
    }
    return this.adminScope.resolveFromRequest(req);
  }

  /*
   * #5302 (founder decision, 2 Nov 2026): each product's member count covers
   * only the members in the admin's countries; head office counts everyone.
   */
  @Get()
  @Roles('viewer')
  async list(@Req() req: Request) {
    const access = await this.requireAccess(req, PRODUCT_ACCESS_UNAVAILABLE);
    return this.productAccess.getAdminView(access);
  }

  /*
   * #4361 (BE-02, page 29): the reach for the Product access confirm, per
   * product (`ProductAccessSummaryService.summary`). The guards of the list
   * above (`GET /admin/product-access`) exactly: `viewer`, with no
   * permission, no rate limit, no admin MCP read and no read row. Not the
   * grants list's rate limit and read row (#4703): those guard members'
   * email and phone, and this answer is two counts with no search. Unlike
   * the list, the figure goes only to an admin who sees every country where
   * either product is on; head office always. No query is read, as the list
   * reads none.
   */
  @Get('summary')
  @Roles('viewer')
  async summary(@Req() req: Request) {
    const access = await this.requireAccess(
      req,
      'The product access counts are unavailable right now.',
    );
    return this.summaryService.summary(access, new Date());
  }

  /**
   * #4703: up to 200 members with email and phone, to the viewer tier. GET
   * /user's rate limit, and each read writes one admin access-log entry (the
   * count and member ids; never the search). If that write fails, the read
   * fails. #5302: only the members in the admin's countries; head office
   * sees everyone.
   */
  @Get(':product/grants')
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  async grants(
    @Param('product') product: string,
    @Req() req: Request,
    @Query('q') q?: string,
  ) {
    const access = await this.requireAccess(req, PRODUCT_ACCESS_UNAVAILABLE);
    const result = await this.productAccess.listGrants(
      product,
      access,
      q ?? '',
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'product_access.grant_list_viewed',
      entity_type: 'product_access',
      // #5041: the product the service read (trimmed and lowercased).
      entity_id: product.trim().toLowerCase(),
      summary: 'Viewed product access grants',
      search: q,
      result: { data: result.grants },
      subjectField: 'user_id',
    });
    return result;
  }

  /**
   * #5301 and #5326: the mode is one switch for every country, so it is head
   * office's: a region lead or a country-scoped Super Admin is refused (403,
   * nothing stored). The reads stay open to a country team, inside its
   * countries (#5302).
   */
  @Patch(':product')
  @Roles('superadmin')
  async setMode(
    @Param('product') product: string,
    @Body(writePipe) body: UpdateProductAccessModeDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    return this.productAccess.setMode(product, body.mode, actor);
  }

  /*
   * #5342 (founder decision, 3 Nov 2026): adding and removing a member follow
   * the admin's countries, the rule of the member list (#5302). A member
   * outside them gets the answer for a member id nobody holds (404
   * USER_NOT_FOUND), and nothing is written; head office is unchanged. With
   * no admin identity the write is refused first (401); with no scope
   * service, or a scope that cannot be read, it fails and nothing is written.
   */
  @Post(':product/grants')
  @Roles('superadmin')
  async addGrant(
    @Param('product') product: string,
    @Body(writePipe) body: AddProductAccessGrantDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    const access = await this.requireAccess(
      req,
      PRODUCT_ACCESS_WRITE_UNAVAILABLE,
    );
    return this.productAccess.addGrant(product, body.user_id, actor, access);
  }

  @Delete(':product/grants/:userId')
  @Roles('superadmin')
  async removeGrant(
    @Param('product') product: string,
    @Param('userId') userId: string,
    @Req() req: Request,
  ) {
    const access = await this.requireAccess(
      req,
      PRODUCT_ACCESS_WRITE_UNAVAILABLE,
    );
    await this.productAccess.removeGrant(product, userId, access);
    return { ok: true };
  }
}
