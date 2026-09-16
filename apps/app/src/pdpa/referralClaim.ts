import { getSharedMobileApiClient } from "@mobile/api/sharedClient";

/**
 * "Somebody invited me, and it was not counted" (C3).
 *
 * An invitation is lost more often than it looks — a link opened in one browser
 * and finished in another, or an app that strips the code on the way through.
 * The invitation happened; we simply never saw it.
 *
 * Filing a claim pays nobody and changes nothing on its own. A person settles
 * it in the admin queue, and only an approval sets who the member was invited
 * by. The screen has to say that, because a member who thinks they are claiming
 * money will read a rejection very differently from one who knows they are
 * asking us to correct a record.
 *
 * The refusal reason comes back so the screen can say WHY. "Something went
 * wrong" on a screen like this sends somebody to support for an answer we
 * already have.
 */

export type ReferralClaimRefusal =
  | "already_pending"
  | "already_referred"
  | "self_referral"
  | "unknown_code"
  | "window_closed";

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
  value: string;
  client?: ReferralClaimPoster;
};

function refusalOf(value: unknown): ReferralClaimRefusal | null {
  const refusals: ReferralClaimRefusal[] = [
    "already_pending",
    "already_referred",
    "self_referral",
    "unknown_code",
    "window_closed",
  ];
  return refusals.find((refusal) => refusal === value) ?? null;
}

export async function fileReferralClaim({
  apiUrl,
  value,
  client,
}: FileReferralClaimInput): Promise<ReferralClaimResult> {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return { filed: false, reason: "unknown_code" };

  try {
    const api = client ?? (await getSharedMobileApiClient(apiUrl ?? ""));
    if (!api) return { filed: false, reason: null };

    const body = await api.post<{ filed?: boolean; reason?: unknown }>(
      "/user/referral-claim",
      { value: trimmed },
    );

    return { filed: body?.filed === true, reason: refusalOf(body?.reason) };
  } catch {
    // A network failure is not a refusal, and must not be shown as one: telling
    // somebody their invitation was rejected when we never asked is worse than
    // telling them to try again.
    return { filed: false, reason: null };
  }
}
