import { RegularUser, UsersQuery, UsersResponse } from "@/types/api";
import { CustomerInboxApi } from "@/lib/api/client/customerInbox";

export class UsersApi extends CustomerInboxApi {
  // Regular User Management (from /user endpoint)
  async getUsers(
    query: UsersQuery = {},
    token?: string,
  ): Promise<UsersResponse> {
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
    if (query.sort) params.append("sort", query.sort);
    if (query.tier) params.append("tier", query.tier);
    if (query.membership) params.append("membership", query.membership);
    if (query.subscription) params.append("subscription", query.subscription);
    // #1890 — launch-market scope; the API ignores an unsupported value.
    if (query.market) params.append("market", query.market);

    const queryString = params.toString();
    const endpoint = queryString ? `/user?${queryString}` : "/user";

    return this.request<UsersResponse>(endpoint, {
      method: "GET",
      headers,
    });
  }

  async getUser(userId: string, token?: string): Promise<RegularUser> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<RegularUser>(`/user/${userId}`, {
      method: "GET",
      headers,
    });
  }

  async createUser(
    userData: Omit<RegularUser, "_id" | "createdAt" | "updatedAt" | "__v">,
    token?: string,
  ): Promise<RegularUser> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<RegularUser>("/user", {
      method: "POST",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async updateUser(
    userId: string,
    userData: Partial<
      Omit<RegularUser, "_id" | "createdAt" | "updatedAt" | "__v">
    >,
    token?: string,
  ): Promise<RegularUser> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<RegularUser>(`/user/${userId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async deleteUser(
    userId: string,
    token?: string,
  ): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<{ message: string }>(`/user/${userId}`, {
      method: "DELETE",
      headers,
    });
  }
}
