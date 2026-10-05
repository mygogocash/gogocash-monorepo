import { getSharedMobileApiClient } from "@mobile/api/sharedClient";

/**
 * "I invited this friend, and it was never counted" (C3).
 *
 * An invitation is lost more often than it looks — a link opened in one browser
 * and finished in another, or an app that strips the code on the way through.
 * The invitation happened; we simply never saw it.
 *
 * THE INVITER FILES IT (owner call 2026-09-17). They name the friend by a
 * detail the friend handed them: an email, a phone number, or the User ID shown
 * on the friend's own profile page. `method` says which — never sniffed from
 * the value's shape, because a mistyped email silently becoming a failed User
 * ID lookup would show a refusal about the wrong thing.
 *
 * Filing pays nobody and changes nothing on its own. A person settles it in the
 * admin queue, and only an approval sets who that friend was invited by. The
 * screen has to say that, because someone who thinks they are claiming money
 * reads a rejection very differently from someone who knows they asked us to
 * correct a record.
 *
 * The refusal reason comes back so the screen can say WHY. "Something went
 * wrong" on a screen like this sends somebody to support for an answer we
 * already have.
 */

export const REFERRAL_CLAIM_METHODS = ["email", "phone", "user_id"] as const;

export type ReferralClaimMethod = (typeof REFERRAL_CLAIM_METHODS)[number];

export type ReferralClaimRefusal =
  | "already_pending"
  | "already_referred"
  | "not_found"
  | "referral_cycle"
  | "self_referral";

export type ReferralClaimResult = {
  filed: boolean;
  reason: ReferralClaimRefusal | null;
};

/**
 * Only the one method this module calls, typed the way the real client types
 * it: `post` resolves to the PARSED BODY, not to a wrapper around it.
 *
 * Written against the client's own signature rather than a hand-rolled shape,
 * because the first pass invented `{ data }` — a shape the client has never
 * returned — and a test built on the same invention agreed with it. The screen
 * showed "please try again" for every refusal the server spelled out.
 */
export type ReferralClaimPoster = Pick<
  ReturnType<typeof getSharedMobileApiClient> extends Promise<infer C>
    ? NonNullable<C>
    : never,
  "post"
>;

export type FileReferralClaimInput = {
  apiUrl: string | null | undefined;
  method: ReferralClaimMethod;
  value: string;
  client?: ReferralClaimPoster;
};

function refusalOf(value: unknown): ReferralClaimRefusal | null {
  const refusals: ReferralClaimRefusal[] = [
    "already_pending",
    "already_referred",
    "not_found",
    "referral_cycle",
    "self_referral",
  ];
  return refusals.find((refusal) => refusal === value) ?? null;
}

export async function fileReferralClaim({
  apiUrl,
  method,
  value,
  client,
}: FileReferralClaimInput): Promise<ReferralClaimResult> {
  const trimmed = typeof value === "string" ? value.trim() : "";
  // An empty box is the same answer the server gives an unmatchable one, so the
  // member reads one sentence about their details rather than two.
  if (!trimmed) return { filed: false, reason: "not_found" };

  try {
    const api = client ?? (await getSharedMobileApiClient(apiUrl ?? ""));
    if (!api) return { filed: false, reason: null };

    const body = await api.post<{ filed?: boolean; reason?: unknown }>(
      "/user/referral-claim",
      { method, value: trimmed },
    );

    return { filed: body?.filed === true, reason: refusalOf(body?.reason) };
  } catch {
    // A network failure is not a refusal, and must not be shown as one: telling
    // somebody their report was rejected when we never asked is worse than
    // telling them to try again.
    return { filed: false, reason: null };
  }
}
