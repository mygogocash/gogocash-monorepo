import type { SupportContextType } from '@gogocash/contracts';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { MissionOrder } from '../offer/schemas/missing-order.schema';
import { Withdraw } from '../withdraw/schemas/withdraw.schema';

import type { SupportContextSnapshot } from './schemas/support-message.schema';

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

function contextNotFound(): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: 'CONTEXT_NOT_FOUND',
    message: 'That item was not found.',
  });
}

type MissingOrderRow = {
  status?: string | null;
  currency?: string | null;
  purchase_date?: Date | null;
  createdAt?: Date | null;
  offer_snapshot?: { name?: string | null } | null;
};

type WithdrawRow = {
  status?: string | null;
  currency?: string | null;
  createdAt?: Date | null;
};

function dateOrNull(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Ownership check + snapshot for a context card (plan §7 "Self-serve from
 * real data", T1).
 *
 * The lookup is ONE query keyed on both `_id` and `user_id`, so a record that
 * exists but belongs to someone else is indistinguishable from one that does
 * not exist: both are 404 `CONTEXT_NOT_FOUND`, never 403.
 *
 * The snapshot copies the source's own fields. `amount_minor` stays null:
 * neither source stores integer minor units, and converting would be
 * recomputing money (plan §5.8).
 */
@Injectable()
export class SupportChatContextService {
  constructor(
    @InjectModel(MissionOrder.name)
    private readonly missingOrders: Model<MissionOrder>,
    @InjectModel(Withdraw.name)
    private readonly withdraws: Model<Withdraw>,
  ) {}

  async resolve(
    userId: string,
    context: { type: SupportContextType; ref_id: string },
  ): Promise<{ refId: Types.ObjectId; snapshot: SupportContextSnapshot }> {
    if (
      !EXACT_OBJECT_ID_HEX.test(userId) ||
      !EXACT_OBJECT_ID_HEX.test(context.ref_id)
    ) {
      throw contextNotFound();
    }
    const refId = new Types.ObjectId(context.ref_id);
    const owner = new Types.ObjectId(userId);

    if (context.type === 'missing_order') {
      const row = (await this.missingOrders
        .findOne({ _id: refId, user_id: owner })
        .select({
          status: 1,
          currency: 1,
          purchase_date: 1,
          createdAt: 1,
          'offer_snapshot.name': 1,
        })
        .lean()) as MissingOrderRow | null;
      if (!row) throw contextNotFound();
      return {
        refId,
        snapshot: {
          shop_name: textOrNull(row.offer_snapshot?.name),
          source_status: textOrNull(row.status),
          amount_minor: null,
          currency: textOrNull(row.currency),
          occurred_at:
            dateOrNull(row.purchase_date) ?? dateOrNull(row.createdAt),
        },
      };
    }

    if (context.type === 'withdrawal') {
      const row = (await this.withdraws
        .findOne({ _id: refId, user_id: owner })
        .select({ status: 1, currency: 1, createdAt: 1 })
        .lean()) as WithdrawRow | null;
      if (!row) throw contextNotFound();
      return {
        refId,
        snapshot: {
          shop_name: null,
          source_status: textOrNull(row.status),
          amount_minor: null,
          currency: textOrNull(row.currency),
          occurred_at: dateOrNull(row.createdAt),
        },
      };
    }

    throw contextNotFound();
  }
}
