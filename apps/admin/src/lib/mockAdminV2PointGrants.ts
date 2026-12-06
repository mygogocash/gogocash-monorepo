/**
 * Fixture state for the Give later mock (#6151, S0). The routes, role floor,
 * validation and error envelope live in `mockAdminV2MembersQuest.ts`; this
 * module only holds the grants the list shows and the one change the mock can
 * make while the switch is off, a cancel. Rebuilt by `resetMockPointGrants`.
 */
import {
  ADMIN_V2_POINT_GRANTS_OPEN_STATUSES,
  bangkokDayKey,
  type AdminV2PointGrant,
  type AdminV2PointGrantStatus,
} from "@gogocash/contracts";

const ASKER = {
  asked_by: "665f0c0ffee0000000ad0001",
  asked_by_name: "Mock admin one",
};
const APPROVER = {
  approved_by: "665f0c0ffee0000000ad0002",
  approved_by_name: "Mock admin two",
};
const NOT_CANCELLED = {
  cancelled_by: null,
  cancelled_by_name: null,
  cancelled_at: null,
  cancel_reason: null,
};
const NOT_APPROVED = {
  approved_by: null,
  approved_by_name: null,
  approved_at: null,
};
const NOT_GIVEN = { failure_reason: null, ledger_point_id: null };

/** Newest first, as the API lists them. */
const SEEDS: readonly AdminV2PointGrant[] = [
  {
    id: "665f0c0ffee000000000a001",
    status: "scheduled",
    when: "later",
    give_at: "2026-12-05T03:00:00.000Z",
    user_id: "u1",
    point_name: "Loyalty top-up",
    points: 500,
    ...ASKER,
    ...NOT_APPROVED,
    ...NOT_CANCELLED,
    ...NOT_GIVEN,
    created_at: "2026-11-27T04:10:00.000Z",
    updated_at: "2026-11-27T04:10:00.000Z",
  },
  {
    id: "665f0c0ffee000000000a002",
    status: "waiting_approval",
    when: "approval",
    give_at: null,
    user_id: "u2",
    point_name: "Service recovery",
    points: 2000,
    ...ASKER,
    ...NOT_APPROVED,
    ...NOT_CANCELLED,
    ...NOT_GIVEN,
    created_at: "2026-11-27T03:05:00.000Z",
    updated_at: "2026-11-27T03:05:00.000Z",
  },
  {
    id: "665f0c0ffee000000000a003",
    status: "given",
    when: "later",
    give_at: "2026-11-27T03:00:00.000Z",
    user_id: "u4",
    point_name: "Birthday gift",
    points: 300,
    ...ASKER,
    ...NOT_APPROVED,
    ...NOT_CANCELLED,
    failure_reason: null,
    ledger_point_id: "665f0c0ffee000000000b003",
    created_at: "2026-11-26T08:00:00.000Z",
    updated_at: "2026-11-27T03:00:30.000Z",
  },
  {
    id: "665f0c0ffee000000000a004",
    status: "given",
    when: "approval",
    give_at: null,
    user_id: "u7",
    point_name: "Campaign correction",
    points: 1200,
    ...ASKER,
    ...APPROVER,
    approved_at: "2026-11-25T09:30:00.000Z",
    ...NOT_CANCELLED,
    failure_reason: null,
    ledger_point_id: "665f0c0ffee000000000b004",
    created_at: "2026-11-25T07:00:00.000Z",
    updated_at: "2026-11-25T09:30:00.000Z",
  },
  {
    id: "665f0c0ffee000000000a005",
    status: "could_not_give",
    when: "later",
    give_at: "2026-11-24T03:00:00.000Z",
    user_id: "u8",
    point_name: "Welcome back",
    points: 150,
    ...ASKER,
    ...NOT_APPROVED,
    ...NOT_CANCELLED,
    failure_reason: "wallet_frozen",
    ledger_point_id: null,
    created_at: "2026-11-23T10:00:00.000Z",
    updated_at: "2026-11-24T03:00:20.000Z",
  },
  {
    id: "665f0c0ffee000000000a006",
    status: "cancelled",
    when: "later",
    give_at: "2026-11-30T03:00:00.000Z",
    user_id: "u3",
    point_name: "Duplicate ask",
    points: 700,
    ...ASKER,
    ...NOT_APPROVED,
    cancelled_by: "665f0c0ffee0000000ad0001",
    cancelled_by_name: "Mock admin one",
    cancelled_at: "2026-11-22T06:00:00.000Z",
    cancel_reason: "Asked twice by mistake",
    ...NOT_GIVEN,
    created_at: "2026-11-22T05:00:00.000Z",
    updated_at: "2026-11-22T06:00:00.000Z",
  },
];

let grants: AdminV2PointGrant[] = SEEDS.map((row) => ({ ...row }));

export function resetMockPointGrants(): void {
  grants = SEEDS.map((row) => ({ ...row }));
}

export function findMockPointGrant(id: string): AdminV2PointGrant | null {
  return grants.find((row) => row.id === id) ?? null;
}

export function isOpenPointGrant(row: AdminV2PointGrant): boolean {
  return ADMIN_V2_POINT_GRANTS_OPEN_STATUSES.some(
    (status) => status === row.status,
  );
}

/** Newest first, filtered by status and by the Bangkok day of `created_at`. */
export function queryMockPointGrants(filter: {
  status: AdminV2PointGrantStatus | null;
  date: string | null;
}): AdminV2PointGrant[] {
  return grants
    .filter(
      (row) =>
        (filter.status === null || row.status === filter.status) &&
        (filter.date === null ||
          bangkokDayKey(Date.parse(row.created_at)) === filter.date),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((row) => ({ ...row }));
}

/** The one change the mock makes: cancel an open grant. The caller checks it is open. */
export function cancelMockPointGrant(
  id: string,
  reason: string,
  now: Date,
): AdminV2PointGrant | null {
  const index = grants.findIndex((row) => row.id === id);
  const row = grants[index];
  if (!row) return null;
  const stamp = now.toISOString();
  const cancelled: AdminV2PointGrant = {
    ...row,
    status: "cancelled",
    cancelled_by: "665f0c0ffee0000000ad0003",
    cancelled_by_name: "Mock admin",
    cancelled_at: stamp,
    cancel_reason: reason,
    updated_at: stamp,
  };
  grants[index] = cancelled;
  return { ...cancelled };
}
