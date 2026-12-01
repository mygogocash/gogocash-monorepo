import { Injectable } from '@nestjs/common';

import { MissingOrdersPort } from 'src/admin/missing-orders/missing-orders.port';
import {
  toMemberListCheck,
  toMemberWithdrawPage,
} from 'src/withdraw/member-withdraw';
import {
  BALANCE_READ_FX,
  WithdrawService,
} from 'src/withdraw/withdraw.service';

import {
  AI_CLAIM_ROW_LIMIT,
  AI_WITHDRAWAL_ROW_LIMIT,
  aiClaimRows,
  aiOrderRows,
  aiWithdrawalRows,
  type AiClaimRow,
  type AiClaimStatus,
  type AiOrderFilter,
  type AiOrderRow,
  type AiWithdrawalRow,
} from './support-ai-member-view';

/** The stored claim statuses behind each member word. */
const CLAIM_STORED_STATUSES: Record<AiClaimStatus, readonly string[]> = {
  submitted: ['pending'],
  in_review: ['under_review', 'investigating'],
  confirmed: ['approved'],
  rejected: ['rejected'],
};

/**
 * The inbox AI's read-only lookups for ONE member: the member linked to the
 * support thread being drafted. The caller passes the member id from the
 * thread's link, never from the model, so a customer cannot steer a lookup to
 * another account.
 *
 * Every read is a read the member already gets about themselves, through the
 * same service call and the same member allowlist the app uses:
 *  - orders: `POST /withdraw/list-check` (`listCheckWithdrawNew` with the
 *    member's status words, then `toMemberListCheck`), so the cashback is the
 *    number the member's wallet shows, with no second formula;
 *  - withdrawals: `GET /withdraw` (`findAll`, then `toMemberWithdrawPage`);
 *  - claims: the missing-orders port's newest claims for this member, the
 *    read the admin member page uses.
 * No new query reaches the database, so nothing here needs moving for the
 * data-access layer. The projections in `support-ai-member-view.ts` then cut
 * the rows down to what a reply needs.
 */
@Injectable()
export class SupportAiLookupsService {
  constructor(
    private readonly withdraws: WithdrawService,
    private readonly missingOrders: MissingOrdersPort,
  ) {}

  async orders(
    memberId: string,
    filter: AiOrderFilter = {},
  ): Promise<AiOrderRow[]> {
    const result = await this.withdraws.listCheckWithdrawNew(
      memberId,
      undefined,
      BALANCE_READ_FX,
      { memberStatusWords: true },
    );
    const member = toMemberListCheck(result) as { allConversions?: unknown };
    return aiOrderRows(member.allConversions, filter);
  }

  async claims(
    memberId: string,
    status: AiClaimStatus | null = null,
  ): Promise<AiClaimRow[]> {
    const rows = await this.missingOrders.listNewestClaims(
      status
        ? { member: memberId, statuses: CLAIM_STORED_STATUSES[status] }
        : { member: memberId },
      AI_CLAIM_ROW_LIMIT,
    );
    return aiClaimRows(rows);
  }

  async withdrawals(memberId: string): Promise<AiWithdrawalRow[]> {
    const page = await this.withdraws.findAll(
      { page: 1, limit: AI_WITHDRAWAL_ROW_LIMIT },
      memberId,
    );
    return aiWithdrawalRows(toMemberWithdrawPage(page).data);
  }
}
