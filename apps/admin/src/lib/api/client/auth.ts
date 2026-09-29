import {
  LoginRequest,
  LoginResponse,
  AdminProfileResponse,
  RegisterRequest,
  RegisterResponse,
  ApiError,
} from "@/types/api";
import { logoutAdminSession } from "@/lib/adminSession";
import { ApiClientCore } from "@/lib/api/client/core";

export class AuthApi extends ApiClientCore {
  // Authentication endpoints
  async login(credentials: LoginRequest): Promise<LoginResponse> {
    return this.request<LoginResponse>("/admin/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    });
  }

  /** Revoke the direct-browser refresh chain before clearing local auth. */
  async logoutDirectAdminSession(): Promise<void> {
    const apiOrigin = this.getRuntimeApiUrl();
    if (!apiOrigin) {
      throw new Error(
        "The admin API URL is unavailable; sign-out was not confirmed.",
      );
    }
    await logoutAdminSession(apiOrigin);
  }

  /**
   * Revoke the stateless BFF bearer before NextAuth deletes its browser cookie.
   * A 401 is an authoritative success state for logout: the embedded bearer is
   * already unusable. Every ambiguous transport/5xx result remains retryable.
   */
  async logoutBffAdminSession(fetchImpl: typeof fetch = fetch): Promise<void> {
    // Static mock mode has no upstream bearer or customer-impacting session to
    // revoke. Keeping this a no-op preserves local UI development semantics.
    if (!this.isRealApi) return;

    let response: Response;
    try {
      response = await fetchImpl(
        `${this.getBaseURL()}/admin/session/bff/logout`,
        {
          method: "POST",
          headers: { Accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
        },
      );
    } catch {
      throw Object.assign(
        new Error(
          "Couldn't confirm server sign-out. Check your connection and try again.",
        ),
        { status: 0 } satisfies Partial<ApiError>,
      );
    }

    if (response.ok || response.status === 401) return;
    throw Object.assign(
      new Error(
        "Server sign-out could not be confirmed. Your session was kept so you can retry.",
      ),
      { status: response.status } satisfies Partial<ApiError>,
    );
  }

  async register(userData: RegisterRequest): Promise<RegisterResponse> {
    return this.request<RegisterResponse>("/admin/register", {
      method: "POST",
      body: JSON.stringify(userData),
    });
  }

  async logout(token?: string): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<{ message: string }>("/auth/logout", {
      method: "POST",
      headers,
    });
  }

  async getProfile(token?: string): Promise<AdminProfileResponse> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AdminProfileResponse>("/admin/profile", {
      method: "GET",
      headers,
    });
  }

  async refreshToken(token: string): Promise<{ token: string }> {
    return this.request<{ token: string }>("/auth/refresh", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  }

  // Password reset endpoints (admin accounts, backed by Resend emails)
  async requestPasswordReset(email: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/admin/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  }

  async resetPassword(data: {
    email: string;
    token: string;
    password: string;
    password_confirmation?: string;
  }): Promise<{ message: string }> {
    return this.request<{ message: string }>("/admin/reset-password", {
      method: "POST",
      body: JSON.stringify({
        email: data.email,
        token: data.token,
        password: data.password,
      }),
    });
  }

  // Accept an admin invite: create the account from an invite token.
  async acceptInvite(data: {
    email: string;
    token: string;
    password: string;
    username?: string;
  }): Promise<{ message: string }> {
    return this.request<{ message: string }>("/admin/accept-invite", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  /**
   * The referral card's wording. A PATCH rather than a PUT: the API judges the
   * record the save would leave behind, so it accepts whatever subset arrives —
   * though this screen always sends all eight boxes, which is what keeps a
   * half-translated card impossible from here.
   */
  async saveReferralProgramme<T>(
    copy: Record<string, string>,
    token?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<T>("/point/admin-referral-programme", {
      method: "PATCH",
      headers,
      body: JSON.stringify(copy),
    });
  }

  async updateProfile(
    userData: { username: string },
    token?: string,
  ): Promise<AdminProfileResponse> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AdminProfileResponse>("/admin/profile", {
      method: "PATCH",
      headers,
      body: JSON.stringify(userData),
    });
  }

  async changePassword(
    passwordData: {
      currentPassword: string;
      password: string;
    },
    token?: string,
  ): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ message: string }>("/admin/change-password", {
      method: "POST",
      headers,
      body: JSON.stringify(passwordData),
    });
  }
}
