/**
 * Drawn fixtures for Stuck tracking links (#4229) page tests.
 */
import type {
  AdminV2ClearStuckReservationsResponse,
  AdminV2StuckReservationRow,
} from "@gogocash/contracts";

/** Four rows: two clearable, two need a closer look. Longest stuck is first after sort. */
export const FIXTURE_STUCK_ROWS: AdminV2StuckReservationRow[] = [
  {
    reservation_id: "rsv_longest",
    user_id: "68f0aa111111111111111111",
    offer_id: 5005,
    merchant_id: 103851,
    lease_expires_at: "2026-10-20T10:00:00.000Z",
    stuck_for_hours: 152,
    provider_status_code: null,
    has_deeplink: false,
    deeplink_evidence: "missing",
    clearable: true,
  },
  {
    reservation_id: "rsv_review",
    user_id: "68f0bb222222222222222222",
    offer_id: 4883,
    merchant_id: 90122,
    lease_expires_at: "2026-10-25T10:00:00.000Z",
    stuck_for_hours: 26,
    provider_status_code: null,
    has_deeplink: true,
    deeplink_evidence: "review_required",
    clearable: false,
  },
  {
    reservation_id: "rsv_clearable_short",
    user_id: "68f0cc333333333333333333",
    offer_id: 4101,
    merchant_id: 55001,
    lease_expires_at: "2026-10-30T10:00:00.000Z",
    stuck_for_hours: 9.5,
    provider_status_code: null,
    has_deeplink: false,
    deeplink_evidence: "missing",
    clearable: true,
  },
  {
    reservation_id: "rsv_partner_answered",
    user_id: "68f0dd444444444444444444",
    offer_id: 3200,
    merchant_id: 77001,
    lease_expires_at: "2026-10-31T10:00:00.000Z",
    stuck_for_hours: 3,
    provider_status_code: 504,
    has_deeplink: false,
    deeplink_evidence: "missing",
    clearable: false,
  },
];

export const FIXTURE_CLEAR_PARTIAL: AdminV2ClearStuckReservationsResponse = {
  cleared: 1,
  refused: [
    {
      reservation_id: "rsv_clearable_short",
      reason: "deeplink_exists",
    },
  ],
};

export const FIXTURE_CLEAR_ALL_OK: AdminV2ClearStuckReservationsResponse = {
  cleared: 2,
  refused: [],
};
