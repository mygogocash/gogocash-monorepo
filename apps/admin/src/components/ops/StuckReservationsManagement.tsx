"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import {
  getStuckReservations,
  postStuckReservationsClear,
} from "@/lib/api/adminModulesApi";
import type { ClearRefusal } from "@/types/api";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import StuckReservationsPanel from "./StuckReservationsPanel";

const STUCK_RESERVATIONS_QUERY_KEY = ["admin", "stuck-reservations"];

function stuckReservationApiError(error: unknown): string {
  const status =
    error && typeof error === "object" && "status" in error
      ? Number((error as { status?: unknown }).status)
      : error && typeof error === "object" && "response" in error
        ? Number(
            (error as { response?: { status?: unknown } }).response?.status,
          )
        : 0;
  const message = getApiErrorMessage(error);
  return Number.isFinite(status) && status > 0
    ? `HTTP ${status}: ${message}`
    : message;
}

/**
 * Human explanation for a refusal reason, mirrored from the safety checks in
 * `StuckReservationAdminService.clear` (apps/api/src/admin/stuck-reservations/
 * stuck-reservation-admin.service.ts). Kept in sync by hand — a reason this
 * map doesn't recognize still gets an honest, if generic, sentence rather
 * than silently dropping out of the toast.
 */
function refusalReason(reason: ClearRefusal): string {
  switch (reason) {
    case "not_stuck":
      return "it isn't actually stuck anymore — the lease hasn't expired or the row already moved on";
    case "provider_status_code_present":
      return "the provider responded, so this attempt was never unanswered";
    case "deeplink_exists":
      return "a link was already issued to this member — clearing could hand out a second one";
    case "deeplink_review_required":
      return "reservation or matching cache evidence needs review — investigate before changing this reservation";
    case "auto_adoption_not_proven":
      return "automatic adoption could not prove one exact trusted link — manual review is required";
    case "not_found":
      return "the reservation could not be found — it may already have been cleared";
    default:
      return "the API refused for a reason this screen doesn't recognize yet";
  }
}

type ClearResult = {
  cleared: number;
  refused: Array<{ reservation_id: string; reason: ClearRefusal }>;
};

/**
 * Builds the operator-facing summary of a clear batch. `cleared` and
 * `refused` are reported together on purpose — a partially- or fully-refused
 * batch must never read as a plain success (see the container's onSuccess).
 */
function clearResultMessage(result: ClearResult): string {
  const parts: string[] = [];
  if (result.cleared > 0) {
    parts.push(
      `Cleared ${result.cleared} reservation${result.cleared === 1 ? "" : "s"}.`,
    );
  }
  if (result.refused.length > 0) {
    const lines = result.refused
      .map((r) => `${r.reservation_id} — ${refusalReason(r.reason)}`)
      .join(" | ");
    parts.push(`${result.refused.length} refused: ${lines}`);
  }
  return parts.join(" ") || "Nothing to clear.";
}

export default function StuckReservationsManagement() {
  const qc = useQueryClient();

  const listQ = useQuery({
    queryKey: STUCK_RESERVATIONS_QUERY_KEY,
    queryFn: getStuckReservations,
  });

  const clear = useMutation({
    mutationFn: (reservationIds: string[]) =>
      postStuckReservationsClear(reservationIds),
    onSuccess: (result: ClearResult) => {
      void qc.invalidateQueries({ queryKey: STUCK_RESERVATIONS_QUERY_KEY });
      const message = clearResultMessage(result);
      // Any refusal — even alongside a partial clear — is not a plain
      // success: the operator needs the reason, not a generic checkmark.
      if (result.refused.length > 0) {
        toast.error(message);
      } else {
        toast.success(message);
      }
    },
    onError: (error) => toast.error(stuckReservationApiError(error)),
  });

  if (listQ.isLoading) return <AdminTableSkeleton />;

  if (listQ.isError) {
    return (
      <AdminQueryError
        title="Could not load stuck reservations"
        message={stuckReservationApiError(listQ.error)}
        onRetry={() => void listQ.refetch()}
      />
    );
  }

  return (
    <StuckReservationsPanel
      rows={listQ.data ?? []}
      onClear={(reservationIds) => void clear.mutateAsync(reservationIds)}
    />
  );
}
