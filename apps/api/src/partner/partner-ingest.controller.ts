import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { PartnerEventsBatchDto } from './dto/partner-events.dto';
import type { AuthenticatedPartnerRequest } from './partner-credential.guard';
import { PartnerCredentialGuard } from './partner-credential.guard';
import {
  PartnerIngestService,
  type PartnerIngestBatchResult,
} from './partner-ingest.service';
import { MaintenanceExempt } from '../common/maintenance.decorators';

/**
 * Shared per-partner rate-limit budget for POST /partner/v1/events.
 *
 * `key` is set so if we ever add a second ingest route (e.g. a webhook
 * mirror), both endpoints will share one bucket rather than doubling the
 * budget for a determined caller. `authenticatedPrincipal.maxPerClient`
 * gives us the second dimension: once the guard has attached
 * `req.partner`, the primary bucket is keyed off the credential (not the
 * IP), which is what actually matters for a server-to-server integration
 * behind a NAT.
 *
 * The numbers here (60 req / 60s per partner, 200 req / 60s per client IP)
 * are intentionally lax for the sandbox rollout; the operator can tighten
 * per-partner via a future `ingest_limits.rate_limit` field without a
 * redeploy. See knowledge/practice/security-baseline.md for the guard-
 * ordering rationale: auth THEN rate limit, not the other way around.
 */
const PARTNER_INGEST_RATE_LIMIT = {
  windowMs: 60_000,
  max: 60,
  key: 'partner:ingest',
  authenticatedPrincipal: { maxPerClient: 200 },
} as const;

/**
 * `POST /partner/v1/events` — the partner-facing ingest surface (#1060
 * Phase 6).
 *
 * Guard order matters and is deliberately auth-first:
 *
 * 1. `PartnerCredentialGuard` — attaches `req.partner` on success, 403 on
 *    any credential miss. Failing to reject anonymous traffic first would
 *    let an attacker DoS the rate-limit bucket with garbage credentials.
 * 2. `RateLimitGuard` — enforces PARTNER_INGEST_RATE_LIMIT keyed off the
 *    verified partner_key (via `authenticatedPrincipal`).
 *
 * The endpoint ALWAYS returns HTTP 200 with per-event outcomes; the
 * partner is expected to iterate the outcome array to see which events
 * were accepted / deduped / quarantined / rejected. See
 * `PartnerIngestService` for the "no ledger writes in Phase 6" contract.
 */
@ApiTags('Partner (ingest)')
@Controller('partner/v1')
@ApiSecurity('partner-credential')
export class PartnerIngestController {
  constructor(private readonly ingest: PartnerIngestService) {}

  @MaintenanceExempt()
  @Post('events')
  @UseGuards(PartnerCredentialGuard, RateLimitGuard)
  @RateLimit(PARTNER_INGEST_RATE_LIMIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Batched partner event ingest. Always 200 with per-event outcomes; malformed events do not fail the whole batch.',
  })
  async postEvents(
    @Req() req: Request,
    @Body() dto: PartnerEventsBatchDto,
  ): Promise<PartnerIngestBatchResult> {
    // `req.partner` is attached by PartnerCredentialGuard above. Casting
    // here rather than augmenting Express's Request keeps the seam narrow —
    // the controller is the only place that reaches for it.
    const partner = (
      req as unknown as { partner?: AuthenticatedPartnerRequest }
    ).partner;
    if (!partner) {
      // Defensive: if the guard chain is misconfigured (e.g. someone moves
      // PartnerCredentialGuard off this route in a future refactor), fail
      // loudly rather than silently ingest with an empty partner key.
      throw new Error(
        'PartnerIngestController reached without an authenticated partner request.',
      );
    }
    return this.ingest.ingestBatch({
      partner,
      events: dto.events,
    });
  }
}
