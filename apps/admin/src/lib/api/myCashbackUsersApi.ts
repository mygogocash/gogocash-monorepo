import client from "@/lib/axios/client";
import type { MyCashbackResponse } from "@/types/user";

export type MyCashbackUsersListResponse = {
  status?: string;
  data: MyCashbackResponse[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

/**
 * Allowed filter values, mirroring the API DTO's `@IsIn` lists
 * (`MYCASHBACK_USER_SORTS` / `_STATUSES` / `_BAN_FILTERS` in
 * `apps/api/src/admin/dto/update-admin.dto.ts`).
 *
 * These are unions rather than `string` on purpose. When this param was typed
 * `status?: string`, the UI shipped `linked`/`unlinked` while the DTO still
 * accepted only `active`/`banned` — the API would have 400'd, and nothing
 * caught it: the admin mock does not validate, so local review and a fully
 * green CI both passed. A union makes that same drift a COMPILE error instead,
 * which is the only check that cannot be skipped.
 *
 * Adding a value here without adding it to the DTO moves the failure to the
 * next reader of this comment rather than to production — keep the two in step.
 */
export const MYCASHBACK_LIST_SORTS = ["newest", "name", "balance"] as const;
export type MyCashbackListSort = (typeof MYCASHBACK_LIST_SORTS)[number];

export const MYCASHBACK_LIST_STATUSES = [
  "linked",
  "unlinked",
  "active",
  "banned",
] as const;
export type MyCashbackListStatus = (typeof MYCASHBACK_LIST_STATUSES)[number];

export const MYCASHBACK_LIST_BAN_FILTERS = ["active", "banned"] as const;
export type MyCashbackListBanFilter =
  (typeof MYCASHBACK_LIST_BAN_FILTERS)[number];

/** Narrow free-text (e.g. a `<select>` value) to an allowed filter value. */
function parseAllowed<T extends string>(
  allowed: readonly T[],
  value: string | undefined,
): T | "" {
  return (allowed as readonly string[]).includes(String(value ?? ""))
    ? (value as T)
    : "";
}

export const parseMyCashbackListSort = (v?: string) =>
  parseAllowed(MYCASHBACK_LIST_SORTS, v);
export const parseMyCashbackListStatus = (v?: string) =>
  parseAllowed(MYCASHBACK_LIST_STATUSES, v);
export const parseMyCashbackListBanFilter = (v?: string) =>
  parseAllowed(MYCASHBACK_LIST_BAN_FILTERS, v);

export async function listMyCashbackUsers(params: {
  page: number;
  limit: number;
  search: string;
  sort?: MyCashbackListSort | "";
  /** Derived status filter. Union, not `string` — see the note above. */
  status?: MyCashbackListStatus | "";
  /** Ban state filter, applied independently of `status`. */
  banned?: MyCashbackListBanFilter | "";
}): Promise<MyCashbackUsersListResponse> {
  const res = await client.post<MyCashbackUsersListResponse>(
    "/admin/list-mycashback-users",
    params,
  );
  return res.data;
}
