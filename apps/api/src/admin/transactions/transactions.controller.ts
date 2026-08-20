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
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { TransactionsService } from './transactions.service';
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
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('viewer')
  @Get()
  async findAll(@Query() query: TransactionQueryDto, @Req() req?: Request) {
    return this.transactionsService.findAll(
      query,
      await this.resolveAccess(req),
    );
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
