import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { CountriesService } from './countries.service';
import { CreateCountryDto } from './dto/create-country.dto';

@ApiTags('Admin Countries')
@Controller('admin/countries')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminCountriesController {
  constructor(private readonly countriesService: CountriesService) {}

  @Get()
  @Roles('viewer')
  list() {
    return this.countriesService.list();
  }

  /**
   * Insert one country identity row. Superadmin because a new iso2 shows
   * up in the cockpit immediately. Launch/brake stay on market_availability
   * (unknown = not launched). Does not add GCash or a locale pack.
   */
  @Post()
  @Roles('superadmin')
  create(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    dto: CreateCountryDto,
    @Req() req: Request,
  ) {
    return this.countriesService.create(dto, requireAdminActor(req));
  }
}
