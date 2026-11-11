import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { sumMoneyLines } from 'src/withdraw/cut-money';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  bankTransferPayoutAmount,
  liveCompanionMongoFilter,
  notSelfVoidedMongoFilter,
} from 'src/withdraw/withdraw-dual-payout';
import { withdrawSlaPausedBankDays } from 'src/withdraw/withdraw-sla-clock';
import {
  canonicalWithdrawStatus,
  isUnsentReservedWithdrawStatus,
} from 'src/withdraw/withdraw-status';
import { OpsAlertService } from './ops-alert.service';
import {
  THAI_BANK_WITHDRAW_SLA_WORKING_DAYS,
  formatBangkokDate,
  thaiBankSlaDueDate,
  thaiBankSlaElapsedWorkingDays,
  thaiBankSlaIsNearlyDue,
  thaiBankSlaIsOverdue,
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
 * 2026-10-21): the API's one wire-amount formula, so each leg is cut to 2
 * decimals (never rounded) and the fee keeps its 2dp arithmetic. For THB rows
 * this is exactly the admin amount cell. A token row is cut at 2 decimals here
 * too, not six (#3106 follow-up). `mcb` is already a sum of the cut legs of
 * the companions that still settle: a voided half (#810) is left out, as the
 * member's payout-details notices leave it out (#4809), and so is a half
 * whose own money is no longer to be sent (#4809, the #4965 rule).
 */
function transferAmount(ggc: unknown, mcb: unknown, fee: unknown): number {
  return bankTransferPayoutAmount(ggc, mcb, fee);
}

interface PendingBankRow {
  _id: Types.ObjectId | string;
  user_id?: Types.ObjectId | string;
  method?: string;
  currency?: string;
  amount_total?: number;
  withdraw_fee_final?: number;
  createdAt?: Date;
  status?: string;
  sla_paused_bank_days?: number | null;
  payout_correction_requested_at?: Date | null;
  payout_correction_corrected_at?: Date | null;
}

/**
 * The one status whose clock runs. A row in `awaiting_payout_details` is
 * waiting for the member's bank details, and that time does not count
 * (#3113).
 */
const PENDING = 'pending';

/** "3 working days", or "1 working day". */
function workingDaysLabel(days: number): string {
  return `${days} working ${days === 1 ? 'day' : 'days'}`;
}

interface SlaEmail {
  readonly row: PendingBankRow;
  readonly event: 'ops.withdrawal.sla_due' | 'ops.withdrawal.sla_overdue';
  readonly createdAt: Date;
  readonly paused: number;
}

/**
 * One ops email per pending bank withdrawal close to breaking the
 * member-facing promise of 2 to 3 Thai bank working days:
 * `ops.withdrawal.sla_due` once 2 of the 3 days are used, and
 * `ops.withdrawal.sla_overdue` once the due date has passed (#3113).
 *
 * The clock pauses while the member owes us bank details (owner decision, 2
 * Oct 2026). A waiting row gets no email. A row back in `pending` leaves its
 * waiting days out and has its due date moved on by them.
 *
 * Per-row, not a digest: the CTA has to land on THAT withdrawal. Occurrence
 * identity is the withdraw id, so a later tick is `skipped_duplicate` rather
 * than a second page. Companions are excluded: they are the MCB leg of the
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
        status: PENDING,
        method: 'bank_transfer',
        $or: [
          { parent_withdraw_id: mongoose.trusted({ $exists: false }) },
          { parent_withdraw_id: null },
        ],
        // #4809: a row whose own MyCashback void stamp is set (#810) is never
        // paged. Left out in the read, so voided rows cannot fill the batch.
        ...notSelfVoidedMongoFilter(),
      })
      .sort({ createdAt: 1 })
      .limit(MAX_BATCH)
      .lean()) as unknown as PendingBankRow[];

    const emails: SlaEmail[] = [];
    for (const row of rows) {
      // The query reads pending rows only; this keeps a waiting row out if
      // that ever changes (#3113).
      if (canonicalWithdrawStatus(row.status) !== PENDING) continue;
      const createdAt = toDate(row.createdAt);
      if (!createdAt) continue;
      const paused = withdrawSlaPausedBankDays(row);
      if (thaiBankSlaIsOverdue(createdAt, now, paused)) {
        emails.push({
          row,
          event: 'ops.withdrawal.sla_overdue',
          createdAt,
          paused,
        });
      } else if (thaiBankSlaIsNearlyDue(createdAt, now, paused)) {
        emails.push({
          row,
          event: 'ops.withdrawal.sla_due',
          createdAt,
          paused,
        });
      }
    }
    if (emails.length === 0) {
      return { alerted: 0, status: 'noop' };
    }

    // #4809: only the halves that still settle. A voided MyCashback half no
    // longer settles (#810), so it is not part of the amount ops wire.
    const parentIds = emails.map((email) => email.row._id);
    const companions = (await this.withdrawModel
      .find(liveCompanionMongoFilter({ $in: parentIds }))
      .lean()) as unknown as Array<{
      parent_withdraw_id?: Types.ObjectId | string;
      amount_total?: number;
      status?: string;
    }>;
    const mcbByParent = new Map<string, number>();
    for (const companion of companions) {
      const parent = String(companion.parent_withdraw_id ?? '');
      if (!parent) continue;
      // #4809, with the rule #4965 set for page 7: every request read here is
      // pending, so a half adds only while its own money is still to be sent
      // too (pending or awaiting payout details, trimmed and lower case). A
      // half rejected or returned on its own is back in the member's balance,
      // and one approved, paid or completed on its own has already left
      // GoGoCash. The admin list's amount cell applies the same rule.
      if (!isUnsentReservedWithdrawStatus(companion.status)) continue;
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
    for (const { row, event, createdAt, paused } of emails) {
      const id = String(row._id);
      const elapsed = thaiBankSlaElapsedWorkingDays(createdAt, now, paused);
      const amount = transferAmount(
        row.amount_total,
        mcbByParent.get(id) ?? 0,
        row.withdraw_fee_final,
      );
      const result = await this.opsAlerts.dispatch({
        event,
        occurrenceId: id,
        vars: {
          amount: amount.toFixed(2),
          currency: String(row.currency ?? ''),
          method: String(row.method ?? 'bank_transfer'),
          reference: id,
          userRef: String(row.user_id ?? '').slice(-6),
          occurredAt: createdAt.toISOString(),
          dueAt: formatBangkokDate(thaiBankSlaDueDate(createdAt, paused)),
          count: `${elapsed} of ${THAI_BANK_WITHDRAW_SLA_WORKING_DAYS}`,
          ...(paused > 0 ? { pausedDays: workingDaysLabel(paused) } : {}),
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
