import { getSharedMobileApiClient } from "@mobile/api/sharedClient";

/**
 * Turn an invite code somebody typed into the person who owns it.
 *
 * The whole reason the typed-code field is worth building. A code on its own is
 * six characters nobody can check; the same code answered with a name and a
 * face is something the friend can confirm BEFORE they finish signing up. An
 * invitation that fails quietly is the complaint this programme keeps
 * generating, and this is what stops it failing quietly.
 *
 * `GET /user/referrer/:code` is public by necessity — the friend has no account
 * yet, which is the point of an invite — and returns the inviter's picture and
 * username and nothing else. It is rate-limited hard server-side because six
 * characters is short enough to guess at, so this module must not retry, loop,
 * or fire on every keystroke, or it spends that budget for a real member.
 */

export type InviterCard = { username: string; picture: string | null };

/**
 * Typed from the real client's own `get`, which resolves to the PARSED BODY
 * rather than a wrapper around it. Written this way deliberately: an invented
 * `{ data }` shape here once produced a screen that showed an error for every
 * successful answer, and a test built on the same invention agreed with it.
 */
export type InviterGetter = Pick<
  ReturnType<typeof getSharedMobileApiClient> extends Promise<infer C>
    ? NonNullable<C>
    : never,
  "get"
>;

export type LookUpInviterInput = {
  apiUrl: string | null | undefined;
  code: string;
  client?: InviterGetter;
};

/**
 * The stored form of a code: upper case, separators dropped, look-alikes
 * folded. Mirrors `normalizeReferralCode` on both the server and
 * `pendingReferral`, so a code read off a screenshot lands on the same string
 * all three of them hold.
 */
export function normalizeInviteCode(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

/** Six characters of Crockford Base32 — the shape the API mints. */
export function isCompleteInviteCode(value: string): boolean {
  return /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{6}$/.test(normalizeInviteCode(value));
}

/**
 * `null` means "we do not know that code", which is a real answer the screen
 * shows. A NETWORK failure returns null too — deliberate rather than lazy: the
 * alternative is a third state the field has to explain, on the screen where
 * people are already deciding whether to bother. Nothing is lost by it, because
 * a code that could not be checked is simply not attached, and the same
 * question can be answered afterwards for thirty days.
 */
export async function lookUpInviter({
  apiUrl,
  code,
  client,
}: LookUpInviterInput): Promise<InviterCard | null> {
  const normalized = normalizeInviteCode(code);
  // Never spend the server's rate-limit budget on something that cannot match.
  if (!isCompleteInviteCode(normalized)) return null;

  try {
    const api = client ?? (await getSharedMobileApiClient(apiUrl ?? ""));
    if (!api) return null;

    const body = await api.get<{ referrer?: unknown }>(
      `/user/referrer/${encodeURIComponent(normalized)}`,
    );
    const card = (body as { referrer?: unknown } | null)?.referrer;
    if (!card || typeof card !== "object") return null;

    const username = (card as { username?: unknown }).username;
    if (typeof username !== "string" || !username.trim()) return null;

    const picture = (card as { picture?: unknown }).picture;
    return {
      picture: typeof picture === "string" && picture.trim() ? picture : null,
      username: username.trim(),
    };
  } catch {
    return null;
  }
}
