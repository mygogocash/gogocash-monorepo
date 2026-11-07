import {
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Query,
  Req,
  Res,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiBearerAuth,
  ApiProduces,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { AdminMcpRead } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { requireAdminActor } from './admin-activity.actor';
import { classifyAdminSearch } from './admin-activity-read';
import { AdminActivityService } from './admin-activity.service';
import { ExportAdminActivityQueryDto } from './dto/export-admin-activity-query.dto';
import { ListAdminActivityQueryDto } from './dto/list-admin-activity-query.dto';

@ApiTags('Admin Activity')
@Controller('admin/activity')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminActivityController {
  constructor(
    private readonly activityService: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  @Get()
  @Roles('viewer')
  @AdminMcpRead()
  @UseGuards(WebMcpBudgetGuard)
  async list(
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    query: ListAdminActivityQueryDto,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.activityService.list(query, access);
  }

  /**
   * Platform activity as a CSV file (#3960). The role floor is `support`, like
   * the transactions export: a bulk export is not a read-only viewer's list.
   * MCP is not allowlisted, so an MCP session cannot bulk-export the audit log.
   * Rate limited to 10 a minute. Country scoped like the list, with no HQ
   * fallback: without the scope service the export is refused. The read is
   * access-logged as `activity.exported` before the file is sent, so a failed
   * log sends nothing. The log keeps the search kind and length, and a 24-hex
   * subject id only. Over the row cap the export is refused, never cut.
   */
  @Get('export')
  @Roles('support')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiProduces('text/csv')
  async exportCsv(
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    query: ExportAdminActivityQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const actor = requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'Platform activity export is unavailable right now.',
      );
    }
    const access = await this.adminScope.resolveFromRequest(req);
    const { csv, rowCount } = await this.activityService.exportCsv(
      query,
      access,
    );
    const subjectId = query.entity_id?.trim();
    const subject =
      subjectId && /^[0-9a-f]{24}$/i.test(subjectId) ? subjectId : undefined;
    await this.activityService.appendRead({
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'activity.exported',
      entity_type: 'admin_activity',
      summary: 'Exported Platform activity',
      metadata: {
        result_count: rowCount,
        ...classifyAdminSearch(query.search),
        ...(subject ? { subject_ids: [subject] } : {}),
      },
    });
    const exportDay = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="platform-activity-${exportDay}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  }
}
