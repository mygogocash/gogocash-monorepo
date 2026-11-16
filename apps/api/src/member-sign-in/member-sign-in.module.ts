import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { MemberSignInIndexReporter } from './member-sign-in-index.reporter';
import { MEMBER_SIGN_IN_PORT_PROVIDER } from './member-sign-in.mongo.adapter';
import { MemberSignInService } from './member-sign-in.service';
import {
  MemberSignInEvent,
  MemberSignInEventSchema,
} from './schemas/member-sign-in-event.schema';

/**
 * #3478: the member sign-in log. A leaf module (Mongoose only), so each
 * importer takes it without a cycle: AuthModule (the write), AdminModule (the
 * member page read), UserModule (erasure) and PdpaModule (the export).
 * AuthController, UserService and PdpaGatherService take the service
 * @Optional(), so member-sign-in.module.spec.ts pins those imports.
 * MemberSignInIndexReporter checks the TTL index at boot (review L2).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MemberSignInEvent.name, schema: MemberSignInEventSchema },
    ]),
  ],
  providers: [
    MEMBER_SIGN_IN_PORT_PROVIDER,
    MemberSignInService,
    MemberSignInIndexReporter,
  ],
  exports: [MemberSignInService],
})
export class MemberSignInModule {}
