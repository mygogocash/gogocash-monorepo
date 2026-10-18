import type {
  NotificationActivityListResponse,
  RegisterPushDeviceResponse,
  UnregisterPushDeviceResponse,
} from '@gogocash/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { ListNotificationActivityQueryDto } from './dto/list-notification-activity-query.dto';
import { RegisterPushDeviceDto } from './dto/register-push-device.dto';
import { UnregisterPushDeviceDto } from './dto/unregister-push-device.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { NotificationActivityService } from './notification-activity.service';
import {
  NotificationPreferenceService,
  type NotificationPreferenceState,
} from './notification-preference.service';
import { PushDeviceService } from './push-device.service';

@ApiTags('notifications')
@Controller('notifications')
@TermsAccess('current_required')
export class NotificationController {
  constructor(
    private readonly preferences: NotificationPreferenceService,
    private readonly devices: PushDeviceService,
    private readonly activity: NotificationActivityService,
  ) {}

  /**
   * This member's own money and account events, newest first.
   *
   * Same guard pair and same `requireSubject` as the preference routes: the
   * subject comes from the verified token and from nowhere else, so there is no
   * id in the query for one member to swap for another's.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('activity')
  listActivity(
    @Req() req: Request,
    @Query() query: ListNotificationActivityQueryDto,
  ): Promise<NotificationActivityListResponse> {
    return this.activity.list(this.requireSubject(req), {
      limit: query.limit,
      locale: query.locale,
      page: query.page,
    });
  }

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
      push: body.push,
      marketingInApp: body.marketingInApp,
    });
  }

  /**
   * Register or refresh this caller's device.
   *
   * Same guard pair as the preference routes, and `current_required` terms
   * access from the class decorator: a member who has not accepted the current
   * terms should not be enrolled into new outbound messaging.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('devices')
  registerDevice(
    @Req() req: Request,
    @Body() body: RegisterPushDeviceDto,
  ): Promise<RegisterPushDeviceResponse> {
    return this.devices.registerDevice(this.requireSubject(req), body);
  }

  /**
   * Drop this caller's device. Called on sign-out.
   *
   * `current_required` is deliberate here too: sign-out is reachable from the
   * terms screen, and the same guard already governs the register side.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Delete('devices')
  unregisterDevice(
    @Req() req: Request,
    @Body() body: UnregisterPushDeviceDto,
  ): Promise<UnregisterPushDeviceResponse> {
    return this.devices.unregisterDevice(this.requireSubject(req), body);
  }

  /**
   * POST alias for the unregister above, for the mobile client only.
   *
   * The shared mobile API client exposes get/post/patch/put and no DELETE (the
   * same reason `setPreferences` is a PATCH rather than a PUT). Sign-out MUST
   * be able to unregister — a shared handset that keeps a live registration
   * delivers the previous member's notifications to the next one — so leaving
   * the only unregister route on a verb the client cannot send would make the
   * mandatory call impossible. Both routes are one handler, so they can never
   * drift.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('devices/unregister')
  unregisterDeviceViaPost(
    @Req() req: Request,
    @Body() body: UnregisterPushDeviceDto,
  ): Promise<UnregisterPushDeviceResponse> {
    return this.unregisterDevice(req, body);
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
