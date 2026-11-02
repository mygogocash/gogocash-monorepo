import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  MEMBER_SIGN_IN_TTL_INDEX,
  MemberSignInEvent,
} from './schemas/member-sign-in-event.schema';

/**
 * #3478 review L2: Mongoose builds this collection's indexes on connect and
 * swallows a failed build, and without the TTL index sign-in rows never
 * expire (Privacy Notice v3.0 row 9: 90 days). At boot this checks the index
 * and logs an error when it is missing or cannot be read. Read only: it
 * creates and drops nothing. Same shape as LandingRailMarketIndexReporter.
 */
@Injectable()
export class MemberSignInIndexReporter implements OnApplicationBootstrap {
  private readonly logger = new Logger(MemberSignInIndexReporter.name);

  constructor(
    @InjectModel(MemberSignInEvent.name)
    private readonly signInModel: Model<MemberSignInEvent>,
  ) {}

  onApplicationBootstrap(): void {
    // Not awaited: boot never waits on Mongo (lazyConnection, app.module.ts).
    void this.checkTtlIndex();
  }

  /** True when the TTL index exists. Otherwise logs an error; never throws. */
  async checkTtlIndex(): Promise<boolean> {
    try {
      // The build Mongoose started on connect: this rejects when it failed.
      await this.signInModel.init();
      const indexes = await this.signInModel.listIndexes();
      if (indexes.some((index) => index.name === MEMBER_SIGN_IN_TTL_INDEX)) {
        return true;
      }
      this.logger.error(
        `member_sign_in_events has no ${MEMBER_SIGN_IN_TTL_INDEX} index, so sign-in rows would never expire. Keep MEMBER_SIGN_IN_LOG_ENABLED off until getIndexes() shows it.`,
      );
    } catch (error: unknown) {
      this.logger.error(
        `member_sign_in_events index check failed (${
          error instanceof Error ? error.name : 'unknown error'
        }). Keep MEMBER_SIGN_IN_LOG_ENABLED off until getIndexes() shows ${MEMBER_SIGN_IN_TTL_INDEX}.`,
      );
    }
    return false;
  }
}
