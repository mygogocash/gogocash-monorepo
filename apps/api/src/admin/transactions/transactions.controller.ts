import {
  Controller,
  Get,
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
  constructor(private readonly transactionsService: TransactionsService) {}

  @Roles('viewer')
  @Get()
  findAll(@Query() query: TransactionQueryDto) {
    return this.transactionsService.findAll(query);
  }

  // Bulk financial-PII export — restrict to support+ (not read-only viewers).
  @Roles('support')
  @Get('export')
  async exportCsv(@Query() query: TransactionQueryDto, @Res() res: Response) {
    const csv = await this.transactionsService.exportCsv(query);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename=transactions.csv',
    );
    res.send(csv);
  }

  @Roles('viewer')
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.transactionsService.findOne(id);
  }

  @Roles('approver')
  @Put(':id/flag')
  flagTransaction(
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
    );
  }
}
