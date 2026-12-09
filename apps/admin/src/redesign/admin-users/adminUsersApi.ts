/**
 * Thin admin-users API wrappers for the redesign page (#4268). Tests mock
 * this module; the classic page keeps calling `useApi` / `useAuth`.
 */
import { apiClient } from "@/lib/api";
import type { AdminGeoScope, AdminRegionRecord } from "@/lib/rbac/geoScope";
import type {
  AdminUsersQuery,
  AdminUsersResponse,
  DataAdminUsers,
  RolesResponse,
} from "@/types/api";

export type AdminAccessRequestStatus = "pending" | "approved" | "rejected";

export type AdminAccessRequestItem = {
  id: string;
  email: string;
  displayName: string | null;
  purpose: string;
  requestedRole: string;
  requestedMarkets: string[];
  status: AdminAccessRequestStatus;
  reviewNote: string | null;
  reviewedAt: string | null;
  reviewedByLabel: string | null;
  grantedRole: string | null;
  grantedScopeKind: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AdminAccessRequestsListResponse = {
  items: AdminAccessRequestItem[];
};

export function listAdminUsers(
  query: AdminUsersQuery = {},
): Promise<AdminUsersResponse> {
  return apiClient.getAdminUsers(query);
}

export function inviteAdminUser(
  email: string,
  role: string,
  scope: AdminGeoScope,
): Promise<{ message: string }> {
  return apiClient.inviteAdminUser(email, role, scope);
}

/** #5705: `expectedRole` and `expectedScope` are passed through as sent. */
export function updateAdminUser(
  userId: string,
  patch: Parameters<typeof apiClient.updateAdminUser>[1],
): Promise<DataAdminUsers> {
  return apiClient.updateAdminUser(userId, patch);
}

export function deleteAdminUser(userId: string) {
  return apiClient.deleteAdminUser(userId);
}

export function resetAdminPassword(
  email: string,
): Promise<{ message: string }> {
  return apiClient.requestPasswordReset(email);
}

export function listAdminRegions(): Promise<AdminRegionRecord[]> {
  return apiClient.getAdminRegions();
}

export function listAdminRoles(): Promise<RolesResponse> {
  return apiClient.getRoles();
}

export function listAdminAccessRequests(
  status: AdminAccessRequestStatus | "all" = "pending",
  limit = 50,
): Promise<AdminAccessRequestsListResponse> {
  return apiClient.getAdminAccessRequests(status, limit);
}

export function approveAdminAccessRequest(
  id: string,
  payload: { role: string; scope?: AdminGeoScope; note?: string },
) {
  return apiClient.approveAdminAccessRequest(id, payload);
}

export function rejectAdminAccessRequest(
  id: string,
  payload: { note?: string },
) {
  return apiClient.rejectAdminAccessRequest(id, payload);
}
