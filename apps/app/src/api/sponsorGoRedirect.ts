import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";
import { openTrackedDestination } from "@mobile/lib/openTrackedDestination";

export type SponsorGoResolveResult =
  | { ok: true; location: string; click_id: string }
  | { ok: false; reason: "login_required" | "missing_auth" | "failed"; code?: string; message?: string };

/**
 * Session-gated resolve of `GET /go/:code` (#2464).
 * Sends Accept: application/json so Nest returns `{ location, click_id }`
 * instead of a cross-origin 302 that browsers cannot read.
 */
export async function resolveSponsorGoRedirect(
  code: string,
): Promise<SponsorGoResolveResult> {
  const trimmed = code.trim();
  if (!trimmed) {
    return { ok: false, reason: "failed", message: "Missing sponsor code" };
  }

  const apiUrl = getMobileEnv().apiUrl;
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    return { ok: false, reason: "missing_auth" };
  }

  try {
    const body = await client.get<{
      location?: string;
      click_id?: string;
      login_required?: boolean;
      code?: string;
      reason?: string;
    }>(`/go/${encodeURIComponent(trimmed)}`);

    if (body?.login_required) {
      return {
        ok: false,
        reason: "login_required",
        code: typeof body.code === "string" ? body.code : trimmed,
      };
    }

    const location =
      typeof body?.location === "string" ? body.location.trim() : "";
    if (!location) {
      return {
        ok: false,
        reason: "failed",
        message: "Sponsor redirect missing location",
      };
    }

    return {
      ok: true,
      location,
      click_id: typeof body.click_id === "string" ? body.click_id : "",
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return { ok: false, reason: "login_required", code: trimmed };
    }
    return {
      ok: false,
      reason: "failed",
      message:
        error instanceof Error ? error.message : "Sponsor redirect failed",
    };
  }
}

export async function openSponsorGoDestination(
  location: string,
): Promise<"opened" | "blocked"> {
  const outcome = await openTrackedDestination(location);
  return outcome.ok ? "opened" : "blocked";
}
