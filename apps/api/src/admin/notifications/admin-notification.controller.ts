import {
  Body,
  Controller,
  Get,
  Optional,
  Post,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminNotificationService } from './admin-notification.service';
import { ListAdminNotificationsQueryDto } from './dto/list-admin-notifications-query.dto';
import { MarkAdminNotificationsReadDto } from './dto/mark-admin-notifications-read.dto';

/**
 * The admin notification bell.
 *
 * Role split, and why it is not uniform:
 *  - READS are `viewer`. They expose only ids, offer names and amounts that a
 *    viewer can already see on `/withdraw` and `/brands`, both of which are
 *    `*:view`. Gating the bell higher would hide information the same person can
 *    read one click away.
 *  - WRITES are also `viewer` since #1863. Read state is now PER-ADMIN, so
 *    marking an item read only clears the caller's own badge and cannot touch
 *    anyone else's queue. It is a personal preference, not a team-visible
 *    mutation, and gating a personal preference above the read tier would leave
 *    a viewer able to see the bell but never dismiss anything in it.
 *
 * This reverses the previous split, where writes required `support` precisely
 * because read state was shared. If the shared model ever returns (see the
 * index comment on AdminNotificationReadSchema), this tier must rise with it —
 * the two are one decision, not two.
 */
@ApiTags('Admin Notifications')
@Controller('admin/notifications')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminNotificationController {
  constructor(
    private readonly service: AdminNotificationService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Get()
  @Roles('viewer')
  async list(
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    query: ListAdminNotificationsQueryDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    return this.service.list(
      query,
      actor.id,
      await this.resolveAccess(req),
      actor,
    );
  }

  /** Cheap badge poll: same derivation, counts only. */
  @Get('unread-count')
  @Roles('viewer')
  async unreadCount(@Req() req: Request) {
    const actor = requireAdminActor(req);
    return this.service.unreadCount(
      actor.id,
      await this.resolveAccess(req),
      actor,
    );
  }

  @Post('read')
  @Roles('viewer')
  markRead(@Body() dto: MarkAdminNotificationsReadDto, @Req() req: Request) {
    return this.service.markRead(dto.keys, requireAdminActor(req).id);
  }

  @Post('read-all')
  @Roles('viewer')
  async markAllRead(@Req() req: Request) {
    const actor = requireAdminActor(req);
    return this.service.markAllRead(
      actor.id,
      await this.resolveAccess(req),
      actor,
    );
  }
}
