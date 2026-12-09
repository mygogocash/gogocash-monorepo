import client from "@/lib/axios/client";
import {
  GENERIC_ERROR_MESSAGE,
  getApiErrorMessage,
} from "@/lib/getApiErrorMessage";

export const ADMIN_EMAIL_SAVE_DISABLED_CODE = "ADMIN_EMAIL_SAVE_DISABLED";
export const ADMIN_EMAIL_SAVE_DISABLED_MESSAGE =
  "Adding or changing a member email from admin is disabled (#6335). You can clear an email or edit other profile fields.";

/**
 * Surface the real API refusal for member contact operations, mapping
 * `ADMIN_EMAIL_SAVE_DISABLED` to its actionable explanation even if a
 * response body omits `message`.
 */
export function withdrawUserContactErrorMessage(
  error: unknown,
  fallback: string,
): string {
  const rawBody =
    error && typeof error === "object"
      ? "response" in error &&
        error.response &&
        typeof error.response === "object" &&
        "data" in error.response
        ? error.response.data
        : "data" in error
          ? error.data
          : undefined
      : undefined;
  const code =
    rawBody && typeof rawBody === "object" && "code" in rawBody
      ? rawBody.code
      : undefined;
  const msg = getApiErrorMessage(error, fallback);
  if (
    code === ADMIN_EMAIL_SAVE_DISABLED_CODE &&
    (msg === fallback || msg === GENERIC_ERROR_MESSAGE)
  ) {
    return ADMIN_EMAIL_SAVE_DISABLED_MESSAGE;
  }
  return msg;
}

export type SendWithdrawUserContactOtpResponse = {
  demoCode?: string;
  message?: string;
};

export async function sendWithdrawUserContactOtp(params: {
  userId: string;
  channel: "email" | "mobile";
  target: string;
}): Promise<SendWithdrawUserContactOtpResponse> {
  const res = await client.post<SendWithdrawUserContactOtpResponse>(
    "/withdraw/send-user-contact-otp",
    params,
  );
  return res.data;
}

export async function verifyWithdrawUserContactOtp(params: {
  userId: string;
  channel: "email" | "mobile";
  target: string;
  otp: string;
}): Promise<void> {
  await client.post("/withdraw/verify-user-contact-otp", params);
}

export async function updateWithdrawUserProfile(body: {
  userId: string;
  emails?: string[];
  mobiles?: string[];
  /** A new username: the API stores `fullName` as the username (#5314). */
  fullName?: string;
  /** Sent only when the admin changed it; left out, it stays (#5361). */
  gender?: string;
  /** Sent only when the admin changed it; left out, it stays (#5361). */
  birthdate?: string;
}): Promise<void> {
  await client.post("/withdraw/update-withdraw-user", body);
}

/**
 * What POST /withdraw/delete-user-data answers (#4066,
 * AdminMemberErasureService). Only `scheduled` started a deletion.
 * `deletionScheduledFor` is when the nightly purge anonymizes the account;
 * `anonymizedAt` is set once it has. `mergedAccountIds` names the closed
 * accounts merged into this one that are erased with it (#4336); empty when
 * there are none.
 */
export type DeleteWithdrawUserDataResult = {
  status: "scheduled" | "already_scheduled" | "already_deleted";
  deletionScheduledFor: string | null;
  anonymizedAt: string | null;
  mergedAccountIds: string[];
};

/**
 * Starts the member's own 30-day account deletion (Super Admin only).
 * #4422: returns the answer, so the page can say what actually happened.
 */
export async function deleteWithdrawUserData(params: {
  userId: string;
}): Promise<DeleteWithdrawUserDataResult> {
  const res = await client.post<DeleteWithdrawUserDataResult>(
    "/withdraw/delete-user-data",
    params,
  );
  return res.data;
}
