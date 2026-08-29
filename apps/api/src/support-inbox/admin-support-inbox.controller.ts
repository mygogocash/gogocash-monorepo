import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  AdminNativeWriteCapability,
} from '../admin/admin-native-write-capability';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';

import { LinkSupportThreadDto } from './dto/link-support-thread.dto';
import { SendSupportReplyDto } from './dto/send-support-reply.dto';
import { SupportInboxService } from './support-inbox.service';

const writePipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@ApiTags('Admin Customer Inbox')
@Controller('admin/customer-inbox')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminSupportInboxController {
  constructor(private readonly inbox: SupportInboxService) {}

  @Get()
  @Roles('viewer')
  list(@Query('limit') limit?: string) {
    const parsed = Number(limit);
    return this.inbox.listThreads(Number.isFinite(parsed) ? parsed : 50);
  }

  @Get(':threadId')
  @Roles('viewer')
  get(@Param('threadId') threadId: string) {
    return this.inbox.getThread(threadId);
  }

  @Post(':threadId/link')
  @Roles('support')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.SUPPORT_INBOX_SEND,
  )
  link(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: LinkSupportThreadDto,
  ) {
    return this.inbox.linkThread(threadId, body.userId);
  }

  @Post(':threadId/send')
  @Roles('support')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.SUPPORT_INBOX_SEND,
  )
  send(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: SendSupportReplyDto,
    @Req() req: Request,
  ) {
    return this.inbox.sendReply(threadId, body.body, requireAdminActor(req));
  }
}
