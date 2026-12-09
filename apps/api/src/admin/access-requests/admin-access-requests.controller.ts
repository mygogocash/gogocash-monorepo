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
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';

import { AdminForwarderGuard } from '../../auth/admin-forwarder.guard';
import { RateLimit } from '../../auth/rate-limit.decorator';
import { RateLimitGuard } from '../../auth/rate-limit.guard';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { requireGlobalSettingWrite } from '../scope/global-setting-write';
import {
  type AccessJwtVerifier,
  verifyWebAccessJwtFromEnv,
} from '../session/access-jwt';
import {
  AccessRequestMineDto,
  ApproveAccessRequestDto,
  ListAccessRequestsQueryDto,
  RejectAccessRequestDto,
  SubmitAccessRequestDto,
} from './admin-access-requests.dto';
import { AdminAccessRequestsService } from './admin-access-requests.service';

const requestPipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

/**
 * Self-service Cloudflare Access onboarding requests + HQ Super Admin review
 * queue. The first two endpoints authenticate strictly via verified human
 * Cloudflare Access JWTs behind AdminForwarderGuard; review endpoints require
 * an HQ Super Admin session.
 */
@ApiTags('Admin access requests')
@Controller('admin/access-requests')
export class AdminAccessRequestsController {
  /**
   * Field property rather than constructor parameter so SWC metadata does not
   * emit `Object` and break DI boot.
   */
  verifyWebAccessJwt: AccessJwtVerifier = verifyWebAccessJwtFromEnv;

  constructor(
    private readonly service: AdminAccessRequestsService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  @UseGuards(AdminForwarderGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiOperation({
    summary:
      'Return the caller’s own latest access-request status for a verified human Access JWT.',
  })
  @Post('mine')
  async mine(@Body(requestPipe) body: AccessRequestMineDto) {
    const identity = await this.verifyWebAccessJwt(body.accessToken);
    return this.service.getMine(identity.email);
  }

  @UseGuards(AdminForwarderGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiOperation({
    summary:
      'Submit or update a pending admin access request for a verified human Google Access account.',
  })
  @Post('submit')
  async submit(@Body(requestPipe) body: SubmitAccessRequestDto) {
    const identity = await this.verifyWebAccessJwt(body.accessToken);
    return this.service.submit(identity.email, body);
  }

  @UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
  @Roles('superadmin')
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List admin access requests for HQ Super Admin review.',
  })
  @Get()
  async list(
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: ListAccessRequestsQueryDto,
    @Req() req: Request,
  ) {
    requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    const result = await this.service.list(
      query.status ?? 'pending',
      query.limit ?? 50,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'admin_access_request.list_viewed',
      entity_type: 'admin_access_request',
      summary: 'Viewed admin access requests',
      result: result.items,
    });
    return result;
  }

  @UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
  @Roles('superadmin')
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Approve a pending admin access request and whitelist the Google email in user_admins.',
  })
  @Post(':id/approve')
  async approve(
    @Param('id') id: string,
    @Body(requestPipe) body: ApproveAccessRequestDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.service.approve(id, body, actor, access);
  }

  @UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
  @Roles('superadmin')
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reject a pending admin access request with an optional note.',
  })
  @Post(':id/reject')
  async reject(
    @Param('id') id: string,
    @Body(requestPipe) body: RejectAccessRequestDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.service.reject(id, body, actor, access);
  }
}
