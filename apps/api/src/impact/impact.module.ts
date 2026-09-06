import { Module } from '@nestjs/common';
import { ImpactAffiliateProvider } from './impact.provider';

/**
 * Impact.com affiliate network module (skeleton).
 *
 * Exports only the {@link ImpactAffiliateProvider} adapter. No HTTP client,
 * postback controller, or conversion pull until ≥1 Active Impact contract
 * unlocks Phase 2 (see knowledge/cashback/impact-source.md).
 *
 * Caller: apps/api/src/affiliate/affiliate.module.ts imports ImpactModule and
 * registers ImpactAffiliateProvider in the AFFILIATE_PROVIDERS factory.
 */
@Module({
  providers: [ImpactAffiliateProvider],
  exports: [ImpactAffiliateProvider],
})
export class ImpactModule {}
