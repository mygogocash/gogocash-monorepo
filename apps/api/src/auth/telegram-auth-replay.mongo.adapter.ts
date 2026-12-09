import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  TelegramAuthReplayPort,
  type TelegramAuthReplayRedeem,
  type TelegramAuthReplayRedemption,
} from './telegram-auth-replay.port';
import {
  TelegramAuthReplay,
  type TelegramAuthReplayDocument,
} from './schemas/telegram-auth-replay.schema';

/**
 * MongoDB duplicate-key. On the replay collection this is not an error state:
 * it means a concurrent request inserted the same digest first, so THIS
 * request is the replay.
 */
function isDuplicateKeyError(error: unknown): boolean {
  const code = (error as { code?: number } | null | undefined)?.code;
  return code === 11000 || code === 11001;
}

/**
 * #6399 Part 11: `AuthService.consumeTelegramSignature`'s one model call,
 * moved as it was: the same upsert on the digest with `$setOnInsert` and
 * `returnDocument: 'before'`, awaited without `.exec()`. A pre-image means
 * the digest was stored already; a duplicate key means a concurrent
 * redemption inserted it first. Both are `'replayed'`. Every other error is
 * rethrown, so the service keeps its 503.
 */
@Injectable()
export class MongoTelegramAuthReplayAdapter extends TelegramAuthReplayPort {
  constructor(
    @InjectModel(TelegramAuthReplay.name)
    private readonly replayModel: Model<TelegramAuthReplayDocument>,
  ) {
    super();
  }

  async redeemOnce(
    redemption: TelegramAuthReplayRedeem,
  ): Promise<TelegramAuthReplayRedemption> {
    let priorRedemption: unknown;
    try {
      priorRedemption = await this.replayModel.findOneAndUpdate(
        { signature_digest: redemption.digest },
        {
          $setOnInsert: {
            signature_digest: redemption.digest,
            expires_at: redemption.expiresAt,
          },
        },
        { upsert: true, returnDocument: 'before' },
      );
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) return 'replayed';
      throw error;
    }
    return priorRedemption ? 'replayed' : 'first';
  }
}

export const TELEGRAM_AUTH_REPLAY_PORT_PROVIDER: Provider = {
  provide: TelegramAuthReplayPort,
  useClass: MongoTelegramAuthReplayAdapter,
};
