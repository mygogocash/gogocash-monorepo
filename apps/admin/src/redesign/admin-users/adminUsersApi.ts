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
