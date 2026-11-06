/**
 * Admin mock for Campaigns and email, redesign page 50 (#4239). Fixture-only;
 * the real API never reaches this module.
 *
 * Switch only. It answers when NEXT_PUBLIC_ADMIN_V2_MOCK names `campaigns`
 * (or `*` for empty and error); otherwise it returns null, and mockApiCore
 * answers the classic Notifications page as today.
 *
 * States for `campaigns`:
 *   board  the campaign routes as the API answers them
 *          (notification-campaign-admin.controller.ts): seven Thai
 *          campaigns, sending on, In-app and Promotional off. Approve refuses
 *          a role below Admin in RolesGuard's words, and the writer and the
 *          last editor in the service's words (every mock sign-in is admin
 *          a1); Send checks the switch (503 CAMPAIGN_SENDING_DISABLED), the
 *          version on the sender's screen (#5265), In-app, the Promotional
 *          lock (409 PROMO_UPDATES_LOCKED), the approval and the confirmed
 *          count.
 *          Every campaign that can still send needs a second admin (D5,
 *          #4232); the sent and the cancelled push-only ones left draft
 *          before D5, so they answer the earlier rule, as the API does.
 *   off    board, with sending switched off on the environment (board 1D).
 *   empty  no campaigns and no member emails, sending on.
 *   error  500 on the campaign list and on Member emails.
 * "*" applies empty and error; an exact key wins over "*". Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="campaigns:board" npm run dev
 * Member emails (slice 2): board and off fall through to the core's eight members.
 *
 * Only Thailand has campaigns. Writes are kept in this process (restart the
 * dev server to start again). Retract is on no board: the core answers 404.
 */
// Types only, from the contracts package outside src: mockApiCore loads this
// module, and every lib/api module loads the axios client, which loads
// mockApiCore (no-circular-deps.test.ts).
import type {
  NotificationCampaign,
  NotificationCampaignAudience,
  NotificationCampaignChannel,
  NotificationCampaignCopyByLocale,
  NotificationCampaignStatus,
} from "@gogocash/contracts";

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type CampaignsState = "board" | "off" | "empty" | "error";

const KEY = "campaigns";
const LIST = "admin/notification-campaigns";

/** Every mock sign-in is admin a1 (app/api/auth/[...nextauth]/route.ts); a2 is the other admin. */
const SIGNED_IN = "a1";
const OTHER = "a2";

/** RolesGuard's words (apps/api/src/admin/roles.guard.ts). */
const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
/** notification-campaign.service.ts. */
const NOT_FOUND_MESSAGE = "Campaign not found";
const SENDING_OFF_MESSAGE =
  "Campaign sending is switched off on this environment, so this send did not start.";
const INBOX_OFF_MESSAGE =
  "In-app updates are switched off on this environment.";
const PROMO_LOCKED_MESSAGE =
  "Promotional updates are locked until the legal review is complete.";
const APPROVAL_REQUIRED_MESSAGE =
  "A second admin must approve this campaign before it is sent.";
const SELF_APPROVAL_MESSAGE =
  "You wrote or last edited this campaign, so another admin must approve it.";
const CHANGED_MESSAGE =
  "This campaign changed while you were reviewing it. Reload it and approve again.";
/** Send's words for the same refusal (#5265); the classic mock answers them too. */
export const SEND_CHANGED_MESSAGE =
  "This campaign changed while you were reviewing it. Reload it and try again.";
const SCHEDULE_COUNT_MESSAGE =
  "A scheduled campaign requires the recipient count from a fresh audience preview.";
/** Mock words: the API's ValidationPipe words for a missing field differ. */
const COPY_REQUIRED_MESSAGE =
  "A name and the English title and body are required.";

const EDITABLE: readonly NotificationCampaignStatus[] = [
  "draft",
  "scheduled",
  "review_required",
];
const CANCELLABLE: readonly NotificationCampaignStatus[] = [
  ...EDITABLE,
  "sending",
];
/** Admin and Super Admin pass @Roles('approver'); editors and viewers do not. */
const APPROVERS = new Set(["super_admin", "superadmin", "admin", "approver"]);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Every member in Thailand, as the preview counts them. */
const EVERYONE = 1420;
/** Members on the gogopass tier. */
const GOGOPASS = 312;

