import client from "@/lib/axios/client";
import type {
  GoGoPassConsolePage,
  GoGoPassConsoleSummary,
  GoGoPassInboxFailureKind,
  GoGoPassInboxFailureRow,
  GoGoPassLedgerRow,
  GoGoPassMemberRow,
  GoGoPassRedemptionRow,
} from "@/types/gogopassConsole";

/**
 * Read-only client for the GoGoPass admin console (`/admin/gogopass/*`).
 * There is deliberately no write call here: RevenueCat-sourced rows change
 * only at the provider, and the billing ledger is immutable.
 *
 * Every response is normalized defensively, and money stays an integer or
 * becomes null — a float is never passed on as an amount.
 */

type Row = Record<string, unknown>;

const DEFAULT_LIMIT = 20;

function isRecord(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function params(query: Record<string, string | number | undefined>) {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === "") continue;
    out.set(key, String(value));
  }
  return out;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function int(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : null;
}

function count(value: unknown): number {
  const n = int(value);
  return n !== null && n >= 0 ? n : 0;
}

function env(value: unknown): "production" | "sandbox" | null {
  return value === "production" || value === "sandbox" ? value : null;
}

function page<T>(
  payload: unknown,
  mapRow: (row: Row) => T,
): GoGoPassConsolePage<T> {
  const body = isRecord(payload) ? payload : {};
  const rows = Array.isArray(body.data) ? body.data.filter(isRecord) : [];
  const limit = int(body.limit) ?? DEFAULT_LIMIT;
  const total = count(body.total);
  return {
    data: rows.map(mapRow),
    page: int(body.page) ?? 1,
    limit,
    total,
    totalPages: int(body.totalPages) ?? Math.ceil(total / Math.max(1, limit)),
  };
}

function memberRow(row: Row): GoGoPassMemberRow {
  return {
    membershipId: str(row.membershipId) ?? "",
    userId: str(row.userId),
    email: str(row.email),
    username: str(row.username),
    status: str(row.status) ?? "unknown",
    providerStatus: str(row.providerStatus),
    store: str(row.store),
    productId: str(row.productId),
    environment: env(row.environment),
    periodType: str(row.periodType),
    willRenew: typeof row.willRenew === "boolean" ? row.willRenew : null,
    startDate: str(row.startDate),
    endDate: str(row.endDate),
    originalPurchaseAt: str(row.originalPurchaseAt),
    lastVerifiedAt: str(row.lastVerifiedAt),
    benefitsTerminatedAt: str(row.benefitsTerminatedAt),
    verificationStale: row.verificationStale === true,
  };
}

function ledgerRow(row: Row): GoGoPassLedgerRow {
  return {
    id: str(row.id) ?? "",
    eventType: str(row.eventType) ?? "unknown",
    providerEventType: str(row.providerEventType) ?? "unknown",
    store: str(row.store) ?? "unknown",
    storeTransactionId: str(row.storeTransactionId) ?? "",
    originalTransactionId: str(row.originalTransactionId),
    productId: str(row.productId),
    newProductId: str(row.newProductId),
    periodType: str(row.periodType),
    environment: env(row.environment),
    priceMinor: int(row.priceMinor),
    currency: str(row.currency),
    reason: str(row.reason),
    purchasedAt: str(row.purchasedAt),
    expiresAt: str(row.expiresAt),
    observedAt: str(row.observedAt),
    receivedAt: str(row.receivedAt),
    userId: str(row.userId),
  };
}

function inboxKind(value: unknown): GoGoPassInboxFailureKind {
  return value === "failed" || value === "unmatched" ? value : "stuck";
}

