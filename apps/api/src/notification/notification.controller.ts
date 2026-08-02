import {
  Body,
  Controller,
  Get,
  Patch,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import {
  NotificationPreferenceService,
  type NotificationPreferenceState,
} from './notification-preference.service';

@ApiTags('notifications')
@Controller('notifications')
@TermsAccess('current_required')
export class NotificationController {
  constructor(private readonly preferences: NotificationPreferenceService) {}

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('preferences')
  getPreferences(@Req() req: Request): Promise<NotificationPreferenceState> {
    return this.preferences.getPreferences(this.requireSubject(req));
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  // PATCH (not PUT): the mobile shared client only exposes get/post/patch, and
  // the body is a partial channel update anyway.
  @Patch('preferences')
  setPreferences(
    @Req() req: Request,
    @Body() body: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferenceState> {
    return this.preferences.setPreferences(this.requireSubject(req), {
      email: body.email,
      line: body.line,
    });
  }

  /**
   * Fail closed on a missing subject. Falling back to any other identity here
   * would let an unauthenticated request read or rewrite someone's preferences.
   */
  private requireSubject(req: Request): string {
    const user = req['user'] as { sub?: string } | undefined;
    const sub = user?.sub?.trim();
    if (!sub) {
      throw new UnauthorizedException('Authenticated subject missing');
    }
    return sub;
  }
}