function seed(now: number): NotificationCampaign[] {
  const at = (ms: number) => new Date(ms).toISOString();
  const row = (
    fields: Omit<NotificationCampaign, "created_at" | "updated_at"> & {
      createdMs: number;
    },
  ): NotificationCampaign => {
    const { createdMs, ...rest } = fields;
    return { ...rest, created_at: at(createdMs), updated_at: at(createdMs) };
  };
  return [
    row({
      id: "cmp-0001-aaaaaaaa",
      name: "Songkran cashback week",
      status: "draft",
      copy: {
        en: {
          title: "Earn up to 12% back this week",
          body: "Shop your favourite brands and get cashback.",
          cta_label: "Shop now",
        },
        th: {
          title: "รับเงินคืนสูงสุด 12% สัปดาห์นี้",
          body: "ช้อปแบรนด์โปรดแล้วรับเงินคืน",
          cta_label: "ช้อปเลย",
        },
      },
      audience: { markets: ["TH"], countries: ["TH"] },
      channels: ["push", "inbox"],
      path: "/brand",
      category: "service",
      scheduled_at: null,
      sent_at: null,
      recipient_count: 0,
      approval_required: true,
      created_by: OTHER,
      updated_by: OTHER,
      createdMs: now - 2 * HOUR,
    }),
    row({
      id: "cmp-0002-bbbbbbbb",
      name: "Weekend shopping reminder",
      status: "draft",
      copy: {
        en: {
          title: "Up to 8% back on fashion",
          body: "Your weekend picks earn cashback.",
          cta_label: "See brands",
        },
      },
      audience: { markets: ["TH"], membership_tiers: ["gogopass"] },
      channels: ["push", "inbox"],
      path: "/brand",
      category: "service",
      scheduled_at: null,
      sent_at: null,
      recipient_count: 0,
      approval_required: true,
      created_by: SIGNED_IN,
      updated_by: SIGNED_IN,
      createdMs: now - 3 * HOUR,
    }),
    row({
      id: "cmp-0003-cccccccc",
      name: "New brands this week",
      status: "scheduled",
      copy: {
        en: {
          title: "New brands to explore",
          body: "Fresh shops joined GoGoCash.",
        },
        th: {
          title: "แบรนด์ใหม่ให้ลอง",
          body: "ร้านใหม่เข้าร่วม GoGoCash แล้ว",
        },
      },
      audience: { markets: ["TH"] },
      channels: ["push", "email"],
      scheduled_at: at(now + 3 * DAY),
      scheduled_recipient_count: EVERYONE,
      sent_at: null,
      recipient_count: 0,
      approval_required: true,
      created_by: OTHER,
      updated_by: OTHER,
      createdMs: now - DAY,
    }),
    row({
      id: "cmp-0004-dddddddd",
      name: "Payday reminder",
      status: "review_required",
      copy: { en: { title: "Payday is here", body: "Check your wallet." } },
      audience: { markets: ["TH"] },
      channels: ["push"],
      scheduled_at: at(now - 2 * HOUR),
      scheduled_recipient_count: EVERYONE,
      schedule_actual_recipient_count: 1388,
      schedule_review_reason: "audience_drift",
      sent_at: null,
      recipient_count: 0,
      approval_required: true,
      created_by: OTHER,
      updated_by: OTHER,
      createdMs: now - 2 * DAY,
    }),
    row({
      id: "cmp-0005-eeeeeeee",
      name: "Wallet update",
      status: "sent",
      copy: {
        en: { title: "Your wallet has a new look", body: "Open it to see." },
      },
      audience: { markets: ["TH"] },
      channels: ["push"],
      scheduled_at: null,
      sent_at: at(now - HOUR),
      recipient_count: EVERYONE,
      approval_required: false,
      created_by: OTHER,
      updated_by: OTHER,
      sent_by: OTHER,
      createdMs: now - 3 * DAY,
    }),
    row({
      id: "cmp-0006-ffffffff",
      name: "Bank holiday notice",
      status: "draft",
      copy: {
        en: {
          title: "Withdrawals on the holiday",
          body: "Banks are closed on Monday.",
        },
      },
      audience: { markets: ["TH"] },
      channels: ["email"],
      scheduled_at: null,
      sent_at: null,
      recipient_count: 0,
      approval_required: true,
      created_by: SIGNED_IN,
      updated_by: SIGNED_IN,
      createdMs: now - 4 * DAY,
    }),
    row({
      id: "cmp-0007-gggggggg",
      name: "Old test message",
      status: "cancelled",
      copy: { en: { title: "Test", body: "Please ignore." } },
      audience: { markets: ["TH"] },
      channels: ["push"],
      scheduled_at: null,
      sent_at: null,
      recipient_count: 0,
      approval_required: false,
      created_by: SIGNED_IN,
      updated_by: SIGNED_IN,
      createdMs: now - 9 * DAY,
    }),
  ];
}

