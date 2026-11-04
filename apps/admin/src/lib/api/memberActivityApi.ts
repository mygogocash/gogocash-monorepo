import client from "@/lib/axios/client";
import {
  MEMBER_ACTIVITY_TYPES,
  type MemberActivityPage,
  type MemberActivityQuery,
} from "@/types/memberActivity";

/**
 * #3477 — `GET /admin/members/:userId/activity`. Types and the type list
 * live in `@/types/memberActivity`.
 */
const KNOWN_TYPES = new Set<string>(MEMBER_ACTIVITY_TYPES);

function count(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export async function getMemberActivity(
  userId: string,
  query: MemberActivityQuery = {},
): Promise<MemberActivityPage> {
  const params = new URLSearchParams();
  if (query.types?.length) params.set("type", query.types.join(","));
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  const search = query.search?.trim();
  if (search) params.set("search", search);
  if (query.page) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();

  const { data } = await client.get<Partial<MemberActivityPage>>(
    `/admin/members/${encodeURIComponent(userId)}/activity${qs ? `?${qs}` : ""}`,
  );
  const meta = (data?.meta ?? {}) as Partial<MemberActivityPage["meta"]>;
  return {
    // A type added to the API before this client learns it is skipped, not
    // rendered with a blank label.
    data: (Array.isArray(data?.data) ? data.data : []).filter((event) =>
      KNOWN_TYPES.has(String(event?.type)),
    ),
    meta: {
      total: count(meta.total, 0),
      page: count(meta.page, 1),
      limit: count(meta.limit, 20),
      totalPages: count(meta.totalPages, 0),
    },
  };
}
