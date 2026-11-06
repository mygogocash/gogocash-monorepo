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
 * APPROVE AND RETRACT ARE THEIR OWN FUNCTIONS too. Approval is a second admin
 * signing off the campaign's saved content (the API refuses the author and the
 * last editor); retract hides a sent in-app update from every member's feed.
 *
 * Server-side validation (copy lengths, in-app-path shape, market scoping,
 * status transitions, the in-app update rules) is NOT duplicated here.
 * Failures reject with the response object the shared client passes on;
 * `readNotificationCampaignError` reads its stable `code`.
 */

import {
  NOTIFICATION_CAMPAIGN_ERROR_CODES,
  type CampaignCategory,
  type NotificationCampaign,
  type NotificationCampaignAudience,
  type NotificationCampaignAudiencePreview,
  type NotificationCampaignErrorCode,
  type NotificationCampaignInput,
  type NotificationCampaignListResponse,
  type NotificationCampaignResponse,
  type NotificationCampaignRetractInput,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";

const ADMIN_NOTIFICATION_CAMPAIGNS_PATH = "/admin/notification-campaigns";

function withMarket(path: string, market?: string): string {
  if (!market || market === "TH") return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}market=${encodeURIComponent(market)}`;
}

/** `/admin/notification-campaigns/:id[/action]`, with the id path-encoded. */
function campaignPath(id: string, action?: string): string {
  const base = `${ADMIN_NOTIFICATION_CAMPAIGNS_PATH}/${encodeURIComponent(id)}`;
  return action ? `${base}/${action}` : base;
}

function readCampaign(data: unknown): NotificationCampaign {
  return (data as NotificationCampaignResponse).campaign;
}

/**
 * The campaign list plus the API's "GoGoCash updates" switches.
 *
 * The switches are `true` only when the API says exactly `true`. An older API,
 * or mock mode, that does not report them reads as off, so the composer locks
 * In-app and Promotional rather than offering a send the API would refuse.
 */
type NotificationCampaignList = {
  campaigns: NotificationCampaign[];
  /** `NOTIFICATION_CAMPAIGNS_ENABLED` on this API: may a campaign be sent at all. */
  sendingEnabled: boolean;
  /** `CAMPAIGN_INBOX_ENABLED` on this API. */
  inboxEnabled: boolean;
  /** `PROMO_UPDATES_ENABLED` on this API. */
  promoUpdatesEnabled: boolean;
};

export async function fetchAdminNotificationCampaigns(
  market?: string,
): Promise<NotificationCampaignList> {
  const res = await client.get<NotificationCampaignListResponse>(
    withMarket(ADMIN_NOTIFICATION_CAMPAIGNS_PATH, market),
  );
  const campaigns = res.data?.campaigns;
  return {
    campaigns: Array.isArray(campaigns) ? campaigns : [],
    sendingEnabled: res.data?.sending_enabled === true,
    inboxEnabled: res.data?.inbox_enabled === true,
    promoUpdatesEnabled: res.data?.promo_updates_enabled === true,
  };
}

/**
 * Dry run. Counts only, and shares the API's single audience query path with the
 * real fan-out, so this number is the number that actually gets walked.
 */
export async function previewNotificationCampaignAudience(
  audience: NotificationCampaignAudience,
  market?: string,
  options: {
    listEmails?: boolean;
    emailsCursor?: string;
    /** When promotional, the in-app reach follows the promotional consent mode. */
    category?: CampaignCategory;
  } = {},
): Promise<NotificationCampaignAudiencePreview> {
  const res = await client.post<NotificationCampaignAudiencePreview>(
    withMarket(`${ADMIN_NOTIFICATION_CAMPAIGNS_PATH}/preview`, market),
    {
      audience,
      list_emails: options.listEmails === true,
      ...(options.emailsCursor ? { emails_cursor: options.emailsCursor } : {}),
      ...(options.category ? { category: options.category } : {}),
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
    withMarket(campaignPath(id), market),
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
 *
 * `expectedUpdatedAt` is the `updated_at` of the row on the sender's screen
 * (#5265), as on approve: the API refuses the send (409 `CAMPAIGN_CHANGED`)
 * when the campaign was saved since, so a newer save, approved since, is never
 * sent unseen. Page 50 and the classic composer both send it, and neither
 * offers a send for a row that reported no version (fail closed); it is left
 * out of the body only when not given, which the API still takes from an
 * older admin build.
 */
export async function sendNotificationCampaign(
  id: string,
  expectedRecipientCount: number,
  market?: string,
  expectedUpdatedAt?: string,
): Promise<NotificationCampaign> {
  const res = await client.post<NotificationCampaignResponse>(
    withMarket(campaignPath(id, "send"), market),
    expectedUpdatedAt
      ? {
          expected_recipient_count: expectedRecipientCount,
          expected_updated_at: expectedUpdatedAt,
        }
      : { expected_recipient_count: expectedRecipientCount },
  );
  return readCampaign(res.data);
}

/** Stop a campaign; an in-progress fan-out halts within the next chunk. */
export async function cancelNotificationCampaign(
  id: string,
  market?: string,
): Promise<NotificationCampaign> {
  const res = await client.post<NotificationCampaignResponse>(
    withMarket(campaignPath(id, "cancel"), market),
    {},
  );
  return readCampaign(res.data);
}

/**
 * Second-admin approval of the campaign as the approver was shown it. The API
 * refuses the author and the last editor (403 `SELF_APPROVAL_FORBIDDEN`) and an
 * approval racing an edit (409 `CAMPAIGN_CHANGED`); any later edit clears it.
 *
 * `expectedUpdatedAt` is the `updated_at` of the row on the approver's screen.
 * Without it the API can only pin to what it loads inside the approve request,
 * so an approver looking at a stale screen would sign off copy the author
 * saved after that screen loaded. It is left out only when the row reported
 * no version.
 */
export async function approveNotificationCampaign(
  id: string,
  expectedUpdatedAt: string | undefined,
  market?: string,
): Promise<NotificationCampaign> {
  const res = await client.post<NotificationCampaignResponse>(
    withMarket(campaignPath(id, "approve"), market),
    expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {},
  );
  return readCampaign(res.data);
}

/**
 * Take a sent in-app update down from every member's feed at once. Push and
 * email already delivered are not recalled. The reason is staff-only.
 */
export async function retractNotificationCampaign(
  id: string,
  reason: string,
  market?: string,
): Promise<NotificationCampaign> {
  const body: NotificationCampaignRetractInput = { reason };
  const res = await client.post<NotificationCampaignResponse>(
    withMarket(campaignPath(id, "retract"), market),
    body,
  );
  return readCampaign(res.data);
}

const CAMPAIGN_ERROR_CODES = new Set<string>(NOTIFICATION_CAMPAIGN_ERROR_CODES);

/**
 * Status and contract `code` of a rejected campaign request.
 *
 * The shared client rejects with the axios RESPONSE (`{ status, data }`), not
 * the axios error, so both shapes are read. A `code` outside
 * `NOTIFICATION_CAMPAIGN_ERROR_CODES` is dropped rather than trusted.
 */
export function readNotificationCampaignError(error: unknown): {
  status: number | null;
  code: NotificationCampaignErrorCode | null;
} {
  const shape = (error ?? {}) as {
    status?: unknown;
    data?: { code?: unknown };
    response?: { status?: unknown; data?: { code?: unknown } };
  };
  const status = shape.response?.status ?? shape.status;
  const code = shape.response?.data?.code ?? shape.data?.code;
  return {
    status: typeof status === "number" ? status : null,
    code:
      typeof code === "string" && CAMPAIGN_ERROR_CODES.has(code)
        ? (code as NotificationCampaignErrorCode)
        : null,
  };
}