let store: { seeded: boolean; rows: NotificationCampaign[] } | null = null;
let seq = 8;

/** Tests start each case from the seeded campaigns. */
export function resetMockCampaigns(): void {
  store = null;
  seq = 8;
}

function rowsFor(state: CampaignsState): NotificationCampaign[] {
  const seeded = state !== "empty";
  if (store === null || store.seeded !== seeded) {
    store = { seeded, rows: seeded ? seed(Date.now()) : [] };
  }
  return store.rows;
}

function stateFor(): CampaignsState | null {
  const states = new Map<string, string>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name) states.set(name, state);
  }
  const exact = states.get(KEY);
  if (
    exact === "board" ||
    exact === "off" ||
    exact === "empty" ||
    exact === "error"
  ) {
    return exact;
  }
  const any = states.get("*");
  if (any === "empty" || any === "error") return any;
  return null;
}

/** The API's error envelope; the campaign codes pass the global filter. */
function envelope(
  statusCode: number,
  message: string,
  path: string,
  code?: string,
): MockApiResult {
  return {
    status: statusCode,
    body: {
      statusCode,
      message,
      ...(code ? { code } : {}),
      timestamp: new Date().toISOString(),
      path,
    },
  };
}

/** The preview's count: Thailand only; a tier narrows it. */
function countFor(audience: NotificationCampaignAudience | undefined): number {
  const countries = (audience?.countries ?? []).map((value) =>
    String(value).trim().toUpperCase(),
  );
  const tiers = (audience?.membership_tiers ?? []).map((value) =>
    String(value).trim().toLowerCase(),
  );
  if (countries.length > 0 && !countries.includes("TH")) return 0;
  if (tiers.length > 0) return tiers.includes("gogopass") ? GOGOPASS : 0;
  return EVERYONE;
}

type SaveFields = Pick<
  NotificationCampaign,
  | "name"
  | "copy"
  | "audience"
  | "channels"
  | "path"
  | "category"
  | "expires_at"
  | "scheduled_at"
  | "scheduled_recipient_count"
>;

function parseSave(body: unknown): { error: string } | { fields: SaveFields } {
  const raw = (body ?? {}) as Record<string, unknown>;
  const name = String(raw.name ?? "").trim();
  const copy = (raw.copy ?? {}) as NotificationCampaignCopyByLocale;
  if (
    !name ||
    !String(copy.en?.title ?? "").trim() ||
    !String(copy.en?.body ?? "").trim()
  ) {
    return { error: COPY_REQUIRED_MESSAGE };
  }
  const scheduledAt =
    typeof raw.scheduled_at === "string" && raw.scheduled_at
      ? raw.scheduled_at
      : null;
  const expected = raw.expected_recipient_count;
  if (
    scheduledAt &&
    (typeof expected !== "number" ||
      !Number.isInteger(expected) ||
      expected < 0)
  ) {
    return { error: SCHEDULE_COUNT_MESSAGE };
  }
  const channels = (Array.isArray(raw.channels) ? raw.channels : []).filter(
    (value): value is NotificationCampaignChannel =>
      value === "push" || value === "email" || value === "inbox",
  );
  const audience = (raw.audience ?? {}) as NotificationCampaignAudience;
  return {
    fields: {
      name,
      copy,
      audience: {
        markets: ["TH"],
        ...(audience.countries?.length
          ? { countries: audience.countries }
          : {}),
        ...(audience.membership_tiers?.length
          ? { membership_tiers: audience.membership_tiers }
          : {}),
      },
      channels: channels.length > 0 ? channels : ["push"],
      ...(typeof raw.path === "string" && raw.path.trim()
        ? { path: raw.path.trim() }
        : {}),
      ...(raw.category === "service" || raw.category === "promotional"
        ? { category: raw.category }
        : {}),
      ...(typeof raw.expires_at === "string"
        ? { expires_at: raw.expires_at }
        : {}),
      scheduled_at: scheduledAt,
      ...(scheduledAt && typeof expected === "number"
        ? { scheduled_recipient_count: expected }
        : {}),
    },
  };
}

