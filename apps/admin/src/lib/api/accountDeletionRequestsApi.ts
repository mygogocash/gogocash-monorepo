import client from "@/lib/axios/client";

/**
 * One member waiting for their account deletion, as `GET /user?deletion=pending`
 * sends it (founder, 10 Dec 2026). Snake case, as the server stores it: the
 * fields are `PENDING_DELETION_PROJECTION` in apps/api/src/user/user.service.ts.
 */
export type AccountDeletionRequest = {
  _id: string;
  username?: string | null;
  email?: string | null;
  market?: string | null;
  /** When the member asked, as an ISO time. */
  deletion_requested_at?: string | null;
  /** When the nightly purge deletes the account, as an ISO time. */
  deletion_scheduled_for?: string | null;
};

export type AccountDeletionRequestsPage = {
  data: AccountDeletionRequest[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  /** More requests than one read sorts (500): the list holds the first 500. */
  truncated: boolean;
};

/**
 * The answer came from a server without the deletion requests list. Such a
 * server ignores `deletion=pending` and sends its whole member list, which
 * must never be drawn as members asking to be deleted.
 */
export class DeletionRequestsNotOnServerError extends Error {
  constructor() {
    super("This server does not have the deletion requests list yet.");
    this.name = "DeletionRequestsNotOnServerError";
  }
}

function count(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

/** The members whose account deletion is scheduled and not done, soonest first. */
export async function listAccountDeletionRequests(params: {
  page: number;
  limit: number;
}): Promise<AccountDeletionRequestsPage> {
  const query = new URLSearchParams({
    deletion: "pending",
    page: String(params.page),
    limit: String(params.limit),
  });
  const { data } = await client.get<Partial<AccountDeletionRequestsPage>>(
    `/user?${query.toString()}`,
  );
  // Only this list sends `truncated`: without it, the rows are the whole
  // member list from an older server.
  if (typeof data?.truncated !== "boolean") {
    throw new DeletionRequestsNotOnServerError();
  }
  const pagination = (data.pagination ?? {}) as Partial<
    AccountDeletionRequestsPage["pagination"]
  >;
  return {
    data: Array.isArray(data.data) ? data.data : [],
    pagination: {
      page: count(pagination.page, params.page),
      limit: count(pagination.limit, params.limit),
      total: count(pagination.total, 0),
      totalPages: count(pagination.totalPages, 0),
    },
    truncated: data.truncated,
  };
}
