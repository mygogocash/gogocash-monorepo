import { Injectable, Module, Optional } from '@nestjs/common';
import {
  GLOBAL_MODULE_METADATA,
  MODULE_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import { AppModule } from 'src/app.module';
import { AuthController } from 'src/auth/auth.controller';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { EmailService } from 'src/email/email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { User } from 'src/user/schemas/user.schema';
import { UserController } from 'src/user/user.controller';
import { NotificationModule } from './notification.module';
import { NotificationService } from './notification.service';
import { ExpoPushReceipt } from './schemas/expo-push-receipt.schema';
import { NotificationDelivery } from './schemas/notification-delivery.schema';
import { NotificationPreference } from './schemas/notification-preference.schema';
import { NotificationSkipCount } from './schemas/notification-skip-count.schema';
import { PushDevice } from './schemas/push-device.schema';
import { PushOutbox } from './schemas/push-outbox.schema';
import { WelcomeEmailModule } from './welcome-email.module';
import { WelcomeEmailService } from './welcome-email.service';

/**
 * #5726 slice 5.6: how the welcome email reaches the two controllers that start
 * it. Both take `WelcomeEmailService` as an `@Optional()` last argument, so a
 * wiring mistake would not fail the boot: the welcome would just never send,
 * and nothing anywhere would say so. A health check cannot see that, so this
 * spec does, from both ends.
 *
 * `UserModule` does not import `NotificationModule` on purpose (see
 * `welcome-email.module.ts`), which is why the service comes through a global
 * module and why "a module that does not import it still gets it" is the test
 * that matters most here.
 */
const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

/** Stands for a controller in a module that does NOT import WelcomeEmailModule. */
@Injectable()
class Probe {
  constructor(@Optional() readonly welcome?: WelcomeEmailService) {}
}

@Module({ providers: [Probe] })
class ProbeModule {}

async function compile(extraImports: unknown[] = []): Promise<TestingModule> {
  const model = { findById: jest.fn(), findOne: jest.fn(), create: jest.fn() };
  return Test.createTestingModule({
    imports: [
      MemberGuardAccountsModule,
      WelcomeEmailModule,
      ...(extraImports as never[]),
    ],
  })
    .overrideGuard(TermsAcceptanceGuard)
    .useValue({ canActivate: () => true })
    .overrideProvider(getModelToken(User.name))
    .useValue(model)
    .overrideProvider(getModelToken(NotificationPreference.name))
    .useValue(model)
    .overrideProvider(getModelToken(NotificationDelivery.name))
    .useValue(model)
    .overrideProvider(getModelToken(PushDevice.name))
    .useValue(model)
    .overrideProvider(getModelToken(PushOutbox.name))
    .useValue(model)
    .overrideProvider(getModelToken(ExpoPushReceipt.name))
    .useValue(model)
    .overrideProvider(getModelToken(NotificationSkipCount.name))
    .useValue(model)
    .overrideProvider(EmailService)
    .useValue({ sendEmail: jest.fn() })
    .compile();
}

describe('WelcomeEmailModule wiring (#5726 slice 5.6)', () => {
  it('is registered on the root AppModule, so the running API has the service', () => {
    expect(importsOf(AppModule)).toContain(WelcomeEmailModule);
  });

  it('is global, provides and exports only the welcome email service, and sends through the notification module', () => {
    expect(
      Reflect.getMetadata(GLOBAL_MODULE_METADATA, WelcomeEmailModule),
    ).toBe(true);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, WelcomeEmailModule),
    ).toEqual([WelcomeEmailService]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, WelcomeEmailModule),
    ).toEqual([WelcomeEmailService]);
    expect(importsOf(WelcomeEmailModule)).toContain(NotificationModule);
  });

  it('given a module that does not import it > then its controllers still receive the service', async () => {
    const moduleRef = await compile([ProbeModule]);

    const probe = moduleRef.get(Probe, { strict: false });

    expect(probe.welcome).toBeInstanceOf(WelcomeEmailService);
  });

  it('resolves in the real module graph, sending through the one dispatcher the notification module exports', async () => {
    const moduleRef = await compile();

    const service = moduleRef.get(WelcomeEmailService);

    expect(service).toBeInstanceOf(WelcomeEmailService);
    expect(
      (service as unknown as { notifications: unknown }).notifications,
    ).toBe(moduleRef.get(NotificationService, { strict: false }));
  });

  it.each([
    ['AuthController (the email link)', AuthController],
    ['UserController (the language sync)', UserController],
  ])(
    '%s asks for exactly the welcome email service, as an optional last argument',
    (_name, controller) => {
      const paramTypes = Reflect.getMetadata(
        'design:paramtypes',
        controller,
      ) as unknown[];
      const optional = (Reflect.getMetadata(
        'optional:paramtypes',
        controller,
      ) ?? []) as number[];
      const last = paramTypes.length - 1;

      expect(paramTypes[last]).toBe(WelcomeEmailService);
      expect(optional).toContain(last);
    },
  );
});
