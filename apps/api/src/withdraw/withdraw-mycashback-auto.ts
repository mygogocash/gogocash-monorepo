import { Types } from 'mongoose';

import { evaluateMyCashbackWithdrawGate } from './mycashback-withdraw-gate';

export type MyCashbackWithdrawSnapshot = {
  availableTHB: number;
  availableUSD: number;
  conversionIdMyCashback: Array<Types.ObjectId | string>;
};

export type MyCashbackCompanionGateContext = {
  /** Withdrawable GGC in the command currency's THB-equivalent for THB cmds. */
  availableGgcThb: number;
  /** Fee charged on the GGC leg (FeeRate / preview final_fee). */
  ggcWithdrawFeeThb: number;
};

/**
 * #1159 — MyCashback companion withdraw is opt-in. Silent auto-include was the
 * bug; only an explicit `include_mycashback: true` books the companion row.
 */
export function shouldAutoIncludeMyCashback(
  includeMyCashback: boolean | undefined,
): boolean {
  return includeMyCashback === true;
}

/**
 * Resolve the companion amount under the earn-to-unlock gate (THB) or the
 * legacy pairing cap for non-THB (non-THB companion is rejected by the gate
 * when include is true — callers must surface the gate message).
 */
export function resolveAutoMyCashbackWithdrawAmount(
  currency: string | undefined,
  amountTotal: number | undefined,
  snapshot: Pick<MyCashbackWithdrawSnapshot, 'availableTHB' | 'availableUSD'>,
  gateContext?: MyCashbackCompanionGateContext,
): { amount: number; gateMessage?: string; gateBlocked?: boolean } {
  const available =
    currency === 'THB' ? snapshot.availableTHB : snapshot.availableUSD;

  const commandAmount =
    typeof amountTotal === 'number' &&
    Number.isFinite(amountTotal) &&
    amountTotal > 0
      ? amountTotal
      : Number.isFinite(available) && available > 0
        ? available
        : 0;

  const currencyNorm = String(currency ?? '')
    .trim()
    .toUpperCase();

  // Earn-to-unlock applies to THB (and rejects non-THB when a gate context is
  // supplied — create paths always pass context when include_mycashback is on).
  // Run the gate BEFORE the zero-available short-circuit: include_mycashback
  // true + no MCB must fail closed (`no_mcb_available`), not silently skip.
  if (gateContext) {
    const gate = evaluateMyCashbackWithdrawGate({
      includeMyCashback: true,
      currency: currencyNorm,
      availableGgcThb: gateContext.availableGgcThb,
      ggcWithdrawAmountThb: currencyNorm === 'THB' ? commandAmount : 0,
      availableMcbThb: currencyNorm === 'THB' ? available : 0,
      ggcWithdrawFeeThb: gateContext.ggcWithdrawFeeThb,
    });
    if (gate.ok === false) {
      return {
        amount: 0,
        gateBlocked: true,
        gateMessage: gate.message,
      };
    }
    return { amount: gate.includedMcbThb };
  }

  if (!Number.isFinite(available) || available <= 0) {
    return { amount: 0 };
  }

  // Legacy pairing (tests / callers without gate context).
  return { amount: Math.min(commandAmount, available) };
}

export function resolveAutoMyCashbackWithdrawIds(
  snapshot: Pick<MyCashbackWithdrawSnapshot, 'conversionIdMyCashback'>,
): Types.ObjectId[] {
  return (snapshot.conversionIdMyCashback ?? []).map(
    (id) => new Types.ObjectId(id),
  );
}

export function buildAutoMyCashbackWithdrawFields(
  createWithdrawDto: {
    address?: string;
    account_name?: string;
    bank_name?: string;
    account_number?: string;
    tx_hash?: string;
    method?: string;
    currency?: string;
    amount_total?: number;
    rate?: number;
  },
  userId: Types.ObjectId,
  snapshot: MyCashbackWithdrawSnapshot,
  parentWithdrawId?: Types.ObjectId,
  gateContext?: MyCashbackCompanionGateContext,
): {
  fields: {
    user_id: Types.ObjectId;
    status: 'pending';
    address: string;
    account_name: string;
    bank_name: string;
    account_number: string;
    tx_hash: string;
    tx_hash_record: string;
    percent_fee: number;
    amount_total: number;
    amount_net: number;
    method: string;
    currency: string;
    rate: number;
    conversion_id: number[];
    mycashback_id: Types.ObjectId[];
    parent_withdraw_id?: Types.ObjectId;
  } | null;
  gateBlocked?: boolean;
  gateMessage?: string;
} {
  const resolved = resolveAutoMyCashbackWithdrawAmount(
    createWithdrawDto.currency,
    createWithdrawDto.amount_total,
    snapshot,
    gateContext,
  );

  if (resolved.gateBlocked) {
    return {
      fields: null,
      gateBlocked: true,
      gateMessage: resolved.gateMessage,
    };
  }

  const amount = resolved.amount;
  if (amount <= 0) {
    return { fields: null };
  }

  return {
    fields: {
      user_id: userId,
      status: 'pending' as const,
      address: createWithdrawDto.address || '',
      account_name: createWithdrawDto.account_name || '',
      bank_name: createWithdrawDto.bank_name || '',
      account_number: createWithdrawDto.account_number || '',
      // Payout evidence belongs to the primary withdrawal. Copying it onto the
      // accounting companion would collide with the global tx-hash uniqueness
      // constraint and make one EVM transaction look like two payouts.
      tx_hash: '',
      tx_hash_record: '',
      percent_fee: 0,
      amount_total: amount,
      amount_net: amount,
      method: createWithdrawDto.method || '',
      currency: createWithdrawDto.currency || '',
      rate: createWithdrawDto?.rate || 0,
      conversion_id: [] as number[],
      mycashback_id: resolveAutoMyCashbackWithdrawIds(snapshot),
      ...(parentWithdrawId ? { parent_withdraw_id: parentWithdrawId } : {}),
    },
  };
}
