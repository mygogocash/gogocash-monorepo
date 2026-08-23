import {
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { InvolveTrackingLivenessService } from 'src/involve/involve-tracking-liveness.service';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  AdminNativeWriteCapability,
} from '../admin-native-write-capability';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ListTrackingLivenessQueryDto } from './dto/list-tracking-liveness-query.dto';
import { UnhideTrackingLivenessDto } from './dto/unhide-tracking-liveness.dto';

@ApiTags('Admin Tracking Liveness')
@Controller('admin/tracking-liveness')
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class TrackingLivenessController {
  constructor(
    private readonly liveness: InvolveTrackingLivenessService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('viewer')
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get()
  async list(
    @Query() query: ListTrackingLivenessQueryDto,
    @Req() req?: Request,
  ) {
    return this.liveness.listHealth(query, await this.resolveAccess(req));
  }

  @Roles('viewer')
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('runs/:runId')
  async getRun(@Param('runId') runId: string, @Req() req?: Request) {
    return this.liveness.getRun(runId, await this.resolveAccess(req));
  }

  @Roles('viewer')
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get(':id')
  async getOne(@Param('id') id: string, @Req() req?: Request) {
    return this.liveness.getOne(id, await this.resolveAccess(req));
  }

  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
  )
  @RateLimit({ windowMs: 60_000, max: 20 })
  @Post(':id/probe')
  async probe(@Param('id') id: string, @Req() req: Request) {
    return this.liveness.probeOne(id, await this.resolveAccess(req), req);
  }

  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
  )
  @RateLimit({ windowMs: 60_000, max: 5 })
  @Post('catalog-probe')
  async catalogProbe(@Req() req: Request) {
    return this.liveness.enqueueCatalogProbe(
      await this.resolveAccess(req),
      req,
    );
  }

  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
  )
  @RateLimit({ windowMs: 60_000, max: 10 })
  @Post(':id/relink')
  async relink(@Param('id') id: string, @Req() req: Request) {
    return this.liveness.relinkOne(id, await this.resolveAccess(req), req);
  }

  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
  )
  @RateLimit({ windowMs: 60_000, max: 5 })
  @Post('relink-scan')
  async relinkScan(@Req() req: Request) {
    return this.liveness.enqueueRelinkScan(await this.resolveAccess(req), req);
  }

  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
  )
  @RateLimit({ windowMs: 60_000, max: 10 })
  @Post(':id/unhide')
  async unhide(
    @Param('id') id: string,
    @Body() body: UnhideTrackingLivenessDto,
    @Req() req: Request,
  ) {
    return this.liveness.unhide(
      id,
      await this.resolveAccess(req),
      req,
      body ?? {},
    );
  }

  @Roles('superadmin')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
  )
  @RateLimit({ windowMs: 60_000, max: 10 })
  @Post(':id/clear-override')
  async clearOverride(@Param('id') id: string, @Req() req: Request) {
    return this.liveness.clearOverride(id, await this.resolveAccess(req), req);
  }

  @Roles('superadmin')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
  )
  @RateLimit({ windowMs: 60_000, max: 2 })
  @Post('catalog-sync')
  async catalogSync(@Req() req: Request) {
    return this.liveness.enqueueCatalogSync(await this.resolveAccess(req), req);
  }
}
