import {
  Body,
  Controller,
  Get,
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
 *  - WRITES are `support`. Read state is SHARED across admins, so marking an item
 *    read clears it from every operator's queue. That is a team-visible mutation,
 *    not a personal preference, and a read-only viewer should not be able to
 *    silence someone else's work queue.
 *
 * The frontend cannot enforce this: `apps/admin/src/lib/rbac/roles.ts` collapses
 * API `support` AND `approver` into a single frontend `viewer`, so the UI cannot
 * tell a real support admin from a viewer. The API is therefore the only
 * enforcement point, and the UI must not pre-disable "Read all" — a 403 is
 * rendered inline using RolesGuard's already user-facing message.
 */
@ApiTags('Admin Notifications')
@Controller('admin/notifications')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminNotificationController {
  constructor(private readonly service: AdminNotificationService) {}

  @Get()
  @Roles('viewer')
  list(
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    query: ListAdminNotificationsQueryDto,
  ) {
    return this.service.list(query);
  }

  /** Cheap badge poll: same derivation, counts only. */
  @Get('unread-count')
  @Roles('viewer')
  unreadCount() {
    return this.service.unreadCount();
  }

  @Post('read')
  @Roles('support')
  markRead(@Body() dto: MarkAdminNotificationsReadDto, @Req() req: Request) {
    return this.service.markRead(dto.keys, requireAdminActor(req).id);
  }

  @Post('read-all')
  @Roles('support')
  markAllRead(@Req() req: Request) {
    return this.service.markAllRead(requireAdminActor(req).id);
  }
}
