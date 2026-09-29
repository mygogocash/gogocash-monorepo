import type { AdminGeoScope, AdminRegionRecord } from "@/lib/rbac/geoScope";
import {
  AdminUsersQuery,
  AdminUsersResponse,
  DataAdminUsers,
  AdminDeleteResponse,
  AdminCreateInput,
  RoleDef,
  RolesResponse,
} from "@/types/api";
import type { Permission } from "@/lib/rbac";
import { AuthApi } from "@/lib/api/client/auth";

export class AdminUsersApi extends AuthApi {
  // Admin User Management
  async getAdminUsers(
    query: AdminUsersQuery = {},
    token?: string,
  ): Promise<AdminUsersResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    // Build query parameters
    const params = new URLSearchParams();
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.search) params.append("search", query.search);
    if (query.role) params.append("role", query.role);
    if (query.status) params.append("status", query.status);

    const queryString = params.toString();
    const endpoint = queryString ? `/admin?${queryString}` : "/admin";

    return this.request<AdminUsersResponse>(endpoint, {
      method: "GET",
      headers,
    });
  }

  async getAdminUser(
    userId: string,
    token?: string,
  ): Promise<AdminUsersResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<AdminUsersResponse>(`/admin/${userId}`, {
      method: "GET",
      headers,
    });
  }

  async createAdminUser(
    userData: AdminCreateInput,
    token?: string,
  ): Promise<DataAdminUsers> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<DataAdminUsers>("/admin", {
      method: "POST",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async updateAdminUser(
    userId: string,
    userData: Partial<
      Omit<DataAdminUsers, "_id" | "createdAt" | "updatedAt" | "__v">
    >,
    token?: string,
  ): Promise<DataAdminUsers> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<DataAdminUsers>(`/admin/${userId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async deleteAdminUser(
    userId: string,
    token?: string,
  ): Promise<AdminDeleteResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<AdminDeleteResponse>(`/admin/${userId}`, {
      method: "DELETE",
      headers,
    });
  }

  async inviteAdminUser(
    email: string,
    role?: string,
    scope: AdminGeoScope = { kind: "hq" },
    token?: string,
  ): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<{ message: string }>("/admin/invite", {
      method: "POST",
      headers,
      body: JSON.stringify({ email, role, scope }),
    });
  }

  async getAdminRegions(token?: string): Promise<AdminRegionRecord[]> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AdminRegionRecord[]>("/admin/regions", {
      method: "GET",
      headers,
    });
  }

  // Role Management (from /admin/roles endpoint)
  async getRoles(token?: string): Promise<RolesResponse> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<RolesResponse>("/admin/roles", {
      method: "GET",
      headers,
    });
  }

  async createRole(
    input: { label: string; description?: string; permissions: Permission[] },
    token?: string,
  ): Promise<RoleDef> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<RoleDef>("/admin/roles", {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    });
  }

  async updateRole(
    id: string,
    input: { label?: string; description?: string; permissions?: Permission[] },
    token?: string,
  ): Promise<RoleDef> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<RoleDef>(`/admin/roles/${id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(input),
    });
  }

  async deleteRole(id: string, token?: string): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ message: string }>(`/admin/roles/${id}`, {
      method: "DELETE",
      headers,
    });
  }
}