function inboxRow(row: Row): GoGoPassInboxFailureRow {
  return {
    id: str(row.id) ?? "",
    eventId: str(row.eventId) ?? "",
    eventType: str(row.eventType) ?? "unknown",
    kind: inboxKind(row.kind),
    inboxStatus: str(row.inboxStatus) ?? "unknown",
    failureCode: str(row.failureCode),
    receivedAt: str(row.receivedAt),
    updatedAt: str(row.updatedAt),
    processingStartedAt: str(row.processingStartedAt),
    processingExpiresAt: str(row.processingExpiresAt),
  };
}

function redemptionRow(row: Row): GoGoPassRedemptionRow {
  const base = int(row.baseFeeMinor);
  const discount = int(row.discountMinor);
  const final = int(row.finalFeeMinor);
  const complete = base !== null && discount !== null && final !== null;
  const source =
    row.satangSource === "stored" || row.satangSource === "derived"
      ? row.satangSource
      : "unavailable";
  return {
    id: str(row.id) ?? "",
    userId: str(row.userId),
    membershipId: str(row.membershipId),
    withdrawId: str(row.withdrawId),
    benefitKey: str(row.benefitKey) ?? "unknown",
    slot: int(row.slot),
    periodStart: str(row.periodStart),
    periodEnd: str(row.periodEnd),
    baseFeeMinor: complete ? base : null,
    discountMinor: complete ? discount : null,
    finalFeeMinor: complete ? final : null,
    satangSource: complete ? source : "unavailable",
    policyVersion: str(row.policyVersion),
    createdAt: str(row.createdAt),
  };
}

export async function getGoGoPassSummary(): Promise<GoGoPassConsoleSummary> {
  const { data } = await client.get<unknown>("/admin/gogopass/summary");
  const body = isRecord(data) ? data : {};
  const members = isRecord(body.members) ? body.members : {};
  const inbox = isRecord(body.inboxFailures) ? body.inboxFailures : {};
  return {
    members: {
      active: count(members.active),
      cancelled: count(members.cancelled),
      expired: count(members.expired),
    },
    staleVerification: count(body.staleVerification),
    inboxFailures: {
      failed: count(inbox.failed),
      unmatched: count(inbox.unmatched),
      stuck: count(inbox.stuck),
    },
    generatedAt: str(body.generatedAt) ?? "",
  };
}

export type GoGoPassPageParams = { page?: number; limit?: number };

export async function getGoGoPassMembers(
  query: GoGoPassPageParams & {
    search?: string;
    status?: string;
    store?: string;
  },
): Promise<GoGoPassConsolePage<GoGoPassMemberRow>> {
  const { data } = await client.get<unknown>("/admin/gogopass/members", {
    params: params(query),
  });
  return page(data, memberRow);
}

export async function getGoGoPassStaleVerification(
  query: GoGoPassPageParams,
): Promise<GoGoPassConsolePage<GoGoPassMemberRow>> {
  const { data } = await client.get<unknown>(
    "/admin/gogopass/stale-verification",
    { params: params(query) },
  );
  return page(data, memberRow);
}

export async function getGoGoPassLedger(
  query: GoGoPassPageParams & {
    eventType?: string;
    store?: string;
    userId?: string;
  },
): Promise<GoGoPassConsolePage<GoGoPassLedgerRow>> {
  const { data } = await client.get<unknown>("/admin/gogopass/ledger", {
    params: params(query),
  });
  return page(data, ledgerRow);
}

export async function getGoGoPassInboxFailures(
  query: GoGoPassPageParams & { kind?: string },
): Promise<GoGoPassConsolePage<GoGoPassInboxFailureRow>> {
  const { data } = await client.get<unknown>("/admin/gogopass/inbox-failures", {
    params: params(query),
  });
  return page(data, inboxRow);
}

export async function getGoGoPassRedemptions(
  query: GoGoPassPageParams & { userId?: string },
): Promise<GoGoPassConsolePage<GoGoPassRedemptionRow>> {
  const { data } = await client.get<unknown>("/admin/gogopass/redemptions", {
    params: params(query),
  });
  return page(data, redemptionRow);
}
