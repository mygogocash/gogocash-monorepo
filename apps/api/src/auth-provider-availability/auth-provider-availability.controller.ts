import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { AuthProviderAvailabilityService } from './auth-provider-availability.service';

/**
 * The matrix as every client reads it at startup.
 *
 * Deliberately unauthenticated. The sign-in screen needs this BEFORE anyone can
 * sign in, so a guard here would be a deadlock rather than a hardening, and the
 * response carries nothing private — only which login buttons to draw.
 *
 * An empty response is the meaningful default: it records no opinion, so every
 * client falls back to its compiled provider set.
 */
@ApiTags('Auth Provider Availability')
@Controller('auth/provider-availability')
export class AuthProviderAvailabilityController {
  constructor(
    private readonly availabilityService: AuthProviderAvailabilityService,
  ) {}

  @Get()
  read(@Query('market') market?: string) {
    // ?market overlays that market's rows on the base matrix (M2). Old
    // clients send nothing and receive the base matrix, byte-identical.
    return this.availabilityService.getMatrix(market);
  }
}
