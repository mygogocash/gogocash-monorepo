import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module';
import { RateLimitSharedModule } from './auth/rate-limit-shared.module';
import { AuthProviderAvailabilityModule } from './auth-provider-availability/auth-provider-availability.module';
import { AdminModule } from './admin/admin.module';
import envConfig from './config/env.config';
import { MongooseModule } from '@nestjs/mongoose';
import { UserModule } from './user/user.module';
import { OfferModule } from './offer/offer.module';
import { BrandModule } from './brand/brand.module';
import { WithdrawModule } from './withdraw/withdraw.module';
import { GoogleDriveModule } from './google-drive/google-drive.module';
import { PointModule } from './point/point.module';
import { TelegramBotModule } from './telegram-bot/telegram-bot.module';
import { ScheduleModule } from '@nestjs/schedule';
import { AnalyticsModule } from './analytics/analytics.module';
import { PolicyModule } from './policy/policy.module';
import { GototrackModule } from './gototrack/gototrack.module';
import { CustomerBillingModule } from './customer-billing/customer-billing.module';
import { CatalogModule } from './catalog/catalog.module';
import { InvolveModule } from './involve/involve.module';
import { InvolveXtraModule } from './involve-xtra/involve-xtra.module';
import { SavedModule } from './saved/saved.module';
import { FxModule } from './fx/fx.module';
import { TasksModule } from './tasks/tasks.module';
import { PdpaModule } from './pdpa/pdpa.module';
import { GolinkModule } from './golink/golink.module';
import { CompareModule } from './compare/compare.module';
import { RewardedAdsModule } from './ads/rewarded-ads.module';
import { QuestTaskEngineModule } from './quest-task-engine/quest-task-engine.module';
import { NotificationModule } from './notification/notification.module';
import { AppOpenPopupModule } from './app-open-popup/app-open-popup.module';
import { NotificationCampaignModule } from './notification-campaign/notification-campaign.module';
import { PartnerModule } from './partner/partner.module';
import { SponsorModule } from './sponsor/sponsor.module';
import { LegalDocumentModule } from './legal-documents/legal-document.module';
import { AppChromeModule } from './app-chrome/app-chrome.module';
import { CountriesModule } from './countries/countries.module';
import { HomeLayoutModule } from './home-layout/home-layout.module';
import { MarketAvailabilityModule } from './market-availability/market-availability.module';
import { ProductAccessModule } from './product-access/product-access.module';
import { SpendModule } from './spend/spend.module';
import { SupportInboxModule } from './support-inbox/support-inbox.module';
import { ChannelUsageModule } from './channel-usage/channel-usage.module';
import { PlayIntegrityModule } from './play-integrity/play-integrity.module';
import { DailyCheckinModule } from './daily-checkin/daily-checkin.module';
import { FlashSaleModule } from './flash-sale/flash-sale.module';
import { FloatingWidgetModule } from './floating-widget/floating-widget.module';
import { isTelegramPollerEnabled } from './common/telegram-poller-gate';
import { mongoAppNameOption } from './common/mongo-app-name';
import { legacyWriteFenceConnectionFactory } from './common/migration-write-fence';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { MaintenanceGuard } from './common/maintenance.guard';
import { InboundHoldInterceptor } from './migration/inbound-hold/inbound-hold.interceptor';
import { ShadowReadInterceptor } from './migration/shadow-read/interceptor';

@Module({
  imports: [
    // ScheduleModule stays the in-process scheduler (staging); feature/bug-old's
    // TasksController exposes the same jobs over HTTP as admin break-glass only
    // (hardened behind AuthAdminGuard — see tasks.controller).
    ScheduleModule.forRoot(),
    AnalyticsModule,
    PolicyModule,
    GototrackModule,
    CustomerBillingModule,
    CatalogModule,
    PdpaModule,
    ProductAccessModule,
    SpendModule,
    SupportInboxModule,
    ChannelUsageModule,
    CompareModule,
    RewardedAdsModule,
    GolinkModule,
    QuestTaskEngineModule,
    NotificationModule,
    NotificationCampaignModule,
    AppOpenPopupModule,
    ConfigModule.forRoot({
      load: [envConfig],
    }),
    MongooseModule.forRoot(process.env.MONGO_URI!, {
      // Cloud Run must bind PORT before the startup probe times out; do not block
      // bootstrap on the first Mongo handshake (connect continues in background).
      lazyConnection: true,
      // The driver appName that tells this service's connections apart (#3015).
      ...mongoAppNameOption(process.env.MONGO_URI),
      // Driver write fence (LEGACY_WRITE_FENCE[_MODE]): inert unless configured.
      // Runs once per connection, before any model is built.
      connectionFactory: legacyWriteFenceConnectionFactory,
    }),
    RateLimitSharedModule,
    AuthModule,
    AuthProviderAvailabilityModule,
    MarketAvailabilityModule,
    AppChromeModule,
    HomeLayoutModule,
    CountriesModule,
    AdminModule,
    UserModule,
    OfferModule,
    BrandModule,
    WithdrawModule,
    // Default OFF (PLAY_INTEGRITY_MODE). Also imported by WithdrawModule for
    // its guard; listed here so the challenge route's owner is explicit.
    PlayIntegrityModule,
    // v2 Home engagement. Every server switch is fail-closed and read per
    // request (DAILY_CHECKIN_ENABLED, FLASH_SALE_ENABLED,
    // FLOATING_WIDGET_ENABLED), so these boot dark. RewardedAdsModule also
    // imports DailyCheckinModule for the ad boost; listing it here keeps the
    // Daily Rewards routes' owner explicit. The More feed (HOME_FEED_ENABLED)
    // rides on OfferModule.
    DailyCheckinModule,
    FlashSaleModule,
    FloatingWidgetModule,
    GoogleDriveModule,
    PointModule,
    // Poller ownership is separate from token presence: the web service keeps
    // TELEGRAM_BOT_TOKEN for Mini App initData verification but sets
    // TELEGRAM_POLLER_ENABLED=false; only the worker runs the getUpdates
    // poller. See common/telegram-poller-gate.
    ...(isTelegramPollerEnabled() ? [TelegramBotModule] : []),
    // #3097 — Mongo last-good FX rates for convertToUSD / withdraw.fetchRate.
    // Global; must load before Involve/Withdraw callers need a cold-cache hit.
    FxModule,
    InvolveModule,
    InvolveXtraModule,
    // Saved shops and saved products (`/saved/...`); joins Xtra shop rows.
    SavedModule,
    TasksModule,
    PartnerModule,
    SponsorModule,
    LegalDocumentModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // The migration freeze's maintenance window (#3040). Global, so it runs
    // before every route guard; inert unless MAINTENANCE_MODE_ENABLED=1.
    { provide: APP_GUARD, useClass: MaintenanceGuard },
    // Inbound hold (#3011 X5). Inert unless INBOUND_HOLD_ENABLED=1.
    // useFactory so Nest does not try to inject the store/env ctor args.
    {
      provide: APP_INTERCEPTOR,
      useFactory: () => new InboundHoldInterceptor(),
    },
    // Shadow reads (#3011 §9.5). Inert unless DB_SHADOW=postgres and a
    // ShadowBackend is injected; product Nest ships with a null backend.
    {
      provide: APP_INTERCEPTOR,
      useFactory: () => new ShadowReadInterceptor(null),
    },
  ],
})
export class AppModule {}
