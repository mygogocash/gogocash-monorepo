import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  AlertLedgerPort,
  type AlertLedgerClaim,
  type AlertLedgerClaimResult,
} from './alert-ledger.port';
import { OpsAlertDelivery } from './schemas/ops-alert-delivery.schema';

/**
 * Only code 11000 is a duplicate. An error whose message says E11000 but
 * which has no `code` is a real failure, the same check the service made
 * before this move. 11001 is not this index.
 */
function duplicateKey(err: unknown): boolean {
  return (
    !!err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: number }).code === 11000
  );
}

/**
 * `AlertLedgerPort` on MongoDB (#6401 Part 4). The commands are the ones
 * `OpsAlertService` sent before the move: `create` of the claim, then
 * `updateOne` of that same key for failed and for sent. No third argument
 * and no `.exec()`. A duplicate key on the claim is `'duplicate'`. Every
 * other store error is rethrown.
 */
@Injectable()
export class MongoAlertLedgerAdapter extends AlertLedgerPort {
  constructor(
    @InjectModel(OpsAlertDelivery.name)
    private readonly deliveryModel: Model<OpsAlertDelivery>,
  ) {
    super();
  }

  async claim(row: AlertLedgerClaim): Promise<AlertLedgerClaimResult> {
    try {
      await this.deliveryModel.create({
        event_key: row.event_key,
        recipient: row.recipient,
        channel: row.channel,
        idempotency_key: row.idempotency_key,
        status: 'claimed',
        ...(row.batch_size === undefined ? {} : { batch_size: row.batch_size }),
      });
      return 'claimed';
    } catch (err) {
      if (duplicateKey(err)) return 'duplicate';
      throw err;
    }
  }

  async markFailed(idempotencyKey: string, kind: string): Promise<void> {
    await this.deliveryModel.updateOne(
      { idempotency_key: idempotencyKey },
      { $set: { status: 'failed', provider_error_kind: kind } },
    );
  }

  async markSent(
    idempotencyKey: string,
    providerMessageId: string,
    sentAt: Date,
  ): Promise<void> {
    await this.deliveryModel.updateOne(
      { idempotency_key: idempotencyKey },
      {
        $set: {
          status: 'sent',
          provider_message_id: providerMessageId,
          sent_at: sentAt,
        },
      },
    );
  }
}

/**
 * A founder-locked spec still constructs `OpsAlertService` with the delivery
 * model in the first argument (`as never` hides the type). Nest and the
 * owned specs pass the port, which has `claim`. A model does not, so this
 * wraps it. The check is the method, not `instanceof`, so a plain fake that
 * implements `claim` is left as it is.
 */
export function alertLedgerFrom(value: AlertLedgerPort): AlertLedgerPort {
  if (typeof (value as { claim?: unknown }).claim === 'function') {
    return value;
  }
  return new MongoAlertLedgerAdapter(value as never);
}

/** The alert-ledger port, on MongoDB, for the ops-alert module. */
export const ALERT_LEDGER_PORT_PROVIDER: Provider = {
  provide: AlertLedgerPort,
  useClass: MongoAlertLedgerAdapter,
};
