import {
  Controller,
  Get,
  Optional,
  Post,
  Put,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AdminMcpRead } from '../admin-mcp-write';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MissingOrdersService } from './missing-orders.service';
import { MissingOrderQueryDto, AddNoteDto } from './dto/missing-order.dto';

@ApiTags('Admin Missing Orders')
@Controller('admin/missing-orders')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class MissingOrdersController {
  constructor(
    private readonly missingOrdersService: MissingOrdersService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('viewer')
  @Get('stats')
  async getStats(@Req() req?: Request) {
    return this.missingOrdersService.getStats(await this.resolveAccess(req));
  }

  /**
   * #5041: each claim carries the claimant's email and phone, up to 100 a
   * page, to the viewer tier and the admin MCP. GET /user's rate limit, and
   * each read writes one admin access-log entry (the count, page and the
   * claimants' member ids; never the search, an email, a phone or a claim
   * id). If that write fails, the read fails.
   */
  @Roles('viewer')
  @AdminMcpRead()
  @UseGuards(WebMcpBudgetGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get()
  async findAll(@Query() query: MissingOrderQueryDto, @Req() req?: Request) {
    const result = await this.missingOrdersService.findAll(
      query,
      await this.resolveAccess(req),
    );
    // The claimant is `userId` on each claim; a claim's own `id` names no
    // member.
    const claims: ReadonlyArray<{ userId: string }> = result.data;
    await recordAdminRead(this.adminActivity, req, {
      action: 'missing_order.list_viewed',
      entity_type: 'missing_order',
      summary: 'Viewed missing order claims',
      search: query.search,
      result: {
        data: claims.map((claim) => ({ _id: claim.userId })),
        pagination: result.meta,
      },
    });
    return result;
  }

  /**
   * #5041 follow-up: one claim, with the claimant's email, phone and notes, to
   * the viewer tier. GET /user's rate limit, and each read writes one admin
   * access-log entry: the claim id as the entity and the claimant's member id,
   * never an email, a phone or the notes. If that write fails, the read fails.
   */
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req?: Request) {
    const claim = await this.missingOrdersService.findOne(
      id,
      await this.resolveAccess(req),
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'missing_order.detail_viewed',
      entity_type: 'missing_order',
      entity_id: id,
      summary: 'Viewed missing order claim',
      result: { data: [{ _id: claim.userId }] },
    });
    return claim;
  }

  // #3115 (owner decision 2 Oct 2026): there is no approve or reject route.
  // Admin never decides a claim; the partner's own record does, through
  // MissingOrderPartnerRecordSync.
  // #3503 (owner decision 15 Oct 2026): there is no unsubmit or assign route.
  // Submit is one-way, and nobody is assigned a claim.

  // Records that an admin sent the claim to the partner's own claim tool.
  // Case work like a note: nothing is paid, so support may do it.
  @Roles('support')
  @RequirePermission('brands:manage')
  @Put(':id/submit')
  async submit(@Param('id') id: string, @Req() req: Request) {
    // Fails closed on a session with no admin identity, and never records a
    // blank submitter name (#3503).
    const actor = requireAdminActor(req);
    return this.missingOrdersService.submit(
      id,
      { adminId: actor.id, adminName: actor.label },
      await this.resolveAccess(req),
    );
  }

  // Writing a case note is a mutation — exclude read-only viewers.
  @Roles('support')
  @RequirePermission('brands:manage')
  @Post(':id/notes')
  async addNote(
    @Param('id') id: string,
    @Body() dto: AddNoteDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    return this.missingOrdersService.addNote(
      id,
      actor.id,
      actor.label,
      dto.text,
      await this.resolveAccess(req),
    );
  }
}
