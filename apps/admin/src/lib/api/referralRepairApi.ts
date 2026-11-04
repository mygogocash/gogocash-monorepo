import client from "@/lib/axios/client";

/**
 * Repairing a friend's recorded inviter (#2608). Every call goes to the real
 * API; a refusal comes back as an HTTP error whose message the panel shows
 * verbatim through `getApiErrorMessage`, so nothing here swallows a failure.
 */

export type RepairPerson = { id: string; username: string };

export type AttributionRepairPreview = {
  friend: RepairPerson;
  current_inviter: RepairPerson | null;
  proposed_inviter: RepairPerson | null;
  credited: { count: number; total: number };
  allowed: boolean;
  blocked: { code: string; message: string } | null;
  effects: {
    pays_now: number;
    future_paying_conversions: number;
    summary: string[];
  };
};

export type AttributionRepairRecord = {
  id: string;
  seq: number;
  action: "set" | "undo";
  friend_id: string;
  from_inviter: string | null;
  to_inviter: string | null;
  /**
   * #4067: each inviter's username, read by the server beside the id. Empty
   * for nobody, for an inviter outside the operator's markets, and missing
   * from a server older than this field.
   */
  from_inviter_name?: string;
  to_inviter_name?: string;
  actor_label: string;
  reason: string;
  occurred_at: string;
  reverts: string | null;
  hash_ok: boolean;
  undone: boolean;
};

const friendPath = (friendId: string) =>
  `/admin/referrals/${encodeURIComponent(friendId)}/attribution-repairs`;

export async function getAttributionRepairs(
  friendId: string,
): Promise<AttributionRepairRecord[]> {
  const { data } = await client.get<{ items?: AttributionRepairRecord[] }>(
    friendPath(friendId),
  );
  return data?.items ?? [];
}

export async function previewAttributionRepair(
  friendId: string,
  inviter: string,
): Promise<AttributionRepairPreview> {
  const { data } = await client.post<AttributionRepairPreview>(
    `${friendPath(friendId)}/preview`,
    { inviter },
  );
  return data;
}

export async function applyAttributionRepair(
  friendId: string,
  body: { inviter: string; reason: string },
): Promise<{ status: string }> {
  const { data } = await client.post<{ status?: string }>(
    friendPath(friendId),
    body,
  );
  return { status: data?.status ?? "" };
}

export async function undoAttributionRepair(
  repairId: string,
  reason: string,
): Promise<{ status: string }> {
  const { data } = await client.post<{ status?: string }>(
    `/admin/referral-attribution-repairs/${encodeURIComponent(repairId)}/undo`,
    { reason },
  );
  return { status: data?.status ?? "" };
}
