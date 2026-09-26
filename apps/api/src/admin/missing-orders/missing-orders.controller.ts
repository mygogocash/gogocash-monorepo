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
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MissingOrdersService } from './missing-orders.service';
import {
  MissingOrderQueryDto,
  MissingOrderStatsQueryDto,
  ApproveRejectDto,
  AddNoteDto,
} from './dto/missing-order.dto';

@ApiTags('Admin Missing Orders')
@Controller('admin/missing-orders')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class MissingOrdersController {
  constructor(
    private readonly missingOrdersService: MissingOrdersService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('viewer')
  @Get('stats')
  async getStats(
    @Query() query: MissingOrderStatsQueryDto = {},
    @Req() req?: Request,
  ) {
    return this.missingOrdersService.getStats(await this.resolveAccess(req), {
      from: query.from,
      to: query.to,
    });
  }

  @Roles('viewer')
  @AdminMcpRead()
  @Get()
  async findAll(@Query() query: MissingOrderQueryDto, @Req() req?: Request) {
    return this.missingOrdersService.findAll(
      query,
      await this.resolveAccess(req),
    );
  }

  @Roles('viewer')
  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req?: Request) {
    return this.missingOrdersService.findOne(id, await this.resolveAccess(req));
  }

  // Approval is workflow-only. It never posts cashback, wallet, or points.
  @Roles('approver')
  @RequirePermission('brands:manage')
  @Put(':id/approve')
  async approve(
    @Param('id') id: string,
    @Body() dto: ApproveRejectDto,
    @Req() req?: Request,
  ) {
    return this.missingOrdersService.approve(
      id,
      dto.note,
      await this.resolveAccess(req),
    );
  }

  @Roles('approver')
  @RequirePermission('brands:manage')
  @Put(':id/reject')
  async reject(
    @Param('id') id: string,
    @Body() dto: ApproveRejectDto,
    @Req() req?: Request,
  ) {
    return this.missingOrdersService.reject(
      id,
      dto.note,
      await this.resolveAccess(req),
    );
  }

  @Roles('approver')
  @RequirePermission('brands:manage')
  @Put(':id/assign')
  async assign(@Param('id') id: string, @Req() req: Request) {
    const admin = req['user'] as { sub?: string } | undefined;
    return this.missingOrdersService.assign(
      id,
      admin?.sub ?? '',
      await this.resolveAccess(req),
    );
  }

  // Records that an admin sent the claim to the partner's own claim tool.
  // Case work like a note: nothing is paid, so support may do it.
  @Roles('support')
  @RequirePermission('brands:manage')
  @Put(':id/submit')
  async submit(@Param('id') id: string, @Req() req: Request) {
    const admin = req['user'] as
      { sub?: string; username?: string; email?: string } | undefined;
    return this.missingOrdersService.submit(
      id,
      {
        adminId: admin?.sub ?? '',
        adminName: admin?.username ?? admin?.email ?? '',
      },
      await this.resolveAccess(req),
    );
  }

  @Roles('support')
  @RequirePermission('brands:manage')
  @Put(':id/unsubmit')
  async unsubmit(@Param('id') id: string, @Req() req: Request) {
    return this.missingOrdersService.unsubmit(
      id,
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
    const admin = req['user'] as any;
    const adminId = admin?.sub ?? '';
    const adminName = admin?.username ?? admin?.email ?? '';
    return this.missingOrdersService.addNote(
      id,
      adminId,
      adminName,
      dto.text,
      await this.resolveAccess(req),
    );
  }
}