function save(
  rows: NotificationCampaign[],
  id: string | null,
  body: unknown,
): MockApiResult {
  const path = id === null ? LIST : `${LIST}/${id}`;
  const parsed = parseSave(body);
  if ("error" in parsed) return envelope(400, parsed.error, path);
  const now = new Date().toISOString();
  const status: NotificationCampaignStatus = parsed.fields.scheduled_at
    ? "scheduled"
    : "draft";
  if (id === null) {
    const created: NotificationCampaign = {
      id: `cmp-${String(seq++).padStart(4, "0")}-mock`,
      status,
      ...parsed.fields,
      sent_at: null,
      recipient_count: 0,
      // D5 (#4232): every campaign needs a second admin before it sends.
      approval_required: true,
      created_by: SIGNED_IN,
      updated_by: SIGNED_IN,
      created_at: now,
      updated_at: now,
    };
    rows.unshift(created);
    return { status: 200, body: { campaign: created } };
  }
  const index = rows.findIndex((campaign) => campaign.id === id);
  if (index === -1) return envelope(404, NOT_FOUND_MESSAGE, path);
  const current = rows[index];
  if (!EDITABLE.includes(current.status)) {
    return envelope(
      409,
      `A campaign that is ${current.status} can no longer be edited.`,
      path,
    );
  }
  // Any edit voids a second-admin approval (notification-campaign.service.ts update).
  const edited: NotificationCampaign = {
    id: current.id,
    status,
    ...parsed.fields,
    sent_at: current.sent_at ?? null,
    recipient_count: current.recipient_count ?? 0,
    approval_required: true,
    created_by: current.created_by,
    updated_by: SIGNED_IN,
    created_at: current.created_at,
    updated_at: now,
  };
  rows[index] = edited;
  return { status: 200, body: { campaign: edited } };
}

/**
 * The API compares a version as an instant (`getTime()`), so the mocks do
 * too: the same time written with an offset or without milliseconds matches,
 * and a string that is not a time never does (NaN equals nothing).
 */
export function sameCampaignVersion(
  shown: string,
  stored: string | undefined,
): boolean {
  return Date.parse(shown) === Date.parse(stored ?? "");
}

function send(
  state: CampaignsState,
  rows: NotificationCampaign[],
  id: string,
  body: unknown,
): MockApiResult {
  const path = `${LIST}/${id}/send`;
  const campaign = rows.find((row) => row.id === id);
  if (!campaign) return envelope(404, NOT_FOUND_MESSAGE, path);
  if (!EDITABLE.includes(campaign.status)) {
    return envelope(409, `This campaign is already ${campaign.status}.`, path);
  }
  // The switch after the status, as the API checks it (#5265).
  if (state === "off") {
    return envelope(
      503,
      SENDING_OFF_MESSAGE,
      path,
      "CAMPAIGN_SENDING_DISABLED",
    );
  }
  // The version on the sender's screen, checked before the gates, as the
  // API does (#5265).
  const shown = (body as { expected_updated_at?: unknown } | undefined)
    ?.expected_updated_at;
  if (
    typeof shown === "string" &&
    !sameCampaignVersion(shown, campaign.updated_at)
  ) {
    return envelope(409, SEND_CHANGED_MESSAGE, path, "CAMPAIGN_CHANGED");
  }
  if ((campaign.channels ?? []).includes("inbox")) {
    return envelope(503, INBOX_OFF_MESSAGE, path, "CAMPAIGN_INBOX_DISABLED");
  }
  // The list reports Promotional locked, so the send refuses a promotional
  // campaign whatever its channels, after In-app and before the approval, as
  // the API's sendGate does (#5265).
  if (campaign.category === "promotional") {
    return envelope(409, PROMO_LOCKED_MESSAGE, path, "PROMO_UPDATES_LOCKED");
  }
  if (campaign.approval_required === true && !campaign.approved_by) {
    return envelope(409, APPROVAL_REQUIRED_MESSAGE, path, "APPROVAL_REQUIRED");
  }
  const expected = Number(
    (body as { expected_recipient_count?: unknown } | undefined)
      ?.expected_recipient_count,
  );
  const count = countFor(campaign.audience);
  if (expected !== count) {
    return envelope(
      409,
      `The audience now resolves to ${count} member(s), not the ${expected} you confirmed. Review the audience and try again.`,
      path,
    );
  }
  const now = new Date().toISOString();
  campaign.status = count === 0 ? "sent" : "sending";
  campaign.recipient_count = count;
  campaign.sent_at = count === 0 ? now : null;
  campaign.sent_by = SIGNED_IN;
  campaign.updated_at = now;
  return { status: 200, body: { campaign } };
}

function cancel(rows: NotificationCampaign[], id: string): MockApiResult {
  const path = `${LIST}/${id}/cancel`;
  const campaign = rows.find((row) => row.id === id);
  if (!campaign) return envelope(404, NOT_FOUND_MESSAGE, path);
  if (!CANCELLABLE.includes(campaign.status)) {
    return envelope(
      409,
      `A campaign that is ${campaign.status} cannot be cancelled.`,
      path,
    );
  }
  campaign.status = "cancelled";
  campaign.updated_at = new Date().toISOString();
  return { status: 200, body: { campaign } };
}

