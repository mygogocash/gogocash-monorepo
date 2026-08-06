import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { ClearStuckReservationsDto } from './dto/clear-stuck-reservations.dto';
import {
  StuckReservationAdminService,
  type StuckReservationMutationActor,
} from './stuck-reservation-admin.service';

type AdminRequest = Request & {
  user?: { sub?: string; email?: string; username?: string };
};

function mutationActor(req: AdminRequest): StuckReservationMutationActor {
  return {
    id: String(req.user?.sub ?? ''),
    label:
      String(req.user?.email ?? req.user?.username ?? req.user?.sub ?? '') ||
      'Unknown admin',
  };
}

/**
 * Lets a superadmin inspect and clear affiliate mint reservations left stuck
 * by a dead provider call, instead of reaching for a database shell.
 */
@ApiTags('admin')
@Controller('admin/affiliate/stuck-reservations')
export class StuckReservationAdminController {
  constructor(private readonly service: StuckReservationAdminService) {}

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Get()
  list() {
    return this.service.listStuck().then((rows) => ({ rows }));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Post('clear')
  clear(@Body() body: ClearStuckReservationsDto, @Req() req: AdminRequest) {
    return this.service.clear(
      Array.isArray(body.reservation_ids) ? body.reservation_ids : [],
      mutationActor(req),
    );
  }
}
