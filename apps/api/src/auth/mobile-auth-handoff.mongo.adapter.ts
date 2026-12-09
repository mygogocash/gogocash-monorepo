import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  MobileAuthHandoffPort,
  type MobileAuthHandoffConsume,
  type MobileAuthHandoffIssue,
  type MobileAuthHandoffRow,
} from './mobile-auth-handoff.port';
import {
  MobileAuthHandoff,
  type MobileAuthHandoffDocument,
} from './schemas/mobile-auth-handoff.schema';

/**
 * #6399 Part 11: `AuthService`'s two hand-off calls, moved as they were: one
 * `create` with the same fields in the same order, and the one
 * `findOneAndDelete` that redeems, each awaited without `.exec()`. The
 * redeemed document stays hydrated and is answered with `toObject()`.
 */
@Injectable()
export class MongoMobileAuthHandoffAdapter extends MobileAuthHandoffPort {
  constructor(
    @InjectModel(MobileAuthHandoff.name)
    private readonly handoffModel: Model<MobileAuthHandoffDocument>,
  ) {
    super();
  }

  async issue(issue: MobileAuthHandoffIssue): Promise<void> {
    await this.handoffModel.create({
      code_hash: issue.codeHash,
      code_challenge: issue.codeChallenge,
      state_hash: issue.stateHash,
      user_id: issue.userId,
      session: issue.session,
    });
  }

  async consume(
    consume: MobileAuthHandoffConsume,
  ): Promise<MobileAuthHandoffRow | null> {
    const consumed = await this.handoffModel.findOneAndDelete({
      code_hash: consume.codeHash,
      code_challenge: consume.codeChallenge,
      state_hash: consume.stateHash,
      createdAt: { $gte: consume.notBefore },
    });
    if (!consumed) return null;
    // A row that is plain already stays, as the unit specs' model stand-ins
    // answer (as in #6399 Part 5).
    return typeof (consumed as { toObject?: unknown }).toObject === 'function'
      ? (consumed.toObject() as MobileAuthHandoffRow)
      : (consumed as unknown as MobileAuthHandoffRow);
  }
}

export const MOBILE_AUTH_HANDOFF_PORT_PROVIDER: Provider = {
  provide: MobileAuthHandoffPort,
  useClass: MongoMobileAuthHandoffAdapter,
};
