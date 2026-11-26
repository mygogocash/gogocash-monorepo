import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { AdminModule } from '../admin.module';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import {
  ADMIN_SESSION_PORT_PROVIDER,
  MongoAdminSessionAdapter,
} from './admin-session.mongo.adapter';
import { AdminSessionPort } from './admin-session.port';
import {
  ADMIN_REFRESH_TOKEN_TYPE,
  AdminSessionService,
} from './admin-session.service';
import { AdminRefreshChain } from './schemas/admin-refresh-chain.schema';
import { fakeAdminSessionStores } from './testing/fake-admin-session-store';

/**
 * #6402 Part 16: the session port is wired as production wires it.
 * `AdminModule` lists the port's provider beside the service; the service
 * takes the JWT service and the port, required, and injects no model; and the
 * adapter gets the model of each of its own tokens: each token has its own
 * stand-in, so a crossed `@InjectModel` sends a call to the wrong stand-in and
 * fails here.
 */
const SECRET = 'test-only-admin-wiring-secret-not-a-real-credential';
const ADMIN = '507f1f77bcf86cd799439011';
const CHAIN = '16c0cccc-0000-4000-8000-000000000001';
const JTI = '16a0aaaa-0000-4000-8000-000000000001';

describe("the admin session port's wiring (#6402 Part 16)", () => {
  let previousSecret: string | undefined;
  beforeAll(() => {
    previousSecret = process.env.JWT_ADMIN_SECRET;
    process.env.JWT_ADMIN_SECRET = SECRET;
  });
  afterAll(() => {
    if (previousSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previousSecret;
  });

  it('lists the service and the session port in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(AdminSessionService);
    expect(providers).toContain(ADMIN_SESSION_PORT_PROVIDER);
  });

  it('gives the service the JWT service and the port, both required, and no model', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', AdminSessionService),
    ).toEqual([JwtService, AdminSessionPort]);
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, AdminSessionService) ??
        [],
    ).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, AdminSessionService) ?? [],
    ).toEqual([]);
  });

  it('refuses to boot a module without the session port', async () => {
    const boot = Test.createTestingModule({ providers: [AdminSessionService] })
      .useMocker((token) => (token === AdminSessionPort ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(AdminSessionPort.name);
  });

  it('injects the admin model and the chain model, each by its own token', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoAdminSessionAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .map((entry) => [entry.index, entry.param])
      .sort(([a], [b]) => (a as number) - (b as number));
    expect(declared).toEqual([
      [0, getModelToken(UserAdmin.name)],
      [1, getModelToken(AdminRefreshChain.name)],
    ]);
  });

  it('provides the port by its MongoDB adapter, which reads each model of its own token', async () => {
    const stores = fakeAdminSessionStores();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminSessionService,
        ADMIN_SESSION_PORT_PROVIDER,
        { provide: JwtService, useValue: new JwtService({}) },
        {
          provide: getModelToken(UserAdmin.name),
          useValue: stores.adminModel,
        },
        {
          provide: getModelToken(AdminRefreshChain.name),
          useValue: stores.chainModel,
        },
      ],
    }).compile();
    expect(moduleRef.get(AdminSessionPort)).toBeInstanceOf(
      MongoAdminSessionAdapter,
    );
    stores.insert({
      admins: [
        {
          _id: new Types.ObjectId(ADMIN),
          email: 'admin@example.invalid',
          role: 'superadmin',
          session_version: 3,
        },
      ],
      chains: [
        {
          _id: new Types.ObjectId(),
          admin_id: new Types.ObjectId(ADMIN),
          chain_id: CHAIN,
          session_channel: 'web',
          current_jti: JTI,
          revoked_at: null,
          expires_at: new Date('2099-11-30T05:00:00.000Z'),
        },
      ],
    });
    const token = new JwtService({}).sign(
      {
        sub: ADMIN,
        typ: ADMIN_REFRESH_TOKEN_TYPE,
        session_channel: 'web',
        session_version: 3,
        remember: false,
        jti: JTI,
        chain: CHAIN,
        chain_persisted: true,
      },
      { secret: SECRET, expiresIn: 3600 },
    );
    await moduleRef.get(AdminSessionService).refresh(token, 'web');
    expect(stores.calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      'UserAdmin.findOne',
      'AdminRefreshChain.findOneAndUpdate',
    ]);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into the session service again fails `lint:ci`. Read as the stage-1 audit reads the list
   * (`audit/stage-1-modules.ts`).
   */
  it("lists admin/session on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/session');
  });
});
