import {
  Controller,
  Get,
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
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { MissingOrdersService } from './missing-orders.service';
import {
  MissingOrderQueryDto,
  ApproveRejectDto,
  AddNoteDto,
} from './dto/missing-order.dto';

@ApiTags('Admin Missing Orders')
@Controller('admin/missing-orders')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class MissingOrdersController {
  constructor(private readonly missingOrdersService: MissingOrdersService) {}

  @Roles('viewer')
  @Get('stats')
  getStats() {
    return this.missingOrdersService.getStats();
  }

  @Roles('viewer')
  @Get()
  findAll(@Query() query: MissingOrderQueryDto) {
    return this.missingOrdersService.findAll(query);
  }

  @Roles('viewer')
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.missingOrdersService.findOne(id);
  }

  // Approval is workflow-only. It never posts cashback, wallet, or points.
  @Roles('approver')
  @Put(':id/approve')
  approve(@Param('id') id: string, @Body() dto: ApproveRejectDto) {
    return this.missingOrdersService.approve(id, dto.note);
  }

  @Roles('approver')
  @Put(':id/reject')
  reject(@Param('id') id: string, @Body() dto: ApproveRejectDto) {
    return this.missingOrdersService.reject(id, dto.note);
  }

  @Roles('approver')
  @Put(':id/assign')
  assign(@Param('id') id: string, @Req() req: Request) {
    const admin = req['user'] as { sub?: string } | undefined;
    return this.missingOrdersService.assign(id, admin?.sub ?? '');
  }

  // Writing a case note is a mutation — exclude read-only viewers.
  @Roles('support')
  @Post(':id/notes')
  addNote(
    @Param('id') id: string,
    @Body() dto: AddNoteDto,
    @Req() req: Request,
  ) {
    const admin = req['user'] as any;
    const adminId = admin?.sub ?? '';
    const adminName = admin?.username ?? admin?.email ?? '';
    return this.missingOrdersService.addNote(id, adminId, adminName, dto.text);
  }
}
