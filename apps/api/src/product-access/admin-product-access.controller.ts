import {
  Body,
  Controller,
  Delete,
  Get,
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
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { recordAdminRead } from '../admin/activity/admin-activity-read';
import { RateLimit } from '../auth/rate-limit.decorator';
import { RateLimitGuard } from '../auth/rate-limit.guard';

import {
  AddProductAccessGrantDto,
  UpdateProductAccessModeDto,
} from './dto/update-product-access.dto';
import { ProductAccessService } from './product-access.service';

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
  ) {}

  @Get()
  @Roles('viewer')
  list() {
    return this.productAccess.getAdminView();
  }

  /**
   * #4703: up to 200 members with email and phone, to the viewer tier. GET
   * /user's rate limit, and each read writes one admin access-log entry (the
   * count and member ids; never the search). If that write fails, the read
   * fails.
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
    const result = await this.productAccess.listGrants(product, q ?? '');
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

  @Patch(':product')
  @Roles('superadmin')
  setMode(
    @Param('product') product: string,
    @Body(writePipe) body: UpdateProductAccessModeDto,
    @Req() req: Request,
  ) {
    return this.productAccess.setMode(
      product,
      body.mode,
      requireAdminActor(req),
    );
  }

  @Post(':product/grants')
  @Roles('superadmin')
  addGrant(
    @Param('product') product: string,
    @Body(writePipe) body: AddProductAccessGrantDto,
    @Req() req: Request,
  ) {
    return this.productAccess.addGrant(
      product,
      body.user_id,
      requireAdminActor(req),
    );
  }

  @Delete(':product/grants/:userId')
  @Roles('superadmin')
  async removeGrant(
    @Param('product') product: string,
    @Param('userId') userId: string,
  ) {
    await this.productAccess.removeGrant(product, userId);
    return { ok: true };
  }
}
