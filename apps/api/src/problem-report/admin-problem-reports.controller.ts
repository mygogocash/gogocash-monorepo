import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Post,
  Put,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import {
  ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR,
  type AdminV2ProblemReportAvailability,
  type AdminV2ProblemReportEmailSetting,
  type AdminV2ProblemReportResponse,
} from '@gogocash/contracts';

import {
  requireAdminActor,
  type AdminActor,
} from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { requireGlobalSettingWrite } from '../admin/scope/global-setting-write';
import { RateLimit } from '../auth/rate-limit.decorator';
import { RateLimitGuard } from '../auth/rate-limit.guard';

import {
  SendProblemReportDto,
  UpdateProblemReportEmailDto,
} from './dto/problem-report.dto';
import {
  ProblemReportService,
  maskProblemReportEmail,
} from './problem-report.service';

const writePipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

/**
 * 5 an hour per admin (the principal bucket), and a per-client ceiling for an
 * office that shares one address. The shared store remembers one hour, so
 * this is the longest window it can hold; the 50-a-day ceiling for everyone
 * is counted from the records instead (`ProblemReportService.send`).
 */
export const PROBLEM_REPORT_RATE_LIMIT = {
  windowMs: 60 * 60_000,
  max: ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR,
  key: 'admin:problem-reports',
  authenticatedPrincipal: { maxPerClient: 30 },
} as const;

/**
 * #5710 E7: Send to Super Admin.
 *
 * - `POST /admin/problem-reports`: any signed-in admin (`viewer` is the floor
 *   of every built-in role). Auth and the role come first, then the rate
 *   limit, so a request that is refused spends none of the budget.
 * - `GET /admin/problem-reports/availability`: any signed-in admin; whether
 *   an address is set, never the address.
 * - `GET` and `PUT /admin/problem-reports/email`: Super Admin. The address
 *   applies to every country, so only head office writes it: a region lead or
 *   a country team gets 403 `GLOBAL_SETTING_COUNTRY_SCOPED` and nothing is
 *   stored (the rule of the other global settings). A Super Admin of any
 *   scope reads it.
 *
 * Not on the Admin MCP: nothing here is a read an agent needs, and a write
 * that emails a person is never an agent's.
 */
@ApiTags('Admin Problem Reports')
@Controller('admin/problem-reports')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminProblemReportsController {
  private readonly logger = new Logger(AdminProblemReportsController.name);

  constructor(
    private readonly problemReports: ProblemReportService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Post()
  @Roles('viewer')
  @HttpCode(200)
  @UseGuards(RateLimitGuard)
  @RateLimit(PROBLEM_REPORT_RATE_LIMIT)
  async send(
    @Body(writePipe) body: SendProblemReportDto,
    @Req() req: Request,
  ): Promise<AdminV2ProblemReportResponse> {
    const actor = requireAdminActor(req);
    const { reportId, hasScreenshot } = await this.problemReports.send(
      actor,
      body,
    );
    await this.recordSent(actor, reportId, body, hasScreenshot === true);
    return { ok: true, report_id: reportId };
  }

  @Get('availability')
  @Roles('viewer')
  availability(@Req() req: Request): Promise<AdminV2ProblemReportAvailability> {
    requireAdminActor(req);
    return this.problemReports.availability();
  }

  @Get('email')
  @Roles('superadmin')
  readEmail(@Req() req: Request): Promise<AdminV2ProblemReportEmailSetting> {
    requireAdminActor(req);
    return this.problemReports.readEmail();
  }

  @Put('email')
  @Roles('superadmin')
  async updateEmail(
    @Body(writePipe) body: UpdateProblemReportEmailDto,
    @Req() req: Request,
  ): Promise<AdminV2ProblemReportEmailSetting> {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    const { previous, current } = await this.problemReports.setEmail(
      body,
      actor,
    );
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'problem_report.email_changed',
      entity_type: 'problem_report_settings',
      entity_id: 'singleton',
      summary:
        current.email === null
          ? 'Cleared the problem report email'
          : 'Changed the problem report email',
      metadata: {
        was_set: previous !== null,
        now_set: current.email !== null,
        was: maskProblemReportEmail(previous),
        now: maskProblemReportEmail(current.email),
      },
    });
    return current;
  }

  /**
   * One Platform activity row for a send: the page, the error code, the
   * correlation id, how long the report was and whether a masked screenshot
   * went with it (a yes or no, #5710 E4). Never the report, the address or
   * the screenshot. The email is already out when this runs, so a
   * lost row is logged, never turned into "could not send": the admin would
   * send it again and the Super Admin would get two.
   */
  private async recordSent(
    actor: AdminActor,
    reportId: string,
    body: SendProblemReportDto,
    hasScreenshot: boolean,
  ): Promise<void> {
    try {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'problem_report.sent',
        entity_type: 'problem_report',
        entity_id: reportId,
        summary: 'Sent a problem report to the Super Admin address',
        metadata: {
          route: body.route,
          error_code: body.error_code ?? null,
          request_id: body.request_id?.toLowerCase() ?? null,
          report_length: body.report.length,
          has_screenshot: hasScreenshot,
        },
      });
    } catch (error) {
      this.logger.warn(
        `problem_report activity row not written: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }
}
