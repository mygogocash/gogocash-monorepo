import { Module } from '@nestjs/common';
import { InvolveModule } from 'src/involve/involve.module';
import { OptimiseModule } from 'src/optimise/optimise.module';
import { OptimiseAffiliateProvider } from 'src/optimise/optimise.provider';
import { AccesstradeModule } from 'src/accesstrade/accesstrade.module';
import { AccesstradeAffiliateProvider } from 'src/accesstrade/accesstrade.provider';
import { ImpactModule } from 'src/impact/impact.module';
import { ImpactAffiliateProvider } from 'src/impact/impact.provider';
import { AFFILIATE_PROVIDERS } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { InvolveAffiliateProvider } from './involve.provider';
import { MongooseModule } from '@nestjs/mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { JwtService } from '@nestjs/jwt';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AffiliateController } from './affiliate.controller';
import { AffiliateTrackingService } from './affiliate-tracking.service';

/**
 * The affiliate provider seam.
 *
 * Imports InvolveModule (for the concrete InvolveService the adapter delegates
 * to) and nothing else — the dependency edge is one-way (AffiliateModule →
 * InvolveModule), so there is no import cycle. As more networks land, their
 * adapters get registered in the AFFILIATE_PROVIDERS factory below.
 *
 * Impact is registered as a gated skeleton: mint/postback stay closed until
 * ≥1 Active Impact contract (see ImpactAffiliateProvider / knowledge note).
 *
 * Only the registry is exported; consumers (offer sync cron, admin commission
 * refresh, tasks controller) depend on the registry, never on a concrete
 * network adapter.
 */
@Module({
  imports: [
    InvolveModule,
    OptimiseModule,
    AccesstradeModule,
    ImpactModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [AffiliateController],
  providers: [
    InvolveAffiliateProvider,
    OptimiseAffiliateProvider,
    AccesstradeAffiliateProvider,
    ImpactAffiliateProvider,
    {
      provide: AFFILIATE_PROVIDERS,
      useFactory: (
        involve: InvolveAffiliateProvider,
        optimise: OptimiseAffiliateProvider,
        accesstrade: AccesstradeAffiliateProvider,
        impact: ImpactAffiliateProvider,
      ) => [involve, optimise, accesstrade, impact],
      inject: [
        InvolveAffiliateProvider,
        OptimiseAffiliateProvider,
        AccesstradeAffiliateProvider,
        ImpactAffiliateProvider,
      ],
    },
    AffiliateProviderRegistry,
    AffiliateTrackingService,
    JwtService,
    RateLimitGuard,
  ],

  exports: [AffiliateProviderRegistry],
})
export class AffiliateModule {}
