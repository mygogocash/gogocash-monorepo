import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

// The module under test first: before it exists, the suite stops here,
// before the app modules start loading.
import { MemberSignInModule } from './member-sign-in.module';
import { MemberSignInService } from './member-sign-in.service';
import { MemberSignInIndexReporter } from './member-sign-in-index.reporter';
import { MemberSignInEvent } from './schemas/member-sign-in-event.schema';
import { AdminModule } from 'src/admin/admin.module';
import { AuthModule } from 'src/auth/auth.module';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import { UserModule } from 'src/user/user.module';

/**
 * #3478: AuthController, UserService and PdpaGatherService take the sign-in
 * log @Optional(), so a missing import would silently record nothing, keep a
 * member's rows after erasure, or leave them out of the export; and
 * MemberActivityService needs it to boot. Pin the wiring by metadata
 * (compiling the real modules needs a live Mongo connection).
 */
describe('MemberSignInModule wiring (#3478)', () => {
  const imports = (mod: unknown): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod as object) as
      unknown[] | undefined) ?? [];

  it.each([
    ['AuthModule', AuthModule],
    ['AdminModule', AdminModule],
    ['UserModule', UserModule],
    ['PdpaModule', PdpaModule],
  ])('%s imports MemberSignInModule', (_name, mod) => {
    expect(imports(mod)).toContain(MemberSignInModule);
  });

  it('registers the sign-in model and exports the service', () => {
    const tokens = imports(MemberSignInModule).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(MemberSignInEvent.name));
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, MemberSignInModule),
    ).toContain(MemberSignInService);
  });

  it('runs the TTL index check at boot (#3478 review L2)', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, MemberSignInModule),
    ).toContain(MemberSignInIndexReporter);
  });
});
