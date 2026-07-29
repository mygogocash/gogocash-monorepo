import { Types } from 'mongoose';

export type MyCashbackWithdrawSnapshot = {
  availableTHB: number;
  availableUSD: number;
  conversionIdMyCashback: Array<Types.ObjectId | string>;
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

export function resolveAutoMyCashbackWithdrawAmount(
  currency: string | undefined,
  amountTotal: number | undefined,
  snapshot: Pick<MyCashbackWithdrawSnapshot, 'availableTHB' | 'availableUSD'>,
): number {
  const available =
    currency === 'THB' ? snapshot.availableTHB : snapshot.availableUSD;

  if (!Number.isFinite(available) || available <= 0) {
    return 0;
  }

  if (
    typeof amountTotal === 'number' &&
    Number.isFinite(amountTotal) &&
    amountTotal > 0
  ) {
    return Math.min(amountTotal, available);
  }

  return available;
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
) {
  const amount = resolveAutoMyCashbackWithdrawAmount(
    createWithdrawDto.currency,
    createWithdrawDto.amount_total,
    snapshot,
  );

  if (amount <= 0) {
    return null;
  }

  return {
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
  };
}
