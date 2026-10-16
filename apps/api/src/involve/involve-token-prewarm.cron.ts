import { Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { InvolveService } from './involve.service';

/**
 * Below the token cache TTL (110 min, per Involve Publisher API v2 docs for
 * 2-hour JWT expiry) so a click never finds a cold cache while cutting
 * `/authenticate` traffic across replicas by ~75%.
 */
const INVOLVE_TOKEN_PREWARM_INTERVAL_MS = 100 * 60 * 1000;

/**
 * Deliberately NOT gated by isLegacyCronEnabled() (exempted in
 * legacy-cron-gate.sweep as a per-replica cache refresher): the Involve token
 * lives in each process's in-memory cache, so the refresh must run on every
 * instance that serves clicks. Under the web/worker split the
 * CRON_ENABLED=false web service is the ONLY click-serving instance — gating
 * here would leave its cache to expire and push the ~10s vendor /authenticate
 * onto the first member click of every TTL window (#1331).
 *
 * This file exists so the sweep exemption covers exactly ONE scheduled site:
 * exempting involve.service.ts wholesale would let a future ungated money
 * cron hide in a 2.5k-line service. Nothing else may be scheduled here.
 */
@Injectable()
export class InvolveTokenPrewarmCron {
  constructor(private readonly involveService: InvolveService) {}

  @Interval('involve-token-prewarm', INVOLVE_TOKEN_PREWARM_INTERVAL_MS)
  async run(): Promise<void> {
    // warmInvolveAccessToken swallows failures; nothing to catch here.
    await this.involveService.prewarmInvolveAccessToken();
  }
}
