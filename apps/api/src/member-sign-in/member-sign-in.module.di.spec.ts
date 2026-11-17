import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { MemberSignInIndexReporter } from './member-sign-in-index.reporter';
import { MongoMemberSignInAdapter } from './member-sign-in.mongo.adapter';
import { MemberSignInModule } from './member-sign-in.module';
import { MemberSignInService } from './member-sign-in.service';
import { MemberSignInPort } from './member-sign-in.port';
import { MemberSignInEvent } from './schemas/member-sign-in-event.schema';

describe('MemberSignInModule DI compilation', () => {
  it('resolves MemberSignInPort to MongoMemberSignInAdapter and the sign-in service without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [MemberSignInModule],
    })
      .overrideProvider(getModelToken(MemberSignInEvent.name))
      .useValue({})
      .compile();

    try {
      expect(moduleRef.get(MemberSignInPort)).toBeInstanceOf(
        MongoMemberSignInAdapter,
      );
      expect(moduleRef.get(MemberSignInService)).toBeInstanceOf(
        MemberSignInService,
      );
      expect(moduleRef.get(MemberSignInIndexReporter)).toBeInstanceOf(
        MemberSignInIndexReporter,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
