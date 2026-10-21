import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { normalizeInviteCode } from "@mobile/auth/inviterLookup";

/**
 * "Did a friend invite you?" answered by the friend, after sign-up
 * (owner 2026-09-29): `POST /user/referral-inviter` with the code they were
 * given. Who is answering comes from the bearer, never from the body.
 *
 * Replaces the typed invite-code field that used to sit on the sign-in screen.
 * An invite LINK still rides `referral_id` on `/auth/register`; this is for
 * the friend who never had a link, or whose link was lost on the way.
 *
 * The server answers HTTP 201 `{ named, reason }` for every decision, refusals
 * included, and sends no wording: every sentence lives in the app, keyed by
 * the reason. A thrown request is not a refusal and is never shown as one.
 *
 * A named answer also carries `bonus_eligible` (#3101): whether THIS member's
 * purchases pay their inviter, from the stamp saved on their own account at
 * sign-up while payouts are not on hold. An API older than the field sends
 * none, and then the result carries none either.
 */

const NAME_INVITER_REFUSALS = [
  "not_found",
  "self_referral",
  "already_referred",
  "window_closed",
  // New with the API's invite guard: the typed code belongs to somebody this
  // member invited. Older API builds never send it; it is harmless to know.
  "referral_cycle",
] as const;

export type NameInviterRefusal = (typeof NAME_INVITER_REFUSALS)[number];

/** Where the question was asked. Analytics only for now (see the TODO below). */
export type NameInviterSource = "post_signup" | "referral_page";

export type NameInviterResult =
  | {
      kind: "named";
      /**
       * The member's own bonus eligibility as the API reported it (#3101).
       * Left out when the API sent no boolean: an API older than the field.
       */
      bonusEligible?: boolean;
    }
  /** A reason this build knows, with its own sentence. */
  | { kind: "refused"; reason: NameInviterRefusal }
  /** A refusal whose reason this build does not know yet: generic sentence. */
  | { kind: "refused"; reason: null }
  | { kind: "rate_limited" }
  /** Network failure, no client, or any other non-decision: worth a retry. */
  | { kind: "error" };

/** Only the one method this module calls, typed from the real client. */
export type NameInviterPoster = Pick<
  ReturnType<typeof getSharedMobileApiClient> extends Promise<infer C>
    ? NonNullable<C>
    : never,
  "post"
>;

export type NameMyInviterInput = {
  apiUrl: string | null | undefined;
  code: string;
  /** Both callers pass it already; it is not sent yet (see the TODO below). */
  source: NameInviterSource;
  client?: NameInviterPoster;
};

function refusalOf(value: unknown): NameInviterRefusal | null {
  return NAME_INVITER_REFUSALS.find((refusal) => refusal === value) ?? null;
}

export async function nameMyInviter({
  apiUrl,
  code,
  client,
}: NameMyInviterInput): Promise<NameInviterResult> {
  const normalized = normalizeInviteCode(typeof code === "string" ? code : "");
  // Nothing to send is the same answer the server gives an unknown code.
  if (!normalized) return { kind: "refused", reason: "not_found" };

  try {
    const api = client ?? (await getSharedMobileApiClient(apiUrl ?? ""));
    if (!api) return { kind: "error" };

    // TODO(api-invite-guard): add `source` to this body once the API PR that
    // accepts it (the invite-guard change adding `referral_cycle`) is deployed
    // to production. The global ValidationPipe runs with
    // `forbidNonWhitelisted: true`, so today's production API answers 400 to
    // any body carrying it, and an OTA can reach members before the API does.
    const body = await api.post<{
      named?: unknown;
      reason?: unknown;
      bonus_eligible?: unknown;
    }>("/user/referral-inviter", { code: normalized });

    if (body?.named === true) {
      // Only a real boolean is an answer; anything else reads as not sent.
      const eligible = body.bonus_eligible;
      return typeof eligible === "boolean"
        ? { bonusEligible: eligible, kind: "named" }
        : { kind: "named" };
    }
    if (body && typeof body === "object" && body.named === false) {
      return { kind: "refused", reason: refusalOf(body.reason) };
    }
    return { kind: "error" };
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      return { kind: "rate_limited" };
    }
    return { kind: "error" };
  }
}
