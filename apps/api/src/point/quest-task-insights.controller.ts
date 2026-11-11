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
import { requireAdminAccess } from 'src/admin/scope/require-admin-access';
import { resolveAnalyticsActor } from 'src/analytics/actor-key';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  QuestTaskInsightsQueryDto,
  RecordQuestTaskActivityDto,
} from './dto/quest-task-activity.dto';
import { QuestTaskInsightsService } from './quest-task-insights.service';
import { QuestReferralEarningsService } from 'src/quest-task-engine/quest-referral-earnings.service';

@ApiTags('Quest task insights')
@Controller('point/quest-tasks')
export class QuestTaskInsightsController {
  constructor(
    private readonly insights: QuestTaskInsightsService,
    private readonly referralEarnings: QuestReferralEarningsService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  // #5862 R-L7: no scope service is a 403, never head office.
  private resolveAccess(req?: Request) {
    return requireAdminAccess(this.adminScope, req ?? {});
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

  /**
   * #2586 — the rules a quest's friend-referral task runs, and who earned what
   * under them: one line per friend with both halves. Read only. `viewer`, the
   * same bar as the insights beside it, under the same country scope.
   */
  @Get(':questId/referral-earnings')
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Load the referral rules and per-inviter, per-friend referral points for a quest.',
  })
  async getReferralEarnings(
    @Param('questId') questId: string,
    @Req() request?: Request,
  ) {
    return this.referralEarnings.getQuestReferralEarnings(
      questId,
      await this.resolveAccess(request),
    );
  }
}
