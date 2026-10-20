import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { CountriesService } from './countries.service';

/**
 * Public country identity list. Unauthenticated so the customer app can
 * send `?country=` for a registered market without folding TW/SG to TH.
 * Reveals no secrets — iso2, name, timezone, locales, rails, fee lane. The
 * editor (`updated_by`) stays on `GET /admin/countries`.
 */
@ApiTags('Countries')
@Controller('countries')
export class CountriesController {
  constructor(private readonly countriesService: CountriesService) {}

  @Get()
  list() {
    return this.countriesService.listPublic();
  }
}
