import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  ADMIN_INVITE_PORT_PROVIDER,
  MongoAdminInviteAdapter,
} from './admin-invite.mongo.adapter';
import { AdminInvitePort } from './admin-invite.port';
import { AdminInviteService } from './admin-invite.service';
import { AdminModule } from './admin.module';
import { AdminScopeService } from './scope/admin-scope.service';
import { AdminInviteState } from './schemas/admin-invite-state.schema';
import { AdminToken } from './schemas/admin-token.schema';
import { AdminLoginLockout } from './user-admin/admin-login-lockout';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';

/**
 * #6402 Part 17: the invite port is wired as production wires it.
 * `AdminModule` lists the port's provider beside the service (and the
 * transaction port a reset runs on); the service takes the port and the
 * transaction port and injects no model and no connection; and the adapter
 * gets the model of each of its own tokens. Each token has its own stand-in
 * answering a row of its own, and one port method per model is called, so a
 * crossed `@InjectModel` answers the wrong row and fails here, in PR CI.
 */
const ADMIN_ID = '17c000000000000000000001';
const TOKEN_ID = '17c000000000000000000002';

/** A model stand-in whose `findOne` answers `row` and records the call. */
function standIn(name: string, row: Record<string, unknown>, calls: string[]) {
  const query = {
    collation: () => query,
    exec: async () => row,
  };
  return {
    findOne: (filter: unknown) => {
      calls.push(`${name}.findOne ${JSON.stringify(filter)}`);
      return query;
    },
  };
}

describe("the admin invite port's wiring (#6402 Part 17)", () => {
  it('lists the service, the invite port and the transaction port in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(AdminInviteService);
    expect(providers).toContain(ADMIN_INVITE_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
  });

  it('gives the service the two ports and no model or connection; the region list stays optional', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', AdminInviteService),
    ).toEqual([
      AdminInvitePort,
      TransactionPort,
      EmailService,
      ConfigService,
      AdminActivityService,
      BrandedEmailRenderer,
      AdminLoginLockout,
      AdminScopeService,
    ]);
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, AdminInviteService) ??
        [],
    ).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, AdminInviteService) ?? [],
    ).toEqual([7]);
  });

  it('refuses to boot a module without the invite port', async () => {
    const boot = Test.createTestingModule({ providers: [AdminInviteService] })
      .useMocker((token) => (token === AdminInvitePort ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(AdminInvitePort.name);
  });

  it('injects the admin, token and invite state models, each by its own token', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoAdminInviteAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .map((entry) => [entry.index, entry.param])
      .sort(([a], [b]) => (a as number) - (b as number));
    expect(declared).toEqual([
      [0, getModelToken(UserAdmin.name)],
      [1, getModelToken(AdminToken.name)],
      [2, getModelToken(AdminInviteState.name)],
    ]);
  });

  it('provides the port by its MongoDB adapter, which reads each model of its own token', async () => {
    const calls: string[] = [];
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_INVITE_PORT_PROVIDER,
        {
          provide: getModelToken(UserAdmin.name),
          useValue: standIn(
            'UserAdmin',
            { _id: ADMIN_ID, session_version: 5 },
            calls,
          ),
        },
        {
          provide: getModelToken(AdminToken.name),
          useValue: standIn(
            'AdminToken',
            {
              _id: TOKEN_ID,
              email: 'from-the-token-model@example.invalid',
              role: 'editor',
              scope: { kind: 'hq' },
            },
            calls,
          ),
        },
        {
          provide: getModelToken(AdminInviteState.name),
          useValue: standIn(
            'AdminInviteState',
            {
              email: 'from-the-state-model@example.invalid',
              activeTokenHash: 'hash-from-the-state-model',
              leaseOwner: null,
              leaseExpiresAt: null,
            },
            calls,
          ),
        },
      ],
    }).compile();
    const port = moduleRef.get(AdminInvitePort);
    expect(port).toBeInstanceOf(MongoAdminInviteAdapter);
    const now = new Date('2099-11-15T05:00:00.000Z');

    expect(await port.findAdminByEmail('admin@example.invalid')).toEqual({
      _id: ADMIN_ID,
      session_version: 5,
    });
    expect(
      await port.findLiveInviteToken({ tokenHash: 'hash-of-the-invite', now }),
    ).toEqual({
      _id: TOKEN_ID,
      email: 'from-the-token-model@example.invalid',
      role: 'editor',
      scope: { kind: 'hq' },
    });
    expect(await port.findInviteState('admin@example.invalid')).toEqual({
      email: 'from-the-state-model@example.invalid',
      activeTokenHash: 'hash-from-the-state-model',
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    expect(calls.map((call) => call.split(' ')[0])).toEqual([
      'UserAdmin.findOne',
      'AdminToken.findOne',
      'AdminInviteState.findOne',
    ]);
  });

  /**
   * The service file and the schemas folder are on the data-access layer's
   * lint list, so a model or the connection injected into the service again
   * fails `lint:ci`. Read as the stage-1 audit reads the list
   * (`audit/stage-1-modules.ts`).
   */
  it("lists the service file and admin/schemas on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toEqual(
      expect.arrayContaining([
        'admin/admin-invite.service.ts',
        'admin/schemas',
      ]),
    );
  });
});
