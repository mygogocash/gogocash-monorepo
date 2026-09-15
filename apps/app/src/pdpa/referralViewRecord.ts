import { readPdpaConsentHeaders } from "@mobile/pdpa/consentHeaders";

/**
 * What our backend still holds about this device's invite landings, and a way
 * to be rid of it early (C2).
 *
 * A friend who opens an invitation gets a temporary record — device, how far
 * they got, where they stopped — that deletes itself 90 days after their last
 * click. This is how the privacy screen shows that record and how the person
 * can end it sooner.
 *
 * Unlike the funnel beacons, both calls are awaited and answer back: a screen
 * is showing the result to the person who asked.
 *
 * Neither ever throws. Who this device is comes from the install header the app
 * already sends everywhere, so a caller can only ever ask about, and delete,
 * what their own device wrote.
 */

export type ReferralViewRecord = {
  /** ISO date the last record disappears on its own; null when none is held. */
  deletesOn: string | null;
  held: number;
};

export type ReferralViewRecordInput = {
  apiUrl: string | null | undefined;
  fetchImpl?: typeof fetch;
  /** Injectable for tests; production uses the app-wide consent read. */
  readHeaders?: () => Promise<Record<string, string>>;
};

const NOTHING_HELD: ReferralViewRecord = { deletesOn: null, held: 0 };

async function callReferralView(
  { apiUrl, fetchImpl, readHeaders = readPdpaConsentHeaders }: ReferralViewRecordInput,
  method: "DELETE" | "GET",
): Promise<Record<string, unknown> | null> {
  const base = typeof apiUrl === "string" ? apiUrl.replace(/\/+$/, "") : "";
  if (!base) return null;

  const send = fetchImpl ?? globalThis.fetch;
  if (typeof send !== "function") return null;

  // Blocked storage or a private window loses the identity, not the request.
  // Without the header the server answers "nothing held", which is the truth
  // for a device it cannot recognise.
  const headers = await Promise.resolve()
    .then(readHeaders)
    .catch(() => ({}) as Record<string, string>);

  const response = await send(`${base}/user/referral-view`, {
    headers: { "Content-Type": "application/json", ...headers },
    method,
  });
  if (!response?.ok) return null;

  return (await response.json()) as Record<string, unknown>;
}

/**
 * Nothing held is the fallback for every failure. A privacy screen showing an
 * error where the answer belongs reads as a refusal to the person asking, and
 * "nothing held" is also what it shows when there genuinely is nothing.
 */
export async function readReferralViewRecord(
  input: ReferralViewRecordInput,
): Promise<ReferralViewRecord> {
  try {
    const body = await callReferralView(input, "GET");
    if (!body) return NOTHING_HELD;

    const held = Number(body.held ?? 0);
    const deletesOn =
      typeof body.deletes_on === "string" ? body.deletes_on : null;

    return Number.isFinite(held) && held > 0
      ? { deletesOn, held }
      : NOTHING_HELD;
  } catch {
    return NOTHING_HELD;
  }
}

/**
 * The one place on this screen where honesty beats a soft landing: telling
 * somebody their record is gone when the delete never happened is the worst
 * outcome here, so a failure says so and the screen can offer to try again.
 */
export async function forgetReferralViewRecord(
  input: ReferralViewRecordInput,
): Promise<{ deleted: number; ok: boolean }> {
  try {
    const body = await callReferralView(input, "DELETE");
    if (!body) return { deleted: 0, ok: false };

    const deleted = Number(body.deleted ?? 0);
    return { deleted: Number.isFinite(deleted) ? deleted : 0, ok: true };
  } catch {
    return { deleted: 0, ok: false };
  }
}
