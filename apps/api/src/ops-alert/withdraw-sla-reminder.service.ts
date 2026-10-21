import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { cutMoney2, sumMoneyLines } from 'src/withdraw/cut-money';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { OpsAlertService } from './ops-alert.service';
import {
  THAI_BANK_WITHDRAW_SLA_WORKING_DAYS,
  formatBangkokDate,
  thaiBankSlaDueDate,
  thaiBankSlaElapsedWorkingDays,
  thaiBankSlaIsNearlyDue,
} from './thai-bank-calendar';

const MAX_BATCH = 50;

function toDate(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  return null;
}

/**
 * The amount operators paste into the bank app (#3106, founder approval
 * 2026-10-21): each leg cut to 2 decimals, never rounded, like the admin
 * amount cell. `mcb` is already a sum of cut companion legs. The fee is the
 * charged amount as stored.
 */
function transferAmount(ggc: unknown, mcb: unknown, fee: unknown): number {
  const gross = cutMoney2(Number(ggc) || 0);
  const companion = Number(mcb) || 0;
  const charged = Number.isFinite(Number(fee)) ? Number(fee) : 0;
  return Math.max(0, cutMoney2(gross + companion - charged));
}

interface PendingBankRow {
  _id: Types.ObjectId | string;
  user_id?: Types.ObjectId | string;
  method?: string;
  currency?: string;
  amount_total?: number;
  withdraw_fee_final?: number;
  createdAt?: Date;
}

/**
 * One ops email per pending bank withdrawal that is one working day from
 * breaking the member-facing 2–3 Thai bank working-day promise.
 *
 * Per-row, not a digest: the CTA has to land on THAT withdrawal. Occurrence
 * identity is the withdraw id, so a later tick is `skipped_duplicate` rather
 * than a second page. Companions are excluded — they are the MCB leg of the
 * same request and must not get their own email.
 */
@Injectable()
export class WithdrawSlaReminderService {
  private readonly logger = new Logger(WithdrawSlaReminderService.name);

  constructor(
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async sweepAndAlert(now: Date = new Date()): Promise<{
    alerted: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    try {
      return await this.sweep(now);
    } catch (error) {
      this.logger.error(
        'Withdraw SLA reminder sweep failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { alerted: 0, status: 'failed' };
    }
  }

  private async sweep(now: Date): Promise<{
    alerted: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    const rows = (await this.withdrawModel
      .find({
        status: { $in: ['pending', 'awaiting_payout_details'] },
        method: 'bank_transfer',
        $or: [
          { parent_withdraw_id: { $exists: false } },
          { parent_withdraw_id: null },
        ],
      })
      .sort({ createdAt: 1 })
      .limit(MAX_BATCH)
      .lean()) as unknown as PendingBankRow[];

    const due = rows.filter((row) => {
      const createdAt = toDate(row.createdAt);
      return createdAt != null && thaiBankSlaIsNearlyDue(createdAt, now);
    });
    if (due.length === 0) {
      return { alerted: 0, status: 'noop' };
    }

    const companions = (await this.withdrawModel
      .find({
        parent_withdraw_id: {
          $in: due.map((row) => row._id),
        },
      })
      .lean()) as unknown as Array<{
      parent_withdraw_id?: Types.ObjectId | string;
      amount_total?: number;
    }>;
    const mcbByParent = new Map<string, number>();
    for (const companion of companions) {
      const parent = String(companion.parent_withdraw_id ?? '');
      if (!parent) continue;
      mcbByParent.set(
        parent,
        sumMoneyLines([
          mcbByParent.get(parent) ?? 0,
          Number(companion.amount_total) || 0,
        ]),
      );
    }

    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const row of due) {
      const id = String(row._id);
      const createdAt = toDate(row.createdAt);
      if (!createdAt) continue;
      const elapsed = thaiBankSlaElapsedWorkingDays(createdAt, now);
      const amount = transferAmount(
        row.amount_total,
        mcbByParent.get(id) ?? 0,
        row.withdraw_fee_final,
      );
      const result = await this.opsAlerts.dispatch({
        event: 'ops.withdrawal.sla_due',
        occurrenceId: id,
        vars: {
          amount: amount.toFixed(2),
          currency: String(row.currency ?? ''),
          method: String(row.method ?? 'bank_transfer'),
          reference: id,
          userRef: String(row.user_id ?? '').slice(-6),
          occurredAt: createdAt.toISOString(),
          dueAt: formatBangkokDate(thaiBankSlaDueDate(createdAt)),
          count: `${elapsed} of ${THAI_BANK_WITHDRAW_SLA_WORKING_DAYS}`,
        },
      });
      if (result.status === 'sent') sent += 1;
      else if (result.status === 'skipped_duplicate') skipped += 1;
      else failed += 1;
    }

    if (sent > 0) return { alerted: sent, status: 'sent' };
    if (skipped > 0 && failed === 0) {
      return { alerted: 0, status: 'skipped' };
    }
    if (failed > 0 && sent === 0 && skipped === 0) {
      return { alerted: 0, status: 'failed' };
    }
    return { alerted: sent, status: failed > 0 ? 'failed' : 'skipped' };
  }
}
