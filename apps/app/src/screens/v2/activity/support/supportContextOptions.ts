import type { SupportContextType } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import { listMissingOrders } from "@mobile/account/missingOrderResource";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  classifyChatResourceError,
  useChatMemberSession,
} from "@mobile/chat/campaignUpdatesResource";
import { SUPPORT_CHAT_QUERY_ROOT } from "@mobile/chat/chatQueryKeys";

/*
 * Self-serve pickers for the support thread (in-app support chat plan §7): the
 * member's own cashback claims (`POST /offer/missing-order`) and withdrawals
 * (`GET /withdraw`), both scoped to the signed-in member by the API. The app
 * keeps only what the picker shows — the id, a shop name, a date and the
 * source status — and never an account number, amount or address. The server
 * checks ownership again when the choice is sent (404, never 403).
 */

export type SupportContextOption = {
  /** The record's ObjectId; the only value that is sent back. */
  readonly id: string;
  /** Shop name for a claim; null for a withdrawal. */
  readonly title: string | null;
  /** ISO-8601, or null when the source has none. */
  readonly occurredAt: string | null;
  /** The source record's own status value. */
  readonly status: string | null;
};

/** How many recent records a picker offers (newest first). */
const SUPPORT_PICKER_LIMIT = 20;

const OBJECT_ID = /^[a-f0-9]{24}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isoOrNull(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** `POST /offer/missing-order` page → claim options. A row without an ObjectId is dropped. */
export function parseClaimOptions(payload: unknown): SupportContextOption[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return null;
  const options: SupportContextOption[] = [];
  for (const row of payload.data) {
    if (!isRecord(row) || typeof row.id !== "string" || !OBJECT_ID.test(row.id)) continue;
    options.push({
      id: row.id.toLowerCase(),
      title: textOrNull(row.merchantName),
      occurredAt: isoOrNull(row.purchaseDate) ?? isoOrNull(row.submittedDate),
      status: textOrNull(row.status),
    });
  }
  return options.slice(0, SUPPORT_PICKER_LIMIT);
}

/** `GET /withdraw` → withdrawal options. Only id, date and status are read. */
export function parseWithdrawalOptions(payload: unknown): SupportContextOption[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return null;
  const options: SupportContextOption[] = [];
  for (const row of payload.data) {
    if (!isRecord(row) || typeof row._id !== "string" || !OBJECT_ID.test(row._id)) continue;
    options.push({
      id: row._id.toLowerCase(),
      title: null,
      occurredAt: isoOrNull(row.createdAt),
      status: textOrNull(row.status),
    });
  }
  return options.slice(0, SUPPORT_PICKER_LIMIT);
}

export type SupportContextOptionsState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "offline" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly options: readonly SupportContextOption[] };

/**
 * Loads a picker's options while its sheet is open (`type` non-null). Memory
 * only, keyed by the member's scope, gone when the sheet's screen is.
 */
export function useSupportContextOptions(type: SupportContextType | null): {
  readonly state: SupportContextOptionsState;
  readonly reload: () => void;
} {
  const session = useChatMemberSession();
  const { apiUrl, identity, scope } = session;
  const active = type !== null && session.active;
  const query = useQuery<SupportContextOption[], Error>({
    enabled: active,
    queryFn: async () => {
      const expectedSessionIdentity = identity ?? undefined;
      if (type === "missing_order") {
        if (!identity) throw new Error("SESSION_PENDING");
        const page = await listMissingOrders({
          apiUrl,
          requestIdentity: identity,
          page: 1,
          limit: SUPPORT_PICKER_LIMIT,
        });
        const parsed = parseClaimOptions(page);
        if (!parsed) throw new Error("The response did not match the expected shape.");
        return parsed;
      }
      const client = await getSharedMobileApiClient(apiUrl);
      if (!client) throw new Error("SESSION_STORE_UNAVAILABLE");
      const parsed = parseWithdrawalOptions(
        await client.get("/withdraw", { expectedSessionIdentity }),
      );
      if (!parsed) throw new Error("The response did not match the expected shape.");
      return parsed;
    },
    queryKey: [SUPPORT_CHAT_QUERY_ROOT, scope, "picker", type ?? "none", apiUrl] as const,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 0,
  });
  const refetch = query.refetch;
  const reload = useCallback(() => {
    if (active) void refetch();
  }, [active, refetch]);

  let state: SupportContextOptionsState;
  if (type === null) state = { kind: "idle" };
  else if (query.data) state = { kind: "ready", options: query.data };
  else if (query.isError) {
    state = classifyChatResourceError(query.error) === "offline" ? { kind: "offline" } : { kind: "error" };
  } else state = { kind: "loading" };
  return { state, reload };
}
