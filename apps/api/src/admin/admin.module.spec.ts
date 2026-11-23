import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AdminModule } from 'src/admin/admin.module';
import { MissingOrderPartnerTracer } from 'src/admin/missing-orders/missing-order-partner-tracer.service';
import { AdminInviteService } from 'src/admin/admin-invite.service';
import { AdminLoginLockout } from 'src/admin/user-admin/admin-login-lockout';
import { UserAdminService } from 'src/admin/user-admin/user-admin-service';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { QuestOutbox } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { QuestTaskProgress } from 'src/quest-task-engine/schemas/quest-task-progress.schema';
import { ReferralAttributionRepairService } from 'src/admin/referrals/referral-attribution-repair.service';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { UserModule } from 'src/user/user.module';
import { UserService } from 'src/user/user.service';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { WalletAdjustment } from './wallets/schemas/wallet-adjustment.schema';
import { WalletsService } from './wallets/wallets.service';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from './rewards/schemas/reward-key.schema';
import { User } from 'src/user/schemas/user.schema';
import { MemberLookupController } from './member-lookup/member-lookup.controller';
import { MemberLookupService } from './member-lookup/member-lookup.service';
import { AdminLookupController } from './lookup/admin-lookup.controller';
import { ADMIN_LOOKUP_PORT_PROVIDER } from './lookup/admin-lookup.mongo.adapter';
import { AdminLookupService } from './lookup/admin-lookup.service';
import { MEMBER_SUMMARY_PORT_PROVIDER } from './member-summary/member-summary.mongo.adapter';
import { WITHDRAWAL_DETAIL_PORT_PROVIDER } from './withdrawal-detail/withdrawal-detail.mongo.adapter';
import { MEMBERSHIP_SUMMARY_PORT_PROVIDER } from './membership/membership-summary.mongo.adapter';
import { MembershipSummaryService } from './membership/membership-summary.service';
import { Membership } from './membership/schemas/membership.schema';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { AdminActivityModule } from './activity/admin-activity.module';
import { ProgramTakeoverService } from './brand-pages/program-takeover';
import { BRAND_PAGES_PORT_PROVIDER } from './brand-pages/brand-pages.mongo.adapter';
import { BrandPagesService } from './brand-pages/brand-pages.service';
import { MainLinkAutoPickCron } from './brand-pages/main-link-auto-pick.cron';
import { Brand } from 'src/brand/schemas/brand.schema';
import { TRANSACTIONS_PORT_PROVIDER } from './transactions/transactions.mongo.adapter';
import { TransactionsService } from './transactions/transactions.service';
import { AdminActivityEvent } from './activity/schemas/admin-activity-event.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

/**
 * Boot guard. AdminModule used to re-provide UserService without registering
 * every model UserService injects. Adding QuestTaskActivity to UserService
 * then crashed Railway bootstrap with UnknownDependenciesException in
 * AdminModule — the previous SUCCESS deploy stayed online while promote failed.
 */
describe('AdminModule UserService wiring', () => {
  it('imports UserModule instead of re-providing UserService', () => {
    expect(importsOf(AdminModule)).toContain(UserModule);
    expect(providersOf(AdminModule)).not.toContain(UserService);
  });
});

const featureModelTokens = (): unknown[] =>
  importsOf(AdminModule).flatMap((imported) =>
    (
      (imported as { providers?: Array<{ provide?: unknown }> }).providers ?? []
    ).map((provider) => provider.provide),
  );

/**
 * Boot guard for the claim tracer: it reads through the missing-orders port
 * (#6402 Part 34), and the port's adapter injects these four models, the
 * activation-event model among them, which AdminModule must register itself.
 * The adapter takes them as optional, so a missing registration would not
 * stop the boot and would fail at the first claim trace instead: this test is
 * what stops it.
 */
