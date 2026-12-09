import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from '../data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from '../data-access/transaction.mongo.adapter';
import { EmailService } from '../email/email.service';
import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import { NotificationModule } from '../notification/notification.module';
import { NotificationPreferenceService } from '../notification/notification-preference.service';
import { PushDispatcherService } from '../notification/push-dispatcher.service';
import { CampaignInboxCursor } from '../notification-campaign/schemas/campaign-inbox-cursor.schema';
import { CampaignInboxItem } from '../notification-campaign/schemas/campaign-inbox-item.schema';
import { MissionOrder } from '../offer/schemas/missing-order.schema';
import { User } from '../user/schemas/user.schema';
import { Conversion } from '../withdraw/schemas/conversion.schema';
import { Withdraw } from '../withdraw/schemas/withdraw.schema';

import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { SupportMessage } from './schemas/support-message.schema';
import { SupportThread } from './schemas/support-thread.schema';
import {
  MongoSupportCampaignInboxPurgeAdapter,
  SUPPORT_CAMPAIGN_INBOX_PURGE_PORT_PROVIDER,
} from './support-campaign-inbox-purge.mongo.adapter';
import { SupportCampaignInboxPurgePort } from './support-campaign-inbox-purge.port';
import { PostgresSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.postgres.adapter';
import { SupportChatContextService } from './support-chat-context.service';
import { SupportChatController } from './support-chat.controller';
import { MongoSupportChatAdapter } from './support-chat.mongo.adapter';
import { SupportChatPort } from './support-chat.port';
import { PostgresSupportChatAdapter } from './support-chat.postgres.adapter';
import { SupportChatService } from './support-chat.service';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { SupportInboxListPort } from './support-inbox-list.port';
import { PostgresSupportInboxListAdapter } from './support-inbox-list.postgres.adapter';
import {
  MongoSupportInboxMemberRecordsAdapter,
  SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER,
} from './support-inbox-member-records.mongo.adapter';
import { SupportInboxMemberRecordsPort } from './support-inbox-member-records.port';
import {
  MongoSupportInboxMemberAdapter,
  SUPPORT_INBOX_MEMBER_PORT_PROVIDER,
} from './support-inbox-member.mongo.adapter';
import { SupportInboxMemberPort } from './support-inbox-member.port';
import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesPort } from './support-inbox-notes.port';
import { PostgresSupportInboxNotesAdapter } from './support-inbox-notes.postgres.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { SupportInboxSendPort } from './support-inbox-send.port';
import { PostgresSupportInboxSendAdapter } from './support-inbox-send.postgres.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { SupportInboxStorePort } from './support-inbox-store.port';
import { PostgresSupportInboxStoreAdapter } from './support-inbox-store.postgres.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { SupportInboxThreadPort } from './support-inbox-thread.port';
import { PostgresSupportInboxThreadAdapter } from './support-inbox-thread.postgres.adapter';
import { SupportInboxModule } from './support-inbox.module';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { SupportLineAutoAckPort } from './support-line-auto-ack.port';
import { PostgresSupportLineAutoAckAdapter } from './support-line-auto-ack.postgres.adapter';
import { SupportRetentionCron } from './support-retention.cron';
import { MongoSupportRetentionAdapter } from './support-retention.mongo.adapter';
import { SupportRetentionPort } from './support-retention.port';
import { PostgresSupportRetentionAdapter } from './support-retention.postgres.adapter';
import { SupportRetentionService } from './support-retention.service';
import { SupportWakePushService } from './support-wake-push';
import { MongoSupportWakePushAdapter } from './support-wake-push.mongo.adapter';
import { SupportWakePushPort } from './support-wake-push.port';
import { PostgresSupportWakePushAdapter } from './support-wake-push.postgres.adapter';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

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

/**
 * The tokens a class asks for in its constructor, in parameter order. Nest
 * lists them last parameter first (the parameter decorators run in that
 * order), so the list is sorted by `index`. Compared as stored, a pair that
 * was exchanged would read as the right one and the right one as wrong.
 */
const injectedTokensOf = (cls: unknown): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
      index: number;
      param: unknown;
    }[]
  )
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((dep) => dep.param);

