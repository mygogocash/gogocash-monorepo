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
