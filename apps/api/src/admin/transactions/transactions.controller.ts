import {
  Controller,
  Get,
  Optional,
  Put,
  Param,
  Query,
  Body,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { TransactionsService, memberIdOfSearch } from './transactions.service';
import {
  TransactionQueryDto,
  FlagTransactionDto,
} from './dto/transaction-query.dto';

@ApiTags('Admin Transactions')
@Controller('admin/transactions')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class TransactionsController {
  constructor(
    private readonly transactionsService: TransactionsService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  /**
   * #5303 (founder decision, 2 Nov 2026): a search by a member's whole User ID
   * is a personal-data read, like opening the member's page. It writes one
   * access-log entry naming the admin and the member id, with the page, size
   * and count the list answered, the kind of search, and none of the rows.
   * The id may be bare or in its stored form, `user_id:<id>`; either is the
   * only way the list finds a member's rows by who they are. Other searches
   * and plain list reads write none. A failed read writes nothing; if the
   * entry cannot be written, the search fails.
   */
  @Roles('viewer')
  @Get()
  async findAll(@Query() query: TransactionQueryDto, @Req() req?: Request) {
    const result = await this.transactionsService.findAll(
      query,
      await this.resolveAccess(req),
    );
    const memberId = memberIdOfSearch(query.search);
    if (memberId) {
      await recordAdminRead(this.adminActivity, req, {
        action: 'transaction.member_searched',
        entity_type: 'user',
        entity_id: memberId,
        summary: 'Searched transactions by User ID',
        // The id as the list read it, so `user_id:<id>` is also kind
        // `objectid`, length 24. The search text is never kept.
        search: memberId,
        // buildReadMetadata reads `pagination`; no row goes in the entry.
        result: { data: [], pagination: result.meta },
      });
    }
    return result;
  }

  // Bulk financial-PII export — restrict to support+ (not read-only viewers).
  @Roles('support')
  @Get('export')
  async exportCsv(
    @Query() query: TransactionQueryDto,
    @Res() res: Response,
    @Req() req?: Request,
  ) {
    const csv = await this.transactionsService.exportCsv(
      query,
      await this.resolveAccess(req),
    );
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename=transactions.csv',
    );
    res.send(csv);
  }

  @Roles('viewer')
  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req?: Request) {
    return this.transactionsService.findOne(id, await this.resolveAccess(req));
  }

  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Put(':id/flag')
  async flagTransaction(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: FlagTransactionDto,
  ) {
    // #1714 — audit identity resolves from the guard's claims and fails closed,
    // so a legacy token with no stable subject cannot flag anonymously.
    const actor = requireAdminActor(req);
    return this.transactionsService.flagTransaction(
      id,
      dto.type,
      dto.flagged,
      dto.reason,
      actor,
      await this.resolveAccess(req),
    );
  }
}
