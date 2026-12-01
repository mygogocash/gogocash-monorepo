import { MODULE_METADATA } from '@nestjs/common/constants';

import { GOGOPASS_ACCOUNT_LIFECYCLE_PORT_PROVIDER } from './gogopass-account-lifecycle.mongo.adapter';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { USER_ERASURE_PORT_PROVIDER } from './user-erasure.mongo.adapter';
import { USER_IDENTITY_PORT_PROVIDER } from './user-identity.mongo.adapter';
import { UserModule } from './user.module';

describe('UserModule small-service ports', () => {
  it('provides the identity, account, erasure and GoGoPass lifecycle ports', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      UserModule,
    ) as unknown[];

    expect(providers).toContain(USER_IDENTITY_PORT_PROVIDER);
    expect(providers).toContain(USER_ACCOUNT_PORT_PROVIDER);
    expect(providers).toContain(USER_ERASURE_PORT_PROVIDER);
    expect(providers).toContain(GOGOPASS_ACCOUNT_LIFECYCLE_PORT_PROVIDER);
  });
});
