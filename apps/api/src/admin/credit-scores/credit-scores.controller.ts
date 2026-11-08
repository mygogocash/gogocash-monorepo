import {
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Put,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { requireGlobalSettingWrite } from '../scope/global-setting-write';
import { CreditScoresService } from './credit-scores.service';
import {
  CreditScoreHistoryQueryDto,
  CreditScoreQueryDto,
  UpdateCreditScoreConfigDto,
  OverrideCreditScoreDto,
} from './dto/credit-score.dto';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { requireObjectIdHex } from 'src/common/mongo-query';

/** #5862 review L-a: the list's and the tier counts' refusal with no scope service. */
const LIST_UNAVAILABLE = 'Credit scores are unavailable right now.';

@ApiTags('Admin Credit Scores')
@Controller('admin/credit-scores')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class CreditScoresController {
  constructor(
    private readonly creditScoresService: CreditScoresService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  /**
   * #5862 R-L7: one member's credit score is personal data, so its reads
   * never fall back to head office: with no scope service they refuse.
   * Review round 1 (L-a): the list and its tier counts too, with their own
   * `message`.
   */
  private requireAccess(
    req?: Request,
    message = "A member's credit score is unavailable right now.",
  ) {
    if (!this.adminScope) {
      throw new ForbiddenException(message);
    }
    return this.adminScope.resolveFromRequest(req ?? {});
  }

  /**
   * #5862 R-L7: one access-log entry per read of one member's credit score,
   * as the member page's other reads write: the member as the entity and
   * the number of rows shown, never the email, username or a score. Written
   * after the read, so a failed read writes nothing; a failed entry fails
   * the read.
   */
  private recordMemberRead(
    req: Request | undefined,
    userId: string,
    details: {
      action:
        | 'credit_score.detail_viewed'
        | 'credit_score.audit_viewed'
        | 'credit_score.history_viewed';
      summary: string;
      shown: number;
    },
  ) {
    return recordAdminRead(this.adminActivity, req, {
      action: details.action,
      entity_type: 'user',
      entity_id: requireObjectIdHex(userId, 'user id'),
      summary: details.summary,
      result: { data: [], pagination: { total: details.shown } },
    });
  }

  /**
   * #4703: every member's email, up to 100 a page, to the viewer tier. GET
   * /user's rate limit, and each read writes one admin access-log entry (the
   * count, page and member ids; never the search). If that write fails, the
   * read fails.
   */
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get()
  async findAll(@Query() query: CreditScoreQueryDto, @Req() req?: Request) {
    const result = await this.creditScoresService.findAll(
      query,
      await this.requireAccess(req, LIST_UNAVAILABLE),
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'credit_score.list_viewed',
      entity_type: 'credit_score',
      summary: 'Viewed credit score list',
      search: query.search,
      result: { data: result.data, pagination: result.meta },
    });
    return result;
  }

  /**
   * #4361 (BE-02, page 25): members per credit tier for the list's own
   * query (paging ignored, `tier` left to the frames), with the list's tier
   * and market scope. Declared above `:userId`, which would otherwise take
   * `summary` as a member id.
   */
  // #4703: the list's rate limit too, so this summary keeps its list's
  // guards (pinned in admin-rbac-guards.spec.ts, BE-02).
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('summary')
  async summary(@Query() query: CreditScoreQueryDto, @Req() req?: Request) {
    const access = await this.requireAccess(req, LIST_UNAVAILABLE);
    // Either read failing fails the view, so no entry is written short.
    const [result, matchedIds] = await Promise.all([
      this.creditScoresService.summary(query, access),
      this.creditScoresService.summaryMatchedIds(query, access),
    ]);
    // #5041: a search makes these counts an existence check, so every view
    // writes one admin access-log entry, like the MyCashback users counts: the
    // kind and length of the search, the members counted and, for a search,
    // the members it matched (at most 100), never the search. If that write
    // fails, the read fails.
    await recordAdminRead(this.adminActivity, req, {
      action: 'credit_score.summary_viewed',
      entity_type: 'credit_score',
      summary: 'Viewed credit score counts',
      search: query.search,
      result: {
        data: matchedIds.map((_id) => ({ _id })),
        pagination: {
          total: Object.values(result.summary.counts).reduce(
            (sum, count) => sum + count,
            0,
          ),
        },
      },
    });
    return result;
  }

  @Roles('viewer')
  @Get('config')
  getConfig() {
    return this.creditScoresService.getConfig();
  }

  /**
   * #5301 and #5326: the weights and tiers score members in every country,
   * so they are head office's: a region lead or a country-scoped Super Admin
   * is refused (403, nothing stored). The read above is unchanged.
   */
  @Roles('superadmin')
  @Put('config')
  async updateConfig(
    @Body() dto: UpdateCreditScoreConfigDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    return this.creditScoresService.updateConfig(dto, actor);
  }

  /**
   * One member's score, its breakdown, email and username. #5862 R-L7: the
   * list's rate limit and one access-log entry per read.
   */
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get(':userId')
  async getUserDetail(@Param('userId') userId: string, @Req() req?: Request) {
    const result = await this.creditScoresService.getUserDetail(
      userId,
      await this.requireAccess(req),
    );
    await this.recordMemberRead(req, userId, {
      action: 'credit_score.detail_viewed',
      summary: "Viewed a member's credit score",
      shown: 1,
    });
    return result;
  }

  /**
   * One member's score changes, newest first. #5862 R-L7: the list's rate
   * limit and one access-log entry per read.
   */
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get(':userId/audit')
  async getAudit(@Param('userId') userId: string, @Req() req?: Request) {
    const rows = await this.creditScoresService.getAudit(
      userId,
      await this.requireAccess(req),
    );
    await this.recordMemberRead(req, userId, {
      action: 'credit_score.audit_viewed',
      summary: "Viewed a member's credit score changes",
      shown: rows.length,
    });
    return rows;
  }

  /**
   * #3480 (BE-25, board 3A): the member's credit score by Bangkok month, for
   * the Score history range filter. The audit route's guards, lookup and
   * market scope. Read only. #5862 R-L7: the audit route's rate limit and
   * access-log entry too.
   */
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get(':userId/history')
  async getScoreHistory(
    @Param('userId') userId: string,
    @Query() query: CreditScoreHistoryQueryDto,
    @Req() req?: Request,
  ) {
    const result = await this.creditScoresService.getScoreHistory(
      userId,
      query,
      await this.requireAccess(req),
    );
    await this.recordMemberRead(req, userId, {
      action: 'credit_score.history_viewed',
      summary: "Viewed a member's credit score history",
      shown: result.points.length,
    });
    return result;
  }

  @Roles('approver')
  @Put(':userId/override')
  async override(
    @Param('userId') userId: string,
    @Body() dto: OverrideCreditScoreDto,
    @Req() req: Request,
  ) {
    return this.creditScoresService.override(
      userId,
      dto.newScore,
      dto.reason,
      requireAdminActor(req),
      await this.resolveAccess(req),
    );
  }
}
