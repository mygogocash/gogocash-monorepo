import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { GOGOPASS_ACCOUNT_LIFECYCLE_PORT_PROVIDER } from './gogopass-account-lifecycle.mongo.adapter';
import {
  MongoMyCashbackClaimAdapter,
  MYCASHBACK_CLAIM_PORT_PROVIDER,
} from './mycashback-claim.mongo.adapter';
import { MyCashbackClaimPort } from './mycashback-claim.port';
import { MyCashbackClaimOtp } from './schemas/mycashback-claim-otp.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { USER_ERASURE_PORT_PROVIDER } from './user-erasure.mongo.adapter';
import { USER_IDENTITY_PORT_PROVIDER } from './user-identity.mongo.adapter';
import { UserModule } from './user.module';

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

describe('UserModule small-service ports', () => {
  it('provides the identity, account, erasure, GoGoPass lifecycle and MyCashback claim ports', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      UserModule,
    ) as unknown[];

    expect(providers).toContain(USER_IDENTITY_PORT_PROVIDER);
    expect(providers).toContain(USER_ACCOUNT_PORT_PROVIDER);
    expect(providers).toContain(USER_ERASURE_PORT_PROVIDER);
    expect(providers).toContain(GOGOPASS_ACCOUNT_LIFECYCLE_PORT_PROVIDER);
    expect(providers).toContain(MYCASHBACK_CLAIM_PORT_PROVIDER);
  });

  // #7943 review L1: every contract builds the MyCashback claim adapter by
  // hand, so only Nest's own injection sees a crossed or repeated model
  // token. The adapter takes the code model, then the member model, then
  // the MyCashback account model.
  it('gives the MyCashback claim port the MongoDB adapter, which injects the code, member and account models in that order', () => {
    expect(MYCASHBACK_CLAIM_PORT_PROVIDER).toEqual({
      provide: MyCashbackClaimPort,
      useClass: MongoMyCashbackClaimAdapter,
    });
    expect(injectedTokensOf(MongoMyCashbackClaimAdapter)).toEqual([
      getModelToken(MyCashbackClaimOtp.name),
      getModelToken(User.name),
      getModelToken(UserMyCashback.name),
    ]);
  });
});