/** The model tokens the `forFeature` modules in `SupportInboxModule`'s imports provide. */
const registeredModelTokens = (): Set<unknown> =>
  new Set(
    (
      importsOf(SupportInboxModule) as {
        providers?: { provide?: unknown }[];
      }[]
    ).flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    ),
  );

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
  // stubbed connection below never reads this adapter's model, so only this
  // sees an adapter that injects the wrong model.
  it('injects the thread model into the wake push adapter, and nothing else, and registers it', () => {
    expect(injectedTokensOf(MongoSupportWakePushAdapter)).toEqual([
      getModelToken(SupportThread.name),
    ]);
    expect(registeredModelTokens()).toContain(
      getModelToken(SupportThread.name),
    );
  });

  // #6468 Part 3: the retention adapter has two model parameters, the thread
  // model first and the message model second. A pair injected the wrong way
  // round, or one model twice, sends the sweep's deletes to the wrong
  // collection (threads deleted, messages kept), and every other test builds
  // the adapter by hand, so only this and the distinct-model check in the
  // test below can see it.
  it('injects the thread model first and the message model second into the retention adapter, and registers both', () => {
    expect(injectedTokensOf(MongoSupportRetentionAdapter)).toEqual([
      getModelToken(SupportThread.name),
      getModelToken(SupportMessage.name),
    ]);
    const registered = registeredModelTokens();
    expect(registered).toContain(getModelToken(SupportThread.name));
    expect(registered).toContain(getModelToken(SupportMessage.name));
  });

  // #6468 Part 4: the chat adapter has two model parameters, the thread model
  // first and the message model second. A pair injected the wrong way round,
  // or one model twice, sends a message to the thread collection or a read
  // position to the message collection, and every other test builds the
  // adapter by hand, so only this and the distinct-model check in the test
  // below can see it.
  it('injects the thread model first and the message model second into the chat adapter, and registers both', () => {
    expect(injectedTokensOf(MongoSupportChatAdapter)).toEqual([
      getModelToken(SupportThread.name),
      getModelToken(SupportMessage.name),
    ]);
    const registered = registeredModelTokens();
    expect(registered).toContain(getModelToken(SupportThread.name));
    expect(registered).toContain(getModelToken(SupportMessage.name));
  });

  // #6468 Part 5: every thread and message call of the chat service goes
  // through the port. #6468 Part 10a: so does its member read, so the service
  // injects no model at all. A model coming back would be a call that
  // bypasses a port, and the lint's named exceptions for them are gone.
  it('injects no model into the chat service', () => {
    expect(injectedTokensOf(SupportChatService)).toEqual([]);
  });

  // #6468 Part 6: the LINE auto-ack adapter has three model parameters, in
  // this order: the thread, the message and the member. A pair exchanged, or
  // one model twice, sends the ack to the wrong collection (the claim to the
  // message collection, the language read to the thread collection), and every
  // other test builds the adapter by hand, so only this and the distinct-model
  // check in the test below can see it. The member model is the user module's:
  // it is read here, in this module's own adapter, and needs no named exception.
  it('injects the thread, message and user models, in that order, into the LINE auto-ack adapter, and registers all three', () => {
    expect(injectedTokensOf(MongoSupportLineAutoAckAdapter)).toEqual([
      getModelToken(SupportThread.name),
      getModelToken(SupportMessage.name),
      getModelToken(User.name),
    ]);
    const registered = registeredModelTokens();
    expect(registered).toContain(getModelToken(SupportThread.name));
    expect(registered).toContain(getModelToken(SupportMessage.name));
    expect(registered).toContain(getModelToken(User.name));
  });

  // #6468 Part 7a: the inbox list adapter has two model parameters, the
  // thread model first and the user model second. Exchanged, the list would
  // read the chats from the member collection and the usernames from the
  // chat collection, and every other test builds the adapter by hand, so only
  // this and the distinct-model check in the test below can see it. The
  // messages are joined by collection name inside the thread reads, so the
  // adapter takes no message model. The member model is the user module's: it
  // is read here, in this module's own adapter, with no named exception.
  it('injects the thread model first and the user model second into the inbox list adapter, and registers both', () => {
    expect(injectedTokensOf(MongoSupportInboxListAdapter)).toEqual([
      getModelToken(SupportThread.name),
      getModelToken(User.name),
    ]);
    const registered = registeredModelTokens();
    expect(registered).toContain(getModelToken(SupportThread.name));
    expect(registered).toContain(getModelToken(User.name));
  });

  // #6468 Part 8: the thread adapter has three model parameters, in this
  // order: the thread, the message and the member. A pair exchanged, or one
  // model twice, writes a flag into the message collection or reads a chat's
  // messages from the chat collection, and every other test builds the adapter
  // by hand, so only this and the distinct-model check below can see it. The
  // member model is the user module's: it is read here, in this module's own
  // adapter, with no named exception.
  it('injects the thread, message and user models, in that order, into the inbox thread adapter, and registers all three', () => {
    expect(injectedTokensOf(MongoSupportInboxThreadAdapter)).toEqual([
      getModelToken(SupportThread.name),
      getModelToken(SupportMessage.name),
      getModelToken(User.name),
    ]);
    const registered = registeredModelTokens();
    expect(registered).toContain(getModelToken(SupportThread.name));
    expect(registered).toContain(getModelToken(SupportMessage.name));
    expect(registered).toContain(getModelToken(User.name));
  });

  it('has no circular import: nothing it imports leads back to it', () => {
    expect(reachable(SupportInboxModule).has(SupportInboxModule)).toBe(false);
    expect(reachable(NotificationModule).has(SupportInboxModule)).toBe(false);
  });

  it('resolves every provider with Mongo and mail stubbed', async () => {
    // One object per model name, so a provider that receives the wrong model
    // (or the same one as another provider) can be told apart.
    const connection = {
      model: (name: string) => ({ __model: name }),
      models: {} as Record<string, unknown>,
      modelNames: () => [],
    };
    const moduleRef = await Test.createTestingModule({
      imports: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        SupportInboxModule,
      ],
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
    // The adapter holds the thread model as `threads` and the message model
    // as `messages`: not exchanged, and not one model twice.
    const retentionModels = moduleRef.get(SupportRetentionPort) as unknown as {
      threads?: unknown;
      messages?: unknown;
    };
    expect(retentionModels.threads).toEqual({ __model: SupportThread.name });
    expect(retentionModels.messages).toEqual({ __model: SupportMessage.name });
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
    // #6468 Part 4: the member's messages and read position go through the
    // chat port, and the chat service holds that one adapter.
    expect(moduleRef.get(SupportChatPort)).toBeInstanceOf(
      MongoSupportChatAdapter,
    );
    // The adapter holds the thread model as `threads` and the message model
    // as `messages`: not exchanged, and not one model twice.
    const chatModels = moduleRef.get(SupportChatPort) as unknown as {
      threads?: unknown;
      messages?: unknown;
    };
    expect(chatModels.threads).toEqual({ __model: SupportThread.name });
    expect(chatModels.messages).toEqual({ __model: SupportMessage.name });
    expect(
      (
        moduleRef.get(SupportChatService) as unknown as {
          chatPort?: unknown;
        }
      ).chatPort,
    ).toBe(moduleRef.get(SupportChatPort));
    // #6468 Part 5: the service holds no thread or message model at all.
    // #6468 Part 10a: nor the member model.
    const serviceModels = moduleRef.get(SupportChatService) as unknown as {
      threads?: unknown;
      messages?: unknown;
      users?: unknown;
    };
    expect(serviceModels.users).toBeUndefined();
    expect(serviceModels.threads).toBeUndefined();
    expect(serviceModels.messages).toBeUndefined();
    // #6468 Part 6: the LINE auto-ack reaches the thread, the ack message and
    // the member's language through the port, and the inbox service holds that
    // one adapter.
    expect(moduleRef.get(SupportLineAutoAckPort)).toBeInstanceOf(
      MongoSupportLineAutoAckAdapter,
    );
    // The adapter holds the thread model as `threads`, the message model as
    // `messages` and the user model as `users`: not exchanged, and not one
    // model twice.
    const lineAckModels = moduleRef.get(SupportLineAutoAckPort) as unknown as {
      threads?: unknown;
      messages?: unknown;
      users?: unknown;
    };
    expect(lineAckModels.threads).toEqual({ __model: SupportThread.name });
    expect(lineAckModels.messages).toEqual({ __model: SupportMessage.name });
    expect(lineAckModels.users).toEqual({ __model: User.name });
    expect(
      (
        moduleRef.get(SupportInboxService) as unknown as {
          lineAck?: unknown;
        }
      ).lineAck,
    ).toBe(moduleRef.get(SupportLineAutoAckPort));
    // #6468 Part 7a: the inbox list reaches the chats, their newest messages
    // and the members' usernames through the port, and the inbox service
    // holds that one adapter.
    expect(moduleRef.get(SupportInboxListPort)).toBeInstanceOf(
      MongoSupportInboxListAdapter,
    );
    // The adapter holds the thread model as `threads` and the user model as
    // `users`: not exchanged, and not one model twice.
    const listModels = moduleRef.get(SupportInboxListPort) as unknown as {
      threads?: unknown;
      users?: unknown;
    };
    expect(listModels.threads).toEqual({ __model: SupportThread.name });
    expect(listModels.users).toEqual({ __model: User.name });
    expect(
      (
        moduleRef.get(SupportInboxService) as unknown as {
          list?: unknown;
        }
      ).list,
    ).toBe(moduleRef.get(SupportInboxListPort));
    // #6468 Part 8: a chat's messages, the member reads of the scope and of a
    // link, and the chat's writes go through the thread port, and the inbox
    // service holds that one adapter.
    expect(moduleRef.get(SupportInboxThreadPort)).toBeInstanceOf(
      MongoSupportInboxThreadAdapter,
    );
    // The adapter holds the thread model as `threads`, the message model as
    // `messages` and the user model as `users`: not exchanged, and not one
    // model twice.
    const threadModels = moduleRef.get(SupportInboxThreadPort) as unknown as {
      threads?: unknown;
      messages?: unknown;
      users?: unknown;
    };
    expect(threadModels.threads).toEqual({ __model: SupportThread.name });
    expect(threadModels.messages).toEqual({ __model: SupportMessage.name });
    expect(threadModels.users).toEqual({ __model: User.name });
    expect(
      (
        moduleRef.get(SupportInboxService) as unknown as {
          threadPort?: unknown;
        }
      ).threadPort,
    ).toBe(moduleRef.get(SupportInboxThreadPort));
    // #6468 Part 9a: the claim, the hold, the mark and the thread note go
    // through the send port, and the inbox service holds that one adapter.
    expect(moduleRef.get(SupportInboxSendPort)).toBeInstanceOf(
      MongoSupportInboxSendAdapter,
    );
    const sendModels = moduleRef.get(SupportInboxSendPort) as unknown as {
      threads?: unknown;
      messages?: unknown;
    };
    expect(sendModels.threads).toEqual({ __model: SupportThread.name });
    expect(sendModels.messages).toEqual({ __model: SupportMessage.name });
    expect(sendModels.threads).not.toBe(sendModels.messages);
    expect(
      (
        moduleRef.get(SupportInboxService) as unknown as {
          sendPort?: unknown;
        }
      ).sendPort,
    ).toBe(moduleRef.get(SupportInboxSendPort));
    // #6468 Part 9b: the chat read, the inbound and echo stores, the member
    // export and erasure and the index build go through the store port, and
    // the inbox service holds that one adapter and no chat or message model.
    expect(moduleRef.get(SupportInboxStorePort)).toBeInstanceOf(
      MongoSupportInboxStoreAdapter,
    );
    const storeModels = moduleRef.get(SupportInboxStorePort) as unknown as {
      threads?: unknown;
      messages?: unknown;
    };
    expect(storeModels.threads).toEqual({ __model: SupportThread.name });
    expect(storeModels.messages).toEqual({ __model: SupportMessage.name });
    expect(storeModels.threads).not.toBe(storeModels.messages);
    const inbox9b = moduleRef.get(SupportInboxService) as unknown as {
      store?: unknown;
      threads?: unknown;
      messages?: unknown;
      users?: unknown;
      conversions?: unknown;
      missingOrders?: unknown;
    };
    expect(inbox9b.store).toBe(moduleRef.get(SupportInboxStorePort));
    expect(inbox9b.threads).toBeUndefined();
    expect(inbox9b.messages).toBeUndefined();
    expect(inbox9b.users).toBeUndefined();
    // #6468 Part 10b: nor the conversion and missing-order models.
    expect(inbox9b.conversions).toBeUndefined();
    expect(inbox9b.missingOrders).toBeUndefined();
    // #6468 Part 10a: the four services read members through the member
    // port, each holds that one adapter and no member model, and the adapter
    // holds the member model as `users`.
    const memberPort = moduleRef.get(SupportInboxMemberPort);
    expect(memberPort).toBeInstanceOf(MongoSupportInboxMemberAdapter);
    expect((memberPort as unknown as { users?: unknown }).users).toEqual({
      __model: User.name,
    });
    for (const service of [
      SupportInboxService,
      SupportChatService,
      SupportWakePushService,
      SupportInboxNotesService,
    ]) {
      const held = moduleRef.get(service as never) as unknown as {
        members?: unknown;
        users?: unknown;
      };
      expect([service.name, held.members]).toEqual([service.name, memberPort]);
      expect([service.name, held.users]).toEqual([service.name, undefined]);
    }
    // #6468 Part 10b: the three services read the members' claims,
    // withdrawals and conversions through the member-records port, each holds
    // that one adapter and none of those models, and the adapter holds each
    // model under its own name: not exchanged, and not one model twice.
    const recordsPort = moduleRef.get(SupportInboxMemberRecordsPort);
    expect(recordsPort).toBeInstanceOf(MongoSupportInboxMemberRecordsAdapter);
    const recordModels = recordsPort as unknown as {
      missingOrders?: unknown;
      withdraws?: unknown;
      conversions?: unknown;
    };
    expect(recordModels.missingOrders).toEqual({ __model: MissionOrder.name });
    expect(recordModels.withdraws).toEqual({ __model: Withdraw.name });
    expect(recordModels.conversions).toEqual({ __model: Conversion.name });
    for (const service of [
      SupportInboxService,
      SupportChatContextService,
      SupportRetentionService,
    ]) {
      const held = moduleRef.get(service as never) as unknown as {
        records?: unknown;
        missingOrders?: unknown;
        withdraws?: unknown;
        conversions?: unknown;
      };
      expect([service.name, held.records]).toEqual([service.name, recordsPort]);
      expect([
        service.name,
        held.missingOrders,
        held.withdraws,
        held.conversions,
      ]).toEqual([service.name, undefined, undefined, undefined]);
    }
    // #6468 Part 10c: the retention sweep purges the "GoGoCash updates" items
    // and read cursors through the purge port; the adapter holds the item
    // model as `items` and the cursor model as `cursors` (not exchanged, and
    // not one model twice), and the service holds neither model.
    const purgePort = moduleRef.get(SupportCampaignInboxPurgePort);
    expect(purgePort).toBeInstanceOf(MongoSupportCampaignInboxPurgeAdapter);
    const purgeModels = purgePort as unknown as {
      items?: unknown;
      cursors?: unknown;
    };
    expect(purgeModels.items).toEqual({ __model: CampaignInboxItem.name });
    expect(purgeModels.cursors).toEqual({ __model: CampaignInboxCursor.name });
    const retentionHeld = moduleRef.get(SupportRetentionService) as unknown as {
      campaignInbox?: unknown;
      campaignItems?: unknown;
      campaignCursors?: unknown;
    };
    expect(retentionHeld.campaignInbox).toBe(purgePort);
    expect([
      retentionHeld.campaignItems,
      retentionHeld.campaignCursors,
    ]).toEqual([undefined, undefined]);
    await moduleRef.close();
  });

  // #6468 Part 9b: the store adapter takes the thread model first and the
  // message model second; the inbox service takes no chat, message or
  // (#6468 Part 10a) member model, and (#6468 Part 10b) no conversion or
  // missing-order model.
  it('injects the thread model first and the message model second into the store adapter, and no model into the inbox service', () => {
    expect(injectedTokensOf(MongoSupportInboxStoreAdapter)).toEqual([
      getModelToken(SupportThread.name),
      getModelToken(SupportMessage.name),
    ]);
    const registered = registeredModelTokens();
    expect(registered).toContain(getModelToken(SupportThread.name));
    expect(registered).toContain(getModelToken(SupportMessage.name));
    expect(injectedTokensOf(SupportInboxService)).toEqual([]);
    expect(importsOf(SupportInboxModule)).toContain(DataAccessModule);
    const storeProvider = providersOf(SupportInboxModule).find(
      (
        entry,
      ): entry is {
        provide: unknown;
        useFactory: (...args: unknown[]) => unknown;
      } =>
        typeof entry === 'object' &&
        entry !== null &&
        'provide' in entry &&
        (entry as { provide?: unknown }).provide === SupportInboxStorePort &&
        'useFactory' in entry,
    );
    expect(storeProvider).toBeDefined();
    expect(providersOf(SupportInboxModule)).toContain(
      MongoSupportInboxStoreAdapter,
    );
  });

  it('switches the ten PG-backed ports to direct-pg Postgres adapters when DATA_STORE=postgres and fails closed when POSTGRES_POOL is missing', () => {
    const previousStore = process.env.DATA_STORE;
    const previousUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      const fakePool = { query: jest.fn(), connect: jest.fn() };
      const providers = providersOf(SupportInboxModule);
      const factoryFor = (token: unknown) =>
        providers.find(
          (
            entry,
          ): entry is {
            provide: unknown;
            useFactory: (pool: unknown, mongo: unknown) => unknown;
          } =>
            typeof entry === 'object' &&
            entry !== null &&
            'provide' in entry &&
            (entry as { provide?: unknown }).provide === token &&
            'useFactory' in entry,
        );

      const expected: Array<[unknown, new (...args: never[]) => unknown]> = [
        [SupportInboxNotesPort, PostgresSupportInboxNotesAdapter],
        [
          SupportCampaignInboxPurgePort,
          PostgresSupportCampaignInboxPurgeAdapter,
        ],
        [SupportWakePushPort, PostgresSupportWakePushAdapter],
        [SupportRetentionPort, PostgresSupportRetentionAdapter],
        [SupportChatPort, PostgresSupportChatAdapter],
        [SupportLineAutoAckPort, PostgresSupportLineAutoAckAdapter],
        [SupportInboxListPort, PostgresSupportInboxListAdapter],
        [SupportInboxThreadPort, PostgresSupportInboxThreadAdapter],
        [SupportInboxSendPort, PostgresSupportInboxSendAdapter],
        [SupportInboxStorePort, PostgresSupportInboxStoreAdapter],
      ];

      for (const [token, PostgresClass] of expected) {
        const provider = factoryFor(token);
        expect(provider).toBeDefined();
        expect(provider!.useFactory(fakePool, {})).toBeInstanceOf(
          PostgresClass,
        );
        expect(() => provider!.useFactory(null, {})).toThrow(
          POSTGRES_POOL_MISSING_MESSAGE,
        );
      }

      expect(
        providersOf(DataAccessModule).some(
          (entry) =>
            typeof entry === 'object' &&
            entry !== null &&
            'provide' in entry &&
            (entry as { provide?: unknown }).provide === POSTGRES_POOL,
        ),
      ).toBe(true);
    } finally {
      if (previousStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = previousStore;
      if (previousUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = previousUrl;
    }
  });

  // #6468 Part 10a: the member adapter injects the member model alone; the
  // four services take the port as a required argument and no member model.
  it('injects only the member model into the member adapter, and the port, never optional, into the four services', () => {
    expect(injectedTokensOf(MongoSupportInboxMemberAdapter)).toEqual([
      getModelToken(User.name),
    ]);
    expect(registeredModelTokens()).toContain(getModelToken(User.name));
    expect(providersOf(SupportInboxModule)).toContain(
      SUPPORT_INBOX_MEMBER_PORT_PROVIDER,
    );
    for (const service of [
      SupportInboxService,
      SupportChatService,
      SupportWakePushService,
      SupportInboxNotesService,
    ]) {
      const paramTypes = Reflect.getMetadata(
        PARAMTYPES_METADATA,
        service,
      ) as unknown[];
      const slot = paramTypes.indexOf(SupportInboxMemberPort);
      expect([service.name, slot]).not.toEqual([service.name, -1]);
      const optional =
        (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, service) as
          number[] | undefined) ?? [];
      expect([service.name, optional.includes(slot)]).toEqual([
        service.name,
        false,
      ]);
      expect(injectedTokensOf(service)).not.toContain(getModelToken(User.name));
    }
  });

  // #6468 Part 10b: the member-records adapter has three model parameters,
  // in this order: the missing-order claim, the withdrawal and the
  // conversion. A pair exchanged, or one model twice, reads a context card or
  // the snapshot from the wrong collection, and every other test builds the
  // adapter by hand, so only this and the held-model check above can see it.
  // The three services take the port as a required argument and none of
  // those models.
  it('injects the claim, withdrawal and conversion models, in that order, into the member-records adapter, and the port, never optional, into the three services', () => {
    expect(injectedTokensOf(MongoSupportInboxMemberRecordsAdapter)).toEqual([
      getModelToken(MissionOrder.name),
      getModelToken(Withdraw.name),
      getModelToken(Conversion.name),
    ]);
    const registered = registeredModelTokens();
    expect(registered).toContain(getModelToken(MissionOrder.name));
    expect(registered).toContain(getModelToken(Withdraw.name));
    expect(registered).toContain(getModelToken(Conversion.name));
    expect(providersOf(SupportInboxModule)).toContain(
      SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER,
    );
    for (const service of [
      SupportInboxService,
      SupportChatContextService,
      SupportRetentionService,
    ]) {
      const paramTypes = Reflect.getMetadata(
        PARAMTYPES_METADATA,
        service,
      ) as unknown[];
      const slot = paramTypes.indexOf(SupportInboxMemberRecordsPort);
      expect([service.name, slot]).not.toEqual([service.name, -1]);
      const optional =
        (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, service) as
          number[] | undefined) ?? [];
      expect([service.name, optional.includes(slot)]).toEqual([
        service.name,
        false,
      ]);
      for (const model of [MissionOrder.name, Withdraw.name, Conversion.name]) {
        expect([service.name, injectedTokensOf(service)]).not.toEqual([
          service.name,
          expect.arrayContaining([getModelToken(model)]),
        ]);
      }
    }
  });
  // #6468 Part 10c: the purge adapter has two model parameters, in this
  // order: the "GoGoCash updates" item and the read cursor. Exchanged, or one
  // model twice, the sweep would purge cursors by the item rule (or the other
  // way round), and every other test builds the adapter by hand, so only this
  // and the held-model check above can see it. The retention service takes
  // the port as a required argument and injects no model at all.
  it('injects the item model first and the cursor model second into the purge adapter, and the port, never optional, into the retention service', () => {
    expect(injectedTokensOf(MongoSupportCampaignInboxPurgeAdapter)).toEqual([
      getModelToken(CampaignInboxItem.name),
      getModelToken(CampaignInboxCursor.name),
    ]);
    const registered = registeredModelTokens();
    expect(registered).toContain(getModelToken(CampaignInboxItem.name));
    expect(registered).toContain(getModelToken(CampaignInboxCursor.name));
    expect(SUPPORT_CAMPAIGN_INBOX_PURGE_PORT_PROVIDER).toEqual({
      provide: SupportCampaignInboxPurgePort,
      useClass: MongoSupportCampaignInboxPurgeAdapter,
    });
    expect(providersOf(SupportInboxModule)).toContain(
      MongoSupportCampaignInboxPurgeAdapter,
    );
    expect(providersOf(SupportInboxModule)).toContainEqual(
      expect.objectContaining({ provide: SupportCampaignInboxPurgePort }),
    );
    const paramTypes = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      SupportRetentionService,
    ) as unknown[];
    const slot = paramTypes.indexOf(SupportCampaignInboxPurgePort);
    expect(slot).not.toBe(-1);
    const optional =
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, SupportRetentionService) as
        number[] | undefined) ?? [];
    expect(optional).not.toContain(slot);
    expect(injectedTokensOf(SupportRetentionService)).toEqual([]);
  });
});
