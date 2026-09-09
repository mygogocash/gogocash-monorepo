/**
 * Notification campaign admin endpoints.
 *
 * Thin transport over the shared admin axios client, so real mode goes through
 * the same-origin BFF (which attaches the Nest JWT) and mock mode goes through
 * `/api/mock` — exactly like every other admin surface.
 *
 * SEND IS ITS OWN FUNCTION and carries the recipient count the operator was
 * shown. That is not decoration: the API refuses the send when the audience no
 * longer resolves to that number, so a composer tab left open cannot blast an
 * audience nobody reviewed. Saving never sends, and there is no path here that
 * sends as a side effect of anything else.
 *
 * Server-side validation (copy lengths, in-app-path shape, market scoping,
 * status transitions) is NOT duplicated here. Failures reject; callers surface
 * them with `getApiErrorMessage`.
 */

import type {
  NotificationCampaign,
  NotificationCampaignAudience,
  NotificationCampaignAudiencePreview,
  NotificationCampaignInput,
  NotificationCampaignListResponse,
  NotificationCampaignResponse,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";

export const ADMIN_NOTIFICATION_CAMPAIGNS_PATH =
  "/admin/notification-campaigns";

function withMarket(path: string, market?: string): string {
  if (!market || market === "TH") return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}market=${encodeURIComponent(market)}`;
}

function readCampaign(data: unknown): NotificationCampaign {
  return (data as NotificationCampaignResponse).campaign;
}

export async function fetchAdminNotificationCampaigns(
  market?: string,
): Promise<NotificationCampaign[]> {
  const res = await client.get<NotificationCampaignListResponse>(
    withMarket(ADMIN_NOTIFICATION_CAMPAIGNS_PATH, market),
  );
  const campaigns = res.data?.campaigns;
  return Array.isArray(campaigns) ? campaigns : [];
}

/**
 * Dry run. Counts only, and shares the API's single audience query path with the
 * real fan-out, so this number is the number that actually gets walked.
 */
export async function previewNotificationCampaignAudience(
  audience: NotificationCampaignAudience,
  market?: string,
  options: { listEmails?: boolean; emailsCursor?: string } = {},
): Promise<NotificationCampaignAudiencePreview> {
  const res = await client.post<NotificationCampaignAudiencePreview>(
    withMarket(`${ADMIN_NOTIFICATION_CAMPAIGNS_PATH}/preview`, market),
    {
      audience,
      list_emails: options.listEmails === true,
      ...(options.emailsCursor ? { emails_cursor: options.emailsCursor } : {}),
    },
  );
  return res.data;
}

export async function createNotificationCampaign(
  input: NotificationCampaignInput,
  market?: string,
): Promise<NotificationCampaign> {
  const res = await client.post<NotificationCampaignResponse>(
    withMarket(ADMIN_NOTIFICATION_CAMPAIGNS_PATH, market),
    input,
  );
  return readCampaign(res.data);
}

export async function updateNotificationCampaign(
  id: string,
  input: NotificationCampaignInput,
  market?: string,
): Promise<NotificationCampaign> {
  const res = await client.put<NotificationCampaignResponse>(
    withMarket(`${ADMIN_NOTIFICATION_CAMPAIGNS_PATH}/${id}`, market),
    input,
  );
  return readCampaign(res.data);
}

/**
 * Start the send.
 *
 * `expectedRecipientCount` is the number shown in the confirmation dialog. The
 * API compares it against a fresh count and refuses on any drift, which is what
 * makes the confirmation meaningful rather than a formality.
 */
export async function sendNotificationCampaign(
  id: string,
  expectedRecipientCount: number,
  market?: string,
): Promise<NotificationCampaign> {
  const res = await client.post<NotificationCampaignResponse>(
    withMarket(`${ADMIN_NOTIFICATION_CAMPAIGNS_PATH}/${id}/send`, market),
    { expected_recipient_count: expectedRecipientCount },
  );
  return readCampaign(res.data);
}

/** Stop a campaign; an in-progress fan-out halts within the next chunk. */
export async function cancelNotificationCampaign(
  id: string,
  market?: string,
): Promise<NotificationCampaign> {
  const res = await client.post<NotificationCampaignResponse>(
    withMarket(`${ADMIN_NOTIFICATION_CAMPAIGNS_PATH}/${id}/cancel`, market),
    {},
  );
  return readCampaign(res.data);
}
