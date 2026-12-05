import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import { AdminModule } from 'src/admin/admin.module';
import { AppModule } from 'src/app.module';
import { AuthController } from 'src/auth/auth.controller';
import { AuthModule } from 'src/auth/auth.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { EmailService } from 'src/email/email.service';
import { InvolveModule } from 'src/involve/involve.module';
import { TelegramBotModule } from 'src/telegram-bot/telegram-bot.module';
import { PointModule } from 'src/point/point.module';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import { TasksModule } from 'src/tasks/tasks.module';
import { User } from 'src/user/schemas/user.schema';
import { WithdrawModule } from 'src/withdraw/withdraw.module';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { NotificationController } from './notification.controller';
import { NotificationModule } from './notification.module';
import { NotificationSkipCounterModule } from './notification-skip-counter.module';
import { NotificationSkipCounterService } from './notification-skip-counter.service';
import { NotificationSkipCount } from './schemas/notification-skip-count.schema';
import { NotificationPreferenceService } from './notification-preference.service';
import { NotificationService } from './notification.service';
import { ExpoPushReceipt } from './schemas/expo-push-receipt.schema';
import { NotificationDelivery } from './schemas/notification-delivery.schema';
import { NotificationPreference } from './schemas/notification-preference.schema';
import { PushDevice } from './schemas/push-device.schema';
import { PushOutbox } from './schemas/push-outbox.schema';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

/**
 * Boot guard. Injecting NotificationService into a module that does not import
 * NotificationModule fails Nest bootstrap with UnknownDependenciesException —
 * which in this repo means a failed Cloud Run / Railway health check, not a
 * local error. These assertions are cheap; the outage is not.
 */
describe('NotificationModule wiring', () => {
  it('is registered on the root AppModule so the HTTP routes exist', () => {
    expect(importsOf(AppModule)).toContain(NotificationModule);
  });

  it.each([
    ['WithdrawModule', WithdrawModule],
    ['TasksModule', TasksModule],
    ['PointModule', PointModule],
    // AdminModule provides WithdrawService directly (not just via WithdrawModule),
    // so it needs NotificationModule too. It was missing from this list, and the
    // staging api went down with UnknownDependenciesException on WithdrawService
    // (index 16, NotificationService) — the exact outage this file guards against.
    ['AdminModule', AdminModule],
  ])(
    '%s injects NotificationService, so it imports NotificationModule',
    (_name, mod) => {
      expect(importsOf(mod)).toContain(NotificationModule);
    },
  );

  // The hand-maintained list above only covers modules someone remembered to add
  // — which is how AdminModule slipped through. This derives the requirement
  // instead: ANY module that provides a NotificationService-injecting service
  // must import NotificationModule, so a new one cannot be forgotten.
  it('every module providing WithdrawService imports NotificationModule', () => {
    const providersOf = (mod: unknown): unknown[] =>
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

    const candidates: ReadonlyArray<readonly [string, unknown]> = [
      ['AdminModule', AdminModule],
      ['WithdrawModule', WithdrawModule],
      ['TasksModule', TasksModule],
    ];

    const offenders = candidates
      .filter(([, mod]) => providersOf(mod).includes(WithdrawService))
      .filter(([, mod]) => !importsOf(mod).includes(NotificationModule))
      .map(([name]) => name);

    expect(offenders).toEqual([]);
  });

  // Same lesson, applied to the OTHER hard dependency on NotificationService.
  // AuthController injects it non-optionally for the security.new_sign_in alert,
  // so any module that declares the controller — not just AuthModule — brings the
  // same UnknownDependenciesException that took staging down in #827.
  it('every module declaring AuthController imports NotificationModule', () => {
    const controllersOf = (mod: unknown): unknown[] =>
      (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, mod) as unknown[]) ??
      [];

    const candidates: ReadonlyArray<readonly [string, unknown]> = [
      ['AuthModule', AuthModule],
      ['AppModule', AppModule],
      ['TelegramBotModule', TelegramBotModule],
    ];

    const offenders = candidates
      .filter(([, mod]) => controllersOf(mod).includes(AuthController))
      .filter(([, mod]) => !importsOf(mod).includes(NotificationModule))
      .map(([name]) => name);

    expect(offenders).toEqual([]);
  });

  /**
   * These three inject NotificationService with `@Optional()`, so a missing
   * import does NOT crash bootstrap the way AdminModule's did — the notification
   * simply never fires and nothing anywhere says so. A silent dead feature will
   * not be caught by a health check, which is exactly why they need their own
   * assertion rather than relying on Nest to complain.
   */
  it.each([
    ['InvolveModule (cashback.tracked)', InvolveModule],
    ['QuestTaskEngineModule (quest.points_earned)', QuestTaskEngineModule],
    ['AuthModule (security.new_sign_in)', AuthModule],
    // AdminService (bank-transfer approval) injects it optionally too.
    ['AdminModule (withdrawal.approved)', AdminModule],
  ])(
    '%s optionally injects NotificationService, so it must import NotificationModule',
    (_name, mod) => {
      expect(importsOf(mod)).toContain(NotificationModule);
    },
  );

  // #5813: `NotificationService` takes the skip counter as `@Optional()`, so a
  // missing import would not fail bootstrap: skipped sends would just never
  // be counted. This is the assertion that says so.
  it('imports the skip counter module, so the sends it skips are counted (#5813)', () => {
    expect(importsOf(NotificationModule)).toContain(
      NotificationSkipCounterModule,
    );
  });

  it('resolves its own providers with the mongoose models and mail transport stubbed', async () => {
    const model = {
      findById: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn(),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [MemberGuardAccountsModule, NotificationModule],
    })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(getModelToken(User.name))
      .useValue(model)
      .overrideProvider(getModelToken(NotificationPreference.name))
      .useValue(model)
      .overrideProvider(getModelToken(NotificationDelivery.name))
      .useValue(model)
      // The push collections. Unstubbed, Nest tries to build a real Mongoose
      // model and fails on DatabaseConnection — the same way it would in a
      // deploy, which is what this assertion is for.
      .overrideProvider(getModelToken(PushDevice.name))
      .useValue(model)
      .overrideProvider(getModelToken(PushOutbox.name))
      .useValue(model)
      .overrideProvider(getModelToken(ExpoPushReceipt.name))
      .useValue(model)
      // #5813: the skip counter's model, from NotificationSkipCounterModule.
      .overrideProvider(getModelToken(NotificationSkipCount.name))
      .useValue(model)
      .overrideProvider(EmailService)
      .useValue({ sendEmail: jest.fn() })
      .compile();

    expect(moduleRef.get(NotificationService)).toBeInstanceOf(
      NotificationService,
    );
    // #5813: the counter is `@Optional()`, so a module that failed to provide
    // it would boot and count nothing. It must actually have arrived, and it
    // must be the one the module exports.
    expect(
      (
        moduleRef.get(NotificationService) as unknown as {
          skipCounter?: unknown;
        }
      ).skipCounter,
    ).toBeInstanceOf(NotificationSkipCounterService);
    expect(
      (
        moduleRef.get(NotificationService) as unknown as {
          skipCounter?: unknown;
        }
      ).skipCounter,
    ).toBe(moduleRef.get(NotificationSkipCounterService, { strict: false }));
    expect(moduleRef.get(NotificationPreferenceService)).toBeInstanceOf(
      NotificationPreferenceService,
    );
    expect(moduleRef.get(NotificationController)).toBeInstanceOf(
      NotificationController,
    );
  });
});
