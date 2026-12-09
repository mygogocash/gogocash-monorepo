import {
  type DynamicModule,
  Global,
  Module,
  type OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module';
import { RateLimitSharedModule } from './auth/rate-limit-shared.module';
import { AuthProviderAvailabilityModule } from './auth-provider-availability/auth-provider-availability.module';
import { AdminModule } from './admin/admin.module';
import { AdminGuardAccountsModule } from './admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from './auth/member-guard-accounts.module';
import { ReauthProofDataModule } from './auth/reauth-proof-data.module';
import envConfig from './config/env.config';
import { getConnectionToken, InjectConnection } from '@nestjs/mongoose';
import * as mongoose from 'mongoose';
import { resolveDataStoreConfig } from './config/data-store.config';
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
import { SavedModule } from './saved/saved.module';
import { CatalogModule } from './catalog/catalog.module';
import { InvolveModule } from './involve/involve.module';
import { InvolveXtraModule } from './involve-xtra/involve-xtra.module';
import { ShopLinksMemberModule } from './shop-links/shop-links-member.module';
import { FxModule } from './fx/fx.module';
import { TasksModule } from './tasks/tasks.module';
import { PdpaModule } from './pdpa/pdpa.module';
import { GolinkModule } from './golink/golink.module';
import { CompareModule } from './compare/compare.module';
import { RewardedAdsModule } from './ads/rewarded-ads.module';
import { QuestTaskEngineModule } from './quest-task-engine/quest-task-engine.module';
import { NotificationModule } from './notification/notification.module';
import { WelcomeEmailModule } from './notification/welcome-email.module';
import { ResendWebhookModule } from './email/resend-webhook/resend-webhook.module';
import { AppOpenPopupModule } from './app-open-popup/app-open-popup.module';
import { NotificationCampaignModule } from './notification-campaign/notification-campaign.module';
import { PartnerModule } from './partner/partner.module';
import { ShareModule } from './share/share.module';
import { SponsorModule } from './sponsor/sponsor.module';
import { LegalDocumentModule } from './legal-documents/legal-document.module';
import { AppChromeModule } from './app-chrome/app-chrome.module';
import { CountriesModule } from './countries/countries.module';
import { HomeLayoutModule } from './home-layout/home-layout.module';
import { MarketAvailabilityModule } from './market-availability/market-availability.module';
import { ProblemReportModule } from './problem-report/problem-report.module';
import { ProductAccessModule } from './product-access/product-access.module';
import { SupportInboxModule } from './support-inbox/support-inbox.module';
import { PlayIntegrityModule } from './play-integrity/play-integrity.module';
import { DailyCheckinModule } from './daily-checkin/daily-checkin.module';
import { FlashSaleModule } from './flash-sale/flash-sale.module';
import { FloatingWidgetModule } from './floating-widget/floating-widget.module';
import { isTelegramPollerEnabled } from './common/telegram-poller-gate';
import { ShutdownModule } from './common/shutdown/shutdown.module';
import { DataAccessModule } from './data-access/data-access.module';
import { PostgresExpirySweepModule } from './data-access/postgres/expiry-sweep/postgres-expiry-sweep.module';

/**
 * Provides the global default Mongoose connection token (`getConnectionToken()`).
 * In `DATA_STORE=postgres` mode we return a dormant 0-arg connection with
 * `autoIndex: false` so every `MongooseModule.forFeature(...)` model provider still
 * resolves for DI without dialing MongoDB, requiring `MONGO_URI`, or emitting
 * background `MongoServerSelectionError` rejections when MongoDB is unreachable.
 * In `DATA_STORE=mongo` mode this keeps the non-blocking `createConnection(MONGO_URI)`
 * behaviour so boot never waits on the initial Mongo handshake.
 */
@Global()
@Module({})
class AppMongooseConnectionModule implements OnApplicationShutdown {
  constructor(
    @Optional()
    @InjectConnection()
    private readonly connection?: mongoose.Connection,
  ) {}

  static forRoot(): DynamicModule {
    return {
      module: AppMongooseConnectionModule,
      providers: [
        {
          provide: getConnectionToken(),
          useFactory: (): mongoose.Connection => {
            if (resolveDataStoreConfig(process.env).store === 'postgres') {
              const dormant = mongoose.createConnection();
              dormant.set('autoIndex', false);
              return dormant;
            }
            return mongoose.createConnection(process.env.MONGO_URI!);
          },
        },
      ],
      exports: [getConnectionToken()],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.connection && typeof this.connection.close === 'function') {
      await this.connection.close();
    }
  }
}

@Module({
  imports: [
    // #4193: counts running HTTP handlers, so a deploy drains them before
    // MongoDB closes.
    ShutdownModule,
    // ScheduleModule stays the in-process scheduler (staging); feature/bug-old's
    // TasksController exposes the same jobs over HTTP as admin break-glass only
    // (hardened behind AuthAdminGuard — see tasks.controller).
    ScheduleModule.forRoot(),
    AnalyticsModule,
    PolicyModule,
    GototrackModule,
    CustomerBillingModule,
    // Saved shops and saved products (`/saved/...`); joins Xtra shop rows.
    SavedModule,
    CatalogModule,
    PdpaModule,
    ProductAccessModule,
    ProblemReportModule,
    SupportInboxModule,
    CompareModule,
    RewardedAdsModule,
    GolinkModule,
    QuestTaskEngineModule,
    NotificationModule,
    // #5726 slice 5.6: the welcome email service, global (see its module).
    WelcomeEmailModule,
    NotificationCampaignModule,
    // #5724 slice 3.1: POST /webhooks/resend, fail-closed behind
    // RESEND_WEBHOOK_ENABLED (only the literal 1 opens it).
    ResendWebhookModule,
    AppOpenPopupModule,
    ConfigModule.forRoot({
      load: [envConfig],
    }),
    AppMongooseConnectionModule.forRoot(),
    // Startup/readiness Postgres pool for AppController & shared modules.
    DataAccessModule,
    RateLimitSharedModule,
    AuthModule,
    AuthProviderAvailabilityModule,
    MarketAvailabilityModule,
    AppChromeModule,
    HomeLayoutModule,
    CountriesModule,
    // #6402 Part 15: the admin auth guard's port, global, so each of the 30
    // modules that list AuthAdminGuard gets it with no change of its own.
    AdminGuardAccountsModule,
    // #6399 Part 5: the re-authentication proof port, global, for AuthModule
    // and the founder-locked WithdrawModule, which both list ReauthProofService.
    ReauthProofDataModule,
    // #6399 Part 10: the member auth guard's port, global, so each module that
    // lists FirebaseAuthGuard or guards a route with it gets it unchanged.
    MemberGuardAccountsModule,
    AdminModule,
    UserModule,
    OfferModule,
    BrandModule,
    WithdrawModule,
    // Default OFF (PLAY_INTEGRITY_MODE). Also imported by WithdrawModule for
    // its guard; listed here so the challenge route's owner is explicit.
    PlayIntegrityModule,
    // v2 Home engagement (design mix). Every server switch is fail-closed and
    // read per request (DAILY_CHECKIN_ENABLED, FLASH_SALE_ENABLED,
    // FLOATING_WIDGET_ENABLED), so these boot dark. The More feed
    // (HOME_FEED_ENABLED) rides on OfferModule.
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
    // #3097 — Mongo last-good FX rates for the shared helpers (convertToUSD at
    // ingest, withdraw.fetchRate's cold fallback) and the no-rate ops alert.
    FxModule,
    InvolveModule,
    InvolveXtraModule,
    ShopLinksMemberModule,
    TasksModule,
    PartnerModule,
    SponsorModule,
    // Smart links `/share/{q,s,i}/...` and their Open Graph images.
    ShareModule,
    LegalDocumentModule,
    PostgresExpirySweepModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
