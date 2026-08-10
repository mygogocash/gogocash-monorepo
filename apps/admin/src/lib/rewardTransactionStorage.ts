import {
  resolveAdminPayoutStatus,
  type AdminPayoutStatus,
} from "@/lib/adminPayoutStatus";

export type RewardPayoutStatus = AdminPayoutStatus;

export type RewardTransactionRecord = {
  id: string;
  rewardName: string;
  rewardAmount: number;
  rewardCurrency: string;
  rewardUser: string;
  payoutStatus: RewardPayoutStatus;
  createdAt: string;
  givenAt: string | null;
  errorMessage?: string;
};

const STORAGE_KEY_PREFIX = "gogocash.admin.rewardTransactions.v2";

function normalizedOwnerId(ownerIdRaw: string): string {
  const ownerId = ownerIdRaw.trim();
  if (!ownerId) {
    throw new Error("The signed-in admin identity is required for receipts.");
  }
  return ownerId;
}

function ownerStorageKey(ownerId: string): string {
  return `${STORAGE_KEY_PREFIX}:${encodeURIComponent(ownerId)}`;
}

export function resolveRewardPayoutStatus(
  formStatus: RewardPayoutStatus,
  apiSuccess: boolean,
): RewardPayoutStatus {
  return resolveAdminPayoutStatus(formStatus, apiSuccess);
}

export function buildRewardTransactionRecord(input: {
  rewardName: string;
  rewardAmount: number;
  rewardCurrency: string;
  rewardUser: string;
  formStatus: RewardPayoutStatus;
  apiSuccess: boolean;
  errorMessage?: string;
  now?: Date;
}): RewardTransactionRecord {
  const createdAt = (input.now ?? new Date()).toISOString();
  const payoutStatus = resolveRewardPayoutStatus(
    input.formStatus,
    input.apiSuccess,
  );
  return {
    id: `reward-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    rewardName: input.rewardName.trim(),
    rewardAmount: input.rewardAmount,
    rewardCurrency: input.rewardCurrency.trim().toUpperCase(),
    rewardUser: input.rewardUser.trim(),
    payoutStatus,
    createdAt,
    givenAt: payoutStatus === "Given" ? createdAt : null,
    errorMessage: input.errorMessage?.trim() || undefined,
  };
}

export function loadRewardTransactions(
  ownerIdRaw: string,
): RewardTransactionRecord[] {
  if (typeof window === "undefined" || !ownerIdRaw.trim()) return [];
  const ownerId = normalizedOwnerId(ownerIdRaw);
  try {
    const raw = window.localStorage.getItem(ownerStorageKey(ownerId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as {
      ownerId?: unknown;
      entries?: RewardTransactionRecord[];
    };
    return parsed.ownerId === ownerId && Array.isArray(parsed.entries)
      ? parsed.entries
      : [];
  } catch {
    return [];
  }
}

export function saveRewardTransactions(
  ownerIdRaw: string,
  entries: RewardTransactionRecord[],
): void {
  if (typeof window === "undefined") return;
  const ownerId = normalizedOwnerId(ownerIdRaw);
  window.localStorage.setItem(
    ownerStorageKey(ownerId),
    JSON.stringify({ ownerId, entries }),
  );
}

export function appendRewardTransaction(
  ownerIdRaw: string,
  record: RewardTransactionRecord,
): RewardTransactionRecord[] {
  const ownerId = normalizedOwnerId(ownerIdRaw);
  const next = [record, ...loadRewardTransactions(ownerId)];
  saveRewardTransactions(ownerId, next);
  return next;
}
