import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { ApiError } from "@mobile/api/client";

/**
 * MyCashback claim HTTP helpers (#957 / #869).
 *
 * Authorization MUST be the GoGoCash backend session JWT. Phone claim proves
 * the number with a Firebase ID token in the BODY; keeping those two credential
 * roles separate prevents the proof identity from replacing the signed-in
 * member that owns the claim.
 */

export type MyCashbackClaimResult = {
  success: true;
  linked: string[];
  conflicted: string[];
  alreadyLinked: string[];
};

export type MyCashbackEmailClaimRequestResult = {
  success: true;
  message: string;
};

export type MyCashbackClaimSessionClient = {
  apiUrl: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
};

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

async function postJson<TResponse>(
  client: MyCashbackClaimSessionClient,
  path: string,
  body: unknown,
): Promise<TResponse> {
  const fetchImpl = client.fetchImpl ?? fetch;
  const token = client.accessToken?.trim() ?? "";
  if (!token) {
    throw new ApiError("Your session has expired. Sign in again.", 401);
  }

  let response: Response;
  try {
    response = await fetchImpl(`${normalizeBaseUrl(client.apiUrl)}${path}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
  }

  reportMaintenancePauseFromResponse(response);
  const responseBody = await parseBody(response);
  if (!response.ok) {
    const message =
      responseBody &&
      typeof responseBody === "object" &&
      "message" in responseBody
        ? Array.isArray(responseBody.message)
          ? String(responseBody.message[0] ?? "Request failed")
          : String(responseBody.message)
        : `Request failed with status ${response.status}`;
    throw new ApiError(message, response.status);
  }

  return responseBody as TResponse;
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export function createMyCashbackClaimApi(client: MyCashbackClaimSessionClient) {
  return {
    requestEmailClaim(email: string) {
      return postJson<MyCashbackEmailClaimRequestResult>(
        client,
        "/user/mycashback/claim/email/request",
        { email },
      );
    },
    verifyEmailClaim(email: string, code: string) {
      return postJson<MyCashbackClaimResult>(
        client,
        "/user/mycashback/claim/email/verify",
        { email, code },
      );
    },
    claimByPhone(idToken: string) {
      return postJson<MyCashbackClaimResult>(
        client,
        "/user/mycashback/claim/phone",
        { idToken },
      );
    },
  };
}

/**
 * Maps a claim response onto UI outcome copy. Empty `linked` with no
 * already-linked rows means no MyCashback contact matched — not a silent win.
 */
export type MyCashbackClaimUiOutcome =
  | { kind: "linked"; linkedCount: number; alreadyLinkedCount: number }
  | { kind: "already-linked"; alreadyLinkedCount: number }
  | { kind: "conflict"; conflictedCount: number }
  | { kind: "no-match" };

export function interpretMyCashbackClaimResult(
  result: Pick<
    MyCashbackClaimResult,
    "linked" | "conflicted" | "alreadyLinked"
  >,
): MyCashbackClaimUiOutcome {
  const linkedCount = result.linked?.length ?? 0;
  const alreadyLinkedCount = result.alreadyLinked?.length ?? 0;
  const conflictedCount = result.conflicted?.length ?? 0;

  if (linkedCount > 0) {
    return { kind: "linked", linkedCount, alreadyLinkedCount };
  }
  if (alreadyLinkedCount > 0 && conflictedCount === 0) {
    return { kind: "already-linked", alreadyLinkedCount };
  }
  if (conflictedCount > 0) {
    return { kind: "conflict", conflictedCount };
  }
  return { kind: "no-match" };
}
