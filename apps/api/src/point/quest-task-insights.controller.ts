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
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { Roles } from 'src/admin/roles.decorator';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { resolveAnalyticsActor } from 'src/analytics/actor-key';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  QuestTaskInsightsQueryDto,
  RecordQuestTaskActivityDto,
} from './dto/quest-task-activity.dto';
import { QuestTaskInsightsService } from './quest-task-insights.service';

@ApiTags('Quest task insights')
@Controller('point/quest-tasks')
export class QuestTaskInsightsController {
  constructor(
    private readonly insights: QuestTaskInsightsService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Post('events')
  @UseGuards(RateLimitGuard, OptionalFirebaseAuthGuard)
  @RateLimit({ windowMs: 60_000, max: 600, key: 'quest-task-telemetry' })
  @ApiOperation({
    summary:
      'Record a batched first-party quest task view/click (day-bucketed upsert).',
  })
  recordEvents(@Body() dto: RecordQuestTaskActivityDto, @Req() req: Request) {
    const actor = resolveAnalyticsActor(req);
    return this.insights.recordEvents(dto, actor);
  }

  @Get(':questId/insights')
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Load per-task people and clicks (per person/day) for a quest window.',
  })
  async getInsights(
    @Param('questId') questId: string,
    @Query() query: QuestTaskInsightsQueryDto,
    @Req() request?: Request,
  ) {
    return this.insights.getInsights(
      questId,
      query.from,
      query.to,
      await this.resolveAccess(request),
    );
  }
}
