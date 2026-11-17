import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { EmailService } from '../email/email.service';
import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import { NotificationModule } from '../notification/notification.module';
import { NotificationPreferenceService } from '../notification/notification-preference.service';
import { PushDispatcherService } from '../notification/push-dispatcher.service';

import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { SupportThread } from './schemas/support-thread.schema';
import { SupportChatContextService } from './support-chat-context.service';
import { SupportChatController } from './support-chat.controller';
import { SupportChatService } from './support-chat.service';
import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesPort } from './support-inbox-notes.port';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { SupportInboxModule } from './support-inbox.module';
import { SupportInboxService } from './support-inbox.service';
import { SupportRetentionCron } from './support-retention.cron';
import { MongoSupportRetentionAdapter } from './support-retention.mongo.adapter';
import { SupportRetentionPort } from './support-retention.port';
import { SupportRetentionService } from './support-retention.service';
import { SupportWakePushService } from './support-wake-push';
import { MongoSupportWakePushAdapter } from './support-wake-push.mongo.adapter';
import { SupportWakePushPort } from './support-wake-push.port';

/**
 * S10 boot guard: the in-app chat wiring must resolve in Nest, and the new
 * NotificationModule import must not create a module cycle (a cycle would
 * need forwardRef and fails bootstrap with an undefined import otherwise).
 */

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];
const exportsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.EXPORTS, mod) as unknown[]) ?? [];

/** Every static module class reachable through `imports` (dynamic modules unwrapped). */
function reachable(from: unknown): Set<unknown> {
  const seen = new Set<unknown>();
  const stack = [...importsOf(from)];
  while (stack.length) {
    let next = stack.pop() as
      { module?: unknown; forwardRef?: () => unknown } | undefined;
    if (!next) continue;
    if (typeof next === 'object' && typeof next.forwardRef === 'function') {
      next = next.forwardRef() as typeof next;
    }
    const mod =
      typeof next === 'object' && next && 'module' in next ? next.module : next;
    if (!mod || seen.has(mod)) continue;
    seen.add(mod);
    stack.push(...importsOf(mod));
  }
  return seen;
}

describe('SupportInboxModule wiring (S10)', () => {
  it('imports NotificationModule for the wake push, and NotificationModule exports the preference service', () => {
    expect(importsOf(SupportInboxModule)).toContain(NotificationModule);
    expect(exportsOf(NotificationModule)).toEqual(
      expect.arrayContaining([
        NotificationPreferenceService,
        PushDispatcherService,
      ]),
    );
  });

  it('registers the member controller and the chat providers', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, SupportInboxModule),
    ).toContain(SupportChatController);
    expect(providersOf(SupportInboxModule)).toEqual(
      expect.arrayContaining([
        SupportChatService,
        SupportChatContextService,
        SupportWakePushService,
      ]),
    );
  });

  // #4273 slice 2: the notes controller's static `saved-replies` and
  // `members` paths are matched before the chat routes' `:threadId`.
  it('registers the notes controller before the chat controller', () => {
    const controllers =
      (Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        SupportInboxModule,
      ) as unknown[]) ?? [];
    const notes = controllers.indexOf(AdminSupportInboxNotesController);
    expect(notes).toBeGreaterThanOrEqual(0);
    expect(notes).toBeLessThan(
      controllers.indexOf(AdminSupportInboxController),
    );
    expect(providersOf(SupportInboxModule)).toContain(SupportInboxNotesService);
  });

  // #6468 Part 2: every test that builds the adapter does it by hand, and the
  // stubbed connection below hands the same model to every token, so only
  // this sees an adapter that injects the wrong model.
  it('injects the thread model into the wake push adapter, and nothing else, and registers it', () => {
    const injected = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoSupportWakePushAdapter,
      ) ?? []) as { param: unknown }[]
    ).map((dep) => dep.param);
    expect(injected).toEqual([getModelToken(SupportThread.name)]);
    const registered = new Set(
      (
        importsOf(SupportInboxModule) as {
          providers?: { provide?: unknown }[];
        }[]
      ).flatMap((entry) =>
        (entry?.providers ?? []).map((provider) => provider?.provide),
      ),
    );
    expect(registered).toContain(getModelToken(SupportThread.name));
  });

  it('has no circular import: nothing it imports leads back to it', () => {
    expect(reachable(SupportInboxModule).has(SupportInboxModule)).toBe(false);
    expect(reachable(NotificationModule).has(SupportInboxModule)).toBe(false);
  });

  it('resolves every provider with Mongo and mail stubbed', async () => {
    const fakeModel = {};
    const connection = {
      model: () => fakeModel,
      models: {} as Record<string, unknown>,
      modelNames: () => [],
    };
    const moduleRef = await Test.createTestingModule({
      imports: [SupportInboxModule],
    })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(EmailService)
      .useValue({ sendEmail: jest.fn() })
      .useMocker((token) =>
        token === getConnectionToken() ? connection : undefined,
      )
      .compile();

    expect(moduleRef.get(SupportChatService)).toBeInstanceOf(
      SupportChatService,
    );
    expect(moduleRef.get(SupportWakePushService)).toBeInstanceOf(
      SupportWakePushService,
    );
    // The inbox service receives the wake push (optional dependency wired).
    const inbox = moduleRef.get(SupportInboxService) as unknown as {
      wakePush?: unknown;
    };
    expect(inbox.wakePush).toBeInstanceOf(SupportWakePushService);
    // #4273 slice 2: the export and erasure reach the notes for admins.
    expect(moduleRef.get(SupportInboxNotesService)).toBeInstanceOf(
      SupportInboxNotesService,
    );
    expect(moduleRef.get(SupportInboxNotesPort)).toBeInstanceOf(
      MongoSupportInboxNotesAdapter,
    );
    // #6468 Part 2: the push-slot claim reaches the thread through the port.
    expect(moduleRef.get(SupportWakePushPort)).toBeInstanceOf(
      MongoSupportWakePushAdapter,
    );
    expect(
      (
        moduleRef.get(SupportWakePushService) as unknown as {
          wakePushPort?: unknown;
        }
      ).wakePushPort,
    ).toBe(moduleRef.get(SupportWakePushPort));
    expect(
      (
        moduleRef.get(SupportInboxService) as unknown as {
          memberNotes?: unknown;
        }
      ).memberNotes,
    ).toBe(moduleRef.get(SupportInboxNotesService));
    // S14: the retention sweep and its (flag-gated) cron resolve too.
    expect(moduleRef.get(SupportRetentionService)).toBeInstanceOf(
      SupportRetentionService,
    );
    // #6468 Part 3: the sweep reaches threads and messages through the port.
    expect(moduleRef.get(SupportRetentionPort)).toBeInstanceOf(
      MongoSupportRetentionAdapter,
    );
    expect(
      (
        moduleRef.get(SupportRetentionService) as unknown as {
          retention?: unknown;
        }
      ).retention,
    ).toBe(moduleRef.get(SupportRetentionPort));
    expect(moduleRef.get(SupportRetentionCron)).toBeInstanceOf(
      SupportRetentionCron,
    );
    await moduleRef.close();
  });
});
