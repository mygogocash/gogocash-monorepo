import {
  MODULE_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminModule } from 'src/admin/admin.module';
import { EmailService } from 'src/email/email.service';
import { User } from 'src/user/schemas/user.schema';
import {
  CLOSED_BETA_INVITE_PORT_PROVIDER,
  MongoClosedBetaInviteAdapter,
} from './closed-beta-invite.mongo.adapter';
import { ClosedBetaInvitePort } from './closed-beta-invite.port';
import { ClosedBetaInviteService } from './closed-beta-invite.service';

/**
 * #6402 Part 8: `ClosedBetaInviteService` on a stub port, and how the port is
 * wired. A read that went back to the model would send today's command, so
 * the recordings cannot see it; here the service has no model to reach.
 * Pinned: the service asks the port for each address as it normalized it,
 * only when the recipient carries no member id, answers the pending chip for
 * null, and lets a failed read fail the call with the store's own error.
 */
const URL_OK = 'https://play.example.invalid/apps/testing/synthetic';
const PENDING = 'see Profile after install';

function sender(
  findMemberIdByEmail: (email: string) => Promise<string | null>,
) {
  const asked: string[] = [];
  const members = {
    findMemberIdByEmail: (email: string) => {
      asked.push(email);
      return findMemberIdByEmail(email);
    },
  } as ClosedBetaInvitePort;
  const sendBetaInvite = jest.fn(async () => ({
    providerMessageId: 'synthetic-message',
  }));
  const service = new ClosedBetaInviteService(
    { sendBetaInvite } as never,
    members,
  );
  return { service, asked, sendBetaInvite };
}

describe('ClosedBetaInviteService on its port (#6402 Part 8)', () => {
  it('asks the port for each trimmed, lower-cased address, only for a recipient with no member id', async () => {
    const { service, asked } = sender(async () => null);
    await service.sendInvites({
      url: URL_OK,
      appVersion: '0.3.1',
      recipients: [
        { email: '  Known.Member@Example.INVALID ' },
        { email: 'chip.member@example.invalid', userId: ' synthetic-chip ' },
        { email: 'blank.member@example.invalid', userId: '   ' },
        { email: 'no-at-sign-synthetic' },
      ],
    });
    expect(asked).toStrictEqual([
      'known.member@example.invalid',
      'blank.member@example.invalid',
    ]);
  });

  it('sends the member id the port answers, and the pending chip for null', async () => {
    const { service, sendBetaInvite } = sender(async (email) =>
      email === 'known.member@example.invalid'
        ? '64028c020000000000000001'
        : null,
    );
    const result = await service.sendInvites({
      url: URL_OK,
      appVersion: '0.3.1',
      recipients: [
        { email: 'known.member@example.invalid' },
        { email: 'nobody.member@example.invalid' },
      ],
    });
    expect(result.results.map((row) => row.userId)).toStrictEqual([
      '64028c020000000000000001',
      PENDING,
    ]);
    expect(
      sendBetaInvite.mock.calls.map(
        (call) => (call as unknown as [{ userId: string }])[0].userId,
      ),
    ).toStrictEqual(['64028c020000000000000001', PENDING]);
  });

  it('asks the port for each recipient of a dry run and sends nothing', async () => {
    const { service, asked, sendBetaInvite } = sender(async () => null);
    await service.sendInvites({
      url: URL_OK,
      appVersion: '0.3.1',
      dryRun: true,
      recipients: [
        { email: 'first.member@example.invalid' },
        { email: 'second.member@example.invalid' },
      ],
    });
    expect(asked).toHaveLength(2);
    expect(sendBetaInvite).not.toHaveBeenCalled();
  });

  for (const [label, read] of [
    [
      'rejects',
      async (): Promise<string | null> => {
        throw new Error('store down');
      },
    ],
    [
      'throws at once',
      (): Promise<string | null> => {
        throw new Error('store down');
      },
    ],
  ] as const) {
    it(`fails the call with the store error when a read ${label}, after the sends before it, and reads and sends nothing after it`, async () => {
      let n = 0;
      const { service, asked, sendBetaInvite } = sender(() => {
        n += 1;
        return n === 2 ? read() : Promise.resolve(null);
      });
      await expect(
        service.sendInvites({
          url: URL_OK,
          appVersion: '0.3.1',
          recipients: [
            { email: 'first.member@example.invalid' },
            { email: 'second.member@example.invalid' },
            { email: 'third.member@example.invalid' },
          ],
        }),
      ).rejects.toThrow('store down');
      expect(asked).toStrictEqual([
        'first.member@example.invalid',
        'second.member@example.invalid',
      ]);
      expect(sendBetaInvite).toHaveBeenCalledTimes(1);
    });
  }
});

describe('closed-beta invite wiring (#6402 Part 8)', () => {
  const metadataOf = (key: string, target: unknown): unknown[] =>
    (Reflect.getMetadata(key, target as object) as unknown[] | undefined) ?? [];

  it('AdminModule lists the service and the port provider, and registers the User model', () => {
    const providers = metadataOf(MODULE_METADATA.PROVIDERS, AdminModule);
    expect(providers).toContain(ClosedBetaInviteService);
    expect(providers).toContain(CLOSED_BETA_INVITE_PORT_PROVIDER);
    const tokens = metadataOf(MODULE_METADATA.IMPORTS, AdminModule).flatMap(
      (imported) =>
        (
          (imported as { providers?: Array<{ provide?: unknown }> })
            .providers ?? []
        ).map((provider) => provider.provide),
    );
    expect(tokens).toContain(getModelToken(User.name));
  });

  it('the service takes the email service and the port by type, and injects nothing by token', () => {
    expect(metadataOf(PARAMTYPES_METADATA, ClosedBetaInviteService)).toEqual([
      EmailService,
      ClosedBetaInvitePort,
    ]);
    expect(
      metadataOf(SELF_DECLARED_DEPS_METADATA, ClosedBetaInviteService),
    ).toEqual([]);
  });

  it('the provider binds the port to the MongoDB adapter, which injects the User model', async () => {
    expect(CLOSED_BETA_INVITE_PORT_PROVIDER).toStrictEqual({
      provide: ClosedBetaInvitePort,
      useClass: MongoClosedBetaInviteAdapter,
    });
    const moduleRef = await Test.createTestingModule({
      providers: [
        CLOSED_BETA_INVITE_PORT_PROVIDER,
        {
          provide: getModelToken(User.name),
          useValue: {
            findOne: () => {
              throw new Error('read on User');
            },
          },
        },
      ],
    }).compile();
    const port = moduleRef.get(ClosedBetaInvitePort);
    expect(port).toBeInstanceOf(MongoClosedBetaInviteAdapter);
    await expect(
      port.findMemberIdByEmail('first.member@example.invalid'),
    ).rejects.toThrow('read on User');
  });
});
