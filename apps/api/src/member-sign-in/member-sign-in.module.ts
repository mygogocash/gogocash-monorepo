import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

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
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MemberSignInEvent.name, schema: MemberSignInEventSchema },
    ]),
  ],
  providers: [MemberSignInService],
  exports: [MemberSignInService],
})
export class MemberSignInModule {}