describe('AdminModule missing-order tracer wiring', () => {
  it('provides MissingOrderPartnerTracer, and registers every model its port adapter reads', () => {
    expect(providersOf(AdminModule)).toContain(MissingOrderPartnerTracer);
    for (const name of [
      Offer.name,
      Deeplink.name,
      GototrackActivationEvent.name,
      TrackingTap.name,
    ]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});

/**
 * #3114: WalletsService takes Offer and MissionOrder @Optional(), so a missing
 * registration would not stop the boot. A compensation then fails closed with
 * 503 instead of naming its order. WalletAdjustment is the ledger it writes.
 * #5484 review: every credit reads the two reward key models; without them
 * every credit fails closed.
 */
describe('AdminModule compensation wiring', () => {
  it('provides WalletsService with the Offer, MissionOrder, WalletAdjustment and reward key models', () => {
    expect(providersOf(AdminModule)).toContain(WalletsService);
    for (const name of [
      Offer.name,
      MissionOrder.name,
      WalletAdjustment.name,
      RewardKeyRefusal.name,
      RewardKeyRelease.name,
    ]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});

/*
 * #2819 — ReferralsService takes the quest outbox as @Optional, so a missing
 * registration would not stop the boot. It would silently approve claims that
 * pay the inviter cash and never queue their join points, which is the gap the
 * injection exists to close.
 */
describe('AdminModule referral claim approval wiring', () => {
  it('registers the quest outbox the claim approval queues join points on', () => {
    expect(featureModelTokens()).toContain(getModelToken(QuestOutbox.name));
  });
});

/*
 * #2608 D17 — the inviter repair queues join points on the quest outbox, and
 * its undo reads quest progress. Both are plain constructor dependencies, so a
 * missing registration stops the boot; this test names the cause.
 */
describe('AdminModule inviter repair wiring', () => {
  it('registers the quest outbox and the quest progress models the repair uses', () => {
    expect(providersOf(AdminModule)).toContain(
      ReferralAttributionRepairService,
    );
    for (const name of [QuestOutbox.name, QuestTaskProgress.name]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});

/*
 * FE-1 — UserAdminService takes the login lockout as a plain constructor
 * dependency, so this registration is what makes Nest refuse to boot without
 * the per-account backoff instead of running login unthrottled.
 */
describe('AdminModule admin login backoff wiring', () => {
  it('provides the login lockout beside UserAdminService', () => {
    expect(providersOf(AdminModule)).toContain(UserAdminService);
    expect(providersOf(AdminModule)).toContain(AdminLoginLockout);
    const injected = Reflect.getMetadata(
      'design:paramtypes',
      UserAdminService,
    ) as unknown[];
    expect(injected).toContain(AdminLoginLockout);
  });

  it('lets a password reset clear the backoff', () => {
    const injected = Reflect.getMetadata(
      'design:paramtypes',
      AdminInviteService,
    ) as unknown[];
    expect(injected).toContain(AdminLoginLockout);
  });
});

/*
 * #4363 (BE-05): the member lookup. Its service injects the User model, which
 * AdminModule registers itself, so a missing provider stops the boot; this
 * names the cause. (The route inventory boots in preview mode, which does not
 * build providers.)
 */
describe('AdminModule member lookup wiring', () => {
  it('lists the lookup controller, provides its service and registers the User model', () => {
    expect(
      (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminModule) as
        unknown[] | undefined) ?? [],
    ).toContain(MemberLookupController);
    expect(providersOf(AdminModule)).toContain(MemberLookupService);
    expect(featureModelTokens()).toContain(getModelToken(User.name));
  });
});

/*
 * #5796 slice 2: the command palette lookup. Its service injects the User,
 * Conversion, Withdraw and MissionOrder models, which AdminModule registers
 * itself, so a missing provider stops the boot; this names the cause.
 */
describe('AdminModule palette lookup wiring', () => {
  it('lists the lookup controller, provides its service and registers every model it reads', () => {
    expect(
      (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminModule) as
        unknown[] | undefined) ?? [],
    ).toContain(AdminLookupController);
    expect(providersOf(AdminModule)).toContain(AdminLookupService);
    for (const name of [
      User.name,
      Conversion.name,
      Withdraw.name,
      MissionOrder.name,
    ]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});

/*
 * #6402 Part 6: the member summary, the palette lookup and the withdrawal
 * detail read through their ports. A missing port provider stops the boot;
 * this names the cause.
 */
describe('AdminModule member read ports (#6402 Part 6)', () => {
  it('provides the member summary, palette lookup and withdrawal detail ports', () => {
    expect(providersOf(AdminModule)).toEqual(
      expect.arrayContaining([
        MEMBER_SUMMARY_PORT_PROVIDER,
        ADMIN_LOOKUP_PORT_PROVIDER,
        WITHDRAWAL_DETAIL_PORT_PROVIDER,
      ]),
    );
  });
});

/*
 * #4361 (BE-02, page 26): the membership summary. It reads the Membership and
 * GoGoPass billing ledger models through its port's adapter (#6402 Part 21b)
 * and the User model through UserReadPort. AdminModule must
 * register the ledger model itself: GoGoPassBillingLedgerDataModule keeps its
 * own registration to itself. A missing one stops the boot; this names it.
 */
describe('AdminModule membership summary wiring', () => {
  it('provides the summary service and registers every model it reads', () => {
    expect(providersOf(AdminModule)).toContain(MembershipSummaryService);
    expect(providersOf(AdminModule)).toContain(
      MEMBERSHIP_SUMMARY_PORT_PROVIDER,
    );
    for (const name of [
      Membership.name,
      User.name,
      GoGoPassBillingEvent.name,
    ]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});

/*
 * #4537: the takeover line. The API and the worker both boot AdminModule, so
 * providing the service here is what makes it hear a partner pause in the
 * worker and an admin switch-off in the API. It injects the Offer and Brand
 * models and the activity log.
 */
describe('AdminModule program takeover wiring', () => {
  it('provides ProgramTakeoverService with the Offer and Brand models and the activity log', () => {
    expect(providersOf(AdminModule)).toContain(ProgramTakeoverService);
    expect(importsOf(AdminModule)).toContain(AdminActivityModule);
    for (const name of [Offer.name, Brand.name]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});

/*
 * #3883: the daily auto-pick. Like the takeover sweep it runs on the stack that
 * owns the crons (the worker), which boots AdminModule, so it is provided
 * here, beside the brand pages service whose save it reuses, with the Offer
 * model it reads the candidates from.
 */
describe('AdminModule main-link auto-pick wiring', () => {
  it('provides MainLinkAutoPickCron with the brand pages service and the Offer model', () => {
    expect(providersOf(AdminModule)).toContain(MainLinkAutoPickCron);
    expect(providersOf(AdminModule)).toContain(BrandPagesService);
    expect(featureModelTokens()).toContain(getModelToken(Offer.name));
  });
});

/*
 * #6402 Part 40a: BrandPagesService reads and writes through BrandPagesPort.
 * The API and the worker both boot AdminModule; a missing port provider
 * stops the boot, and this names the cause. The adapter injects the Offer,
 * Brand, Coupon and FeeRate models, so AdminModule registers each.
 */
describe('AdminModule brand pages port (#6402 Part 40a)', () => {
  it('provides the brand pages port beside the service, with every model its adapter injects', () => {
    expect(providersOf(AdminModule)).toEqual(
      expect.arrayContaining([BrandPagesService, BRAND_PAGES_PORT_PROVIDER]),
    );
    for (const name of [Offer.name, Brand.name, Coupon.name, FeeRate.name]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});

/*
 * #5341 review round 1: the Transactions personal-data check names a
 * MyCashback buyer by their account and the member who linked it.
 *
 * #6405 Part 2: TransactionsService reads and writes through
 * TransactionsPort, whose adapter injects the Conversion, Withdraw,
 * UserMyCashback and AdminActivityEvent models (the last for the flag-market
 * backfill's events). AdminActivityModule registers its own model but exports
 * only its service, so AdminModule registers it too. The User model is no
 * longer the service's: since #6660 (#6399 Part 0c) it reads members through
 * UserReadPort. A missing provider or registration stops the boot, and this
 * names the cause.
 */
describe('AdminModule transactions wiring', () => {
  it('provides TransactionsService and its port, and registers every model the adapter injects', () => {
    expect(providersOf(AdminModule)).toEqual(
      expect.arrayContaining([TransactionsService, TRANSACTIONS_PORT_PROVIDER]),
    );
    for (const name of [
      Conversion.name,
      Withdraw.name,
      UserMyCashback.name,
      AdminActivityEvent.name,
    ]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});
