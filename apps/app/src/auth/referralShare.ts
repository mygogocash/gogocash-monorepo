import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";

/**
 * Tell our own backend that the member SENT their invite link.
 *
 * A PostHog event already fires beside this one, and it is not a substitute:
 * that event reaches us only if the member accepted analytics, and it lands in
 * a third party's store rather than ours. The funnel needs the send in our own
 * database on EVERY share, or the top bar of it is a guess.
 *
 * It sends the channel and nothing else. Who is sharing comes from the bearer,
 * and which code from their own account — both are the server's own facts, and
 * a body that could name either would invite a signed-in member to write sends
 * into somebody else's funnel.
 *
 * No consent gate, deliberately, and the difference from the landing beacon is
 * the whole reason: this is a signed-in member's own action on their own screen
 * about their own code, not an observation of a stranger with no account.
 */

export type ReportReferralShareInput = {
  channel: string;
  /** Injectable for tests; production always uses the shared session client. */
  getClient?: () => Promise<{
    post: (path: string, body: unknown) => Promise<unknown>;
  } | null>;
};

export async function reportReferralShare({
  channel,
  getClient = () => getSharedMobileApiClient(getMobileEnv().apiUrl),
}: ReportReferralShareInput): Promise<void> {
  try {
    const client = await getClient();
    // Signed out, or a platform with no session store: there is no link of
    // their own to send, so there is nothing to report and nothing to fail.
    if (!client) return;
    await client.post("/user/referral-share", { channel });
  } catch {
    // The member tapped Share and is waiting for the share sheet. A lost funnel
    // row is always cheaper than an error in front of that.
  }
}