function approve(
  rows: NotificationCampaign[],
  id: string,
  role: string | undefined,
  body: unknown,
): MockApiResult {
  const path = `${LIST}/${id}/approve`;
  if (!APPROVERS.has(role ?? "")) return envelope(403, FORBIDDEN_MESSAGE, path);
  const campaign = rows.find((row) => row.id === id);
  if (!campaign) return envelope(404, NOT_FOUND_MESSAGE, path);
  if (!EDITABLE.includes(campaign.status)) {
    return envelope(
      409,
      `A campaign that is ${campaign.status} cannot be approved.`,
      path,
      "APPROVAL_NOT_ALLOWED",
    );
  }
  if (campaign.created_by === SIGNED_IN || campaign.updated_by === SIGNED_IN) {
    return envelope(
      403,
      SELF_APPROVAL_MESSAGE,
      path,
      "SELF_APPROVAL_FORBIDDEN",
    );
  }
  if (campaign.approved_by === SIGNED_IN) {
    return { status: 200, body: { campaign } };
  }
  const shown = (body as { expected_updated_at?: unknown } | undefined)
    ?.expected_updated_at;
  if (
    typeof shown === "string" &&
    !sameCampaignVersion(shown, campaign.updated_at)
  ) {
    return envelope(409, CHANGED_MESSAGE, path, "CAMPAIGN_CHANGED");
  }
  const now = new Date().toISOString();
  campaign.approved_by = SIGNED_IN;
  campaign.approved_at = now;
  campaign.updated_at = now;
  return { status: 200, body: { campaign } };
}

/** GET /admin/emails/members in the drawn states: empty and error answer here; board and off fall through to the core. */
function memberEmails(input: MockApiInput): MockApiResult | null {
  if (input.method.toUpperCase() !== "GET") return null;
  const state = stateFor();
  if (state === "error") {
    return envelope(500, "Internal server error", "admin/emails/members");
  }
  if (state !== "empty") return null;
  const page = Number(input.searchParams.get("page") ?? 1) || 1;
  const limit = Number(input.searchParams.get("limit") ?? 50) || 50;
  return {
    status: 200,
    body: { members: [], pagination: { page, limit, total: 0 } },
  };
}

/** Answers the campaign routes in the drawn states; null for every other request. */
export function tryMockCampaignsRequest(
  input: MockApiInput,
): MockApiResult | null {
  const [p0, p1, id = "", action] = input.path;
  if (
    p0 === "admin" &&
    p1 === "emails" &&
    id === "members" &&
    input.path.length === 3
  ) {
    return memberEmails(input);
  }
  if (p0 !== "admin" || p1 !== "notification-campaigns") return null;
  const state = stateFor();
  if (state === null) return null;
  const method = input.method.toUpperCase();
  const depth = input.path.length;
  const market =
    (input.searchParams.get("market") ?? "TH").trim().toUpperCase() || "TH";
  const rows = market === "TH" ? rowsFor(state) : [];

  if (method === "GET" && depth === 2) {
    if (state === "error") return envelope(500, "Internal server error", LIST);
    return {
      status: 200,
      body: {
        campaigns: rows,
        sending_enabled: state !== "off",
        inbox_enabled: false,
        promo_updates_enabled: false,
      },
    };
  }
  if (method === "POST" && depth === 3 && id === "preview") {
    const count = countFor(
      (input.body as { audience?: NotificationCampaignAudience } | undefined)
        ?.audience,
    );
    // The number only: this mock never lists a member email.
    return {
      status: 200,
      body: {
        recipient_count: count,
        reachable_count: Math.floor(count / 5),
        email_reachable_count: Math.floor(count / 10),
        inbox_reachable_count: count,
      },
    };
  }
  if (method === "POST" && depth === 2) return save(rows, null, input.body);
  if (depth === 3 && method === "GET") {
    const campaign = rows.find((row) => row.id === id);
    return campaign
      ? { status: 200, body: { campaign } }
      : envelope(404, NOT_FOUND_MESSAGE, `${LIST}/${id}`);
  }
  if (depth === 3 && method === "PUT") return save(rows, id, input.body);
  if (depth === 4 && method === "POST") {
    if (action === "send") return send(state, rows, id, input.body);
    if (action === "cancel") return cancel(rows, id);
    if (action === "approve") return approve(rows, id, input.role, input.body);
  }
  return null;
}
