import {
  Body,
  Controller,
  Get,
  Optional,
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
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { requireGlobalSettingWrite } from '../admin/scope/global-setting-write';
import { CountriesService } from './countries.service';
import { CreateCountryDto } from './dto/create-country.dto';

@ApiTags('Admin Countries')
@Controller('admin/countries')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminCountriesController {
  constructor(
    private readonly countriesService: CountriesService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  @Get()
  @Roles('viewer')
  list() {
    return this.countriesService.list();
  }

  /**
   * Insert one country identity row. Superadmin because a new iso2 shows
   * up in the cockpit immediately. Launch/brake stay on market_availability
   * (unknown = not launched). Does not add GCash or a locale pack.
   *
   * #5650: head office only. A country is not one market's record: it shows
   * in every market's cockpit, and the create adds it to the Southeast Asia
   * region, so every region lead assigned to that region gains it. A Super
   * Admin limited to some countries and a region lead get 403
   * `GLOBAL_SETTING_COUNTRY_SCOPED` before anything is read, saved or logged
   * (the same refusal and code as the other changes that apply to every
   * country, `requireGlobalSettingWrite`). The admin identity is checked first
   * (401). Without the scope service, or when the scope cannot be read, the
   * change is refused: nothing is read as head office.
   */
  @Post()
  @Roles('superadmin')
  async create(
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
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    return this.countriesService.create(dto, actor);
  }
}
