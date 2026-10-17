import { apiClient } from "@/lib/api";
import { adminForwarderHeaders } from "@/lib/adminForwarder";
import { ADMIN_SIGNIN_RATE_LIMITED } from "@/lib/adminSignIn";
import { devError } from "@/lib/devConsole";
import type { LoginRequest, LoginResponse } from "@/types/api";

/**
 * Server half of the NextAuth credentials sign-in: POST /admin/login with the
 * signing-in client's identity attached (FE-1).
 *
 * Returns the API user, or null for the generic "Invalid email or password".
 * A 429 throws ADMIN_SIGNIN_RATE_LIMITED instead, which NextAuth hands back to
 * `signIn()` as `result.error`, so the operator is told to wait rather than
 * retrying into the backoff.
 */
export async function loginAdminViaApi(
  credentials: LoginRequest,
  requestHeaders: Parameters<typeof adminForwarderHeaders>[0],
): Promise<LoginResponse | null> {
  try {
    return await apiClient.login(
      credentials,
      adminForwarderHeaders(requestHeaders),
    );
  } catch (error) {
    const status =
      typeof error === "object" && error && "status" in error
        ? (error as { status: unknown }).status
        : undefined;
    if (status === 429) {
      throw new Error(ADMIN_SIGNIN_RATE_LIMITED);
    }
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "object" && error && "message" in error
          ? String((error as { message: unknown }).message)
          : "Unknown error";
    devError("NextAuth authorize failed:", message);
    return null;
  }
}
