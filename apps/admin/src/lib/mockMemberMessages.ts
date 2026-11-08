/**
 * #5723 email slice 2.4 mock: answers `GET /admin/members/:userId/messages`
 * (typed in `packages/contracts/src/admin-v2-member-messages.ts`), so the
 * member page's Messages tab draws in mock mode what it draws on the real
 * API. Fixture-only; `/api/backend` (real API) never reaches this module.
 *
 *   GET /admin/members/:userId/messages   key member-messages
 *
 * The rows are built as ledger rows and read through the contract's own
 * helpers (`adminV2MemberMessageOutcome`, `adminV2ShortProviderId`,
 * `adminV2MemberMessageStatus`), the functions the API calls, so the outcome
 * order and the cut provider id cannot drift from the server's.
 *
 * Fixture: u1 (Alice Smith) has 25 messages over October and November 2026
 * on every channel: sent, failed (rate limited, network), and claimed rows,
 * emails delivered, bounced and complained about, and one event key the
 * catalog no longer has. Every other member has none.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request, a comma
 * list of <key>:<state>: `empty` (the success shape with no rows), `error`
 * (500 "Internal server error") or `refused` (403 with the country scope's
 * words, as a country Super Admin reading a member outside their markets
 * gets). "*" applies to every key; an exact key wins. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="member-messages:refused" npm run dev
 *
 * Roles, as the API: Super Admin only (`@Roles('superadmin')`). An admin, an
 * editor, a viewer and the Accountant are refused with RolesGuard's words.
 * The admin's country scope is not modelled beyond the `refused` state, and
 * the mock writes no access log.
 *
 * Errors use the API's envelope (`SanitisedExceptionFilter`): `statusCode`,
 * one `message` string, `timestamp` and `path` (each query value redacted).
 */
import {
  ADMIN_V2_MEMBER_MESSAGE_CHANNELS,
  ADMIN_V2_MEMBER_MESSAGES_DEFAULT_LIMIT,
  ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT,
  ADMIN_V2_MEMBER_MESSAGES_MAX_PAGE,
  adminV2MemberMessageOutcome,
  adminV2MemberMessageStatus,
  adminV2ShortProviderId,
  type AdminV2MemberMessage,
  type AdminV2MemberMessageChannel,
  type AdminV2MemberMessageOutcomeTimes,
  type AdminV2MemberMessagesResponse,
} from "@gogocash/contracts";

import { mockUsers } from "@/app/api/mock/data";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };
type MockState = "empty" | "error" | "refused";
const MOCK_STATES: readonly MockState[] = ["empty", "error", "refused"];
const MOCK_KEY = "member-messages";

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const OUT_OF_SCOPE_MESSAGE = "This record is outside your assigned markets.";
const INTERNAL_MESSAGE = "Internal server error";
const MEMBER_NOT_FOUND_MESSAGE = "User not found";
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const MOCK_MEMBER_ID = /^u\d+$/;
const QUERY_KEYS = ["channel", "page", "limit"] as const;

/** The API catalog's labels for the fixture's events (pinned by the parity test). */
const LABELS: Readonly<Record<string, string>> = {
  "cashback.tracked": "Cashback tracked",
  "withdrawal.requested": "Withdrawal requested",
  "withdrawal.approved": "Withdrawal approved",
  "withdrawal.paid": "Withdrawal paid",
  "withdrawal.payout_details_requested": "Payout details needed",
  "quest.points_earned": "Quest points earned",
  "referral.bonus_credited": "Referral bonus credited",
  "security.new_sign_in": "New sign-in",
  "security.email_changed": "Account email changed",
};

type LedgerRow = {
  id: string;
  event: string;
  channel: AdminV2MemberMessageChannel;
  status: string;
  createdAt: string;
  sentAt?: string;
  errorKind?: string;
  providerMessageId?: string;
  outcome?: AdminV2MemberMessageOutcomeTimes;
};

let seq = 0;
function rowId(): string {
  seq += 1;
  return `6650000000000000000000${seq.toString(16).padStart(2, "0")}`;
}

/** One occurrence: the in-app row, then each outbound channel a few seconds on. */
function occurrence(
  event: string,
  at: string,
  sends: readonly Omit<LedgerRow, "id" | "event" | "createdAt">[],
): LedgerRow[] {
  const base = Date.parse(at);
  return [
    {
      id: rowId(),
      event,
      channel: "in_app",
      status: "sent",
      createdAt: at,
      sentAt: at,
    },
    ...sends.map((send, index) => {
      const created = new Date(base + (index + 1) * 1000).toISOString();
      return {
        id: rowId(),
        event,
        createdAt: created,
        ...send,
      };
    }),
  ];
}

const plus = (iso: string, seconds: number) =>
  new Date(Date.parse(iso) + seconds * 1000).toISOString();

const RESEND = (n: number) =>
  `${n.toString(16).padStart(8, "0")}-6c1d-4a7e-9b55-2f0e8c3d1a${n
    .toString(16)
    .padStart(2, "0")}`;

const U1_ROWS: readonly LedgerRow[] = [
  ...occurrence("withdrawal.paid", "2026-11-06T05:30:00.000Z", [
    {
      channel: "email",
      status: "sent",
      sentAt: "2026-11-06T05:30:02.000Z",
      providerMessageId: RESEND(1),
      outcome: { delivered_at: "2026-11-06T05:30:06.000Z" },
    },
    { channel: "push", status: "sent", sentAt: "2026-11-06T05:30:03.000Z" },
    { channel: "line", status: "sent", sentAt: "2026-11-06T05:30:04.000Z" },
  ]),
  ...occurrence("withdrawal.approved", "2026-11-05T09:00:00.000Z", [
    {
      channel: "email",
      status: "sent",
      sentAt: "2026-11-05T09:00:02.000Z",
      providerMessageId: RESEND(2),
      outcome: {
        delivered_at: "2026-11-05T09:00:05.000Z",
        complained_at: "2026-11-05T13:10:00.000Z",
      },
    },
    { channel: "push", status: "claimed" },
  ]),
  ...occurrence("security.new_sign_in", "2026-11-04T01:15:00.000Z", [
    { channel: "email", status: "failed", errorKind: "rate_limited" },
  ]),
  ...occurrence("withdrawal.requested", "2026-11-03T11:45:00.000Z", [
    {
      channel: "email",
      status: "sent",
      sentAt: "2026-11-03T11:45:02.000Z",
      providerMessageId: RESEND(3),
      outcome: { bounced_at: "2026-11-03T11:45:07.000Z" },
    },
    { channel: "line", status: "failed" },
  ]),
  ...occurrence("cashback.tracked", "2026-11-01T07:20:00.000Z", [
    {
      channel: "email",
      status: "sent",
      sentAt: "2026-11-01T07:20:02.000Z",
      providerMessageId: RESEND(4),
    },
    { channel: "line", status: "sent", sentAt: "2026-11-01T07:20:03.000Z" },
  ]),
  ...occurrence("quest.points_earned", "2026-10-30T03:00:00.000Z", [
    { channel: "push", status: "sent", sentAt: "2026-10-30T03:00:02.000Z" },
  ]),
  ...occurrence("referral.bonus_credited", "2026-10-27T10:00:00.000Z", [
    {
      channel: "email",
      status: "failed",
      errorKind: "network",
    },
    { channel: "push", status: "sent", sentAt: "2026-10-27T10:00:03.000Z" },
  ]),
  ...occurrence(
    "withdrawal.payout_details_requested",
    "2026-10-22T02:00:00.000Z",
    [
      {
        channel: "email",
        status: "sent",
        sentAt: "2026-10-22T02:00:02.000Z",
        providerMessageId: RESEND(5),
        outcome: { delivery_delayed_at: "2026-10-22T02:05:00.000Z" },
      },
    ],
  ),
  ...occurrence("security.email_changed", "2026-10-15T08:30:00.000Z", [
    {
      channel: "email",
      status: "sent",
      sentAt: plus("2026-10-15T08:30:00.000Z", 2),
      providerMessageId: RESEND(6),
      outcome: { delivered_at: plus("2026-10-15T08:30:00.000Z", 9) },
    },
  ]),
  // An event the catalog no longer has: the list shows its key.
  {
    id: rowId(),
    event: "promo.legacy_digest",
    channel: "line",
    status: "sent",
    createdAt: "2026-10-02T04:00:00.000Z",
    sentAt: "2026-10-02T04:00:01.000Z",
  },
];

const FIXTURE: Readonly<Record<string, readonly LedgerRow[]>> = {
  u1: U1_ROWS,
};

function toMessage(row: LedgerRow): AdminV2MemberMessage {
  const status = adminV2MemberMessageStatus(row.status);
  return {
    id: row.id,
    event: row.event,
    eventLabel: LABELS[row.event] ?? null,
    channel: row.channel,
    status,
    errorKind: status === "failed" ? (row.errorKind ?? null) : null,
    outcome: adminV2MemberMessageOutcome(row.outcome),
    at: row.createdAt,
    sentAt: row.sentAt ?? null,
    providerIdShort: adminV2ShortProviderId(row.providerMessageId),
  };
}

function newestFirst(a: LedgerRow, b: LedgerRow): number {
  return (
    Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}

function apiPath(input: MockApiInput): string {
  const base = `/${input.path.join("/")}`;
  const names = [...input.searchParams.keys()];
  if (names.length === 0) return base;
  return `${base}?${names.map((name) => `${name}=[redacted]`).join("&")}`;
}

function apiError(
  status: number,
  message: string | string[],
  path: string,
): MockApiResult {
  return {
    status,
    body: {
      statusCode: status,
      message: Array.isArray(message) ? message.join(", ") : message,
      timestamp: new Date().toISOString(),
      path,
    },
  };
}

function isMockState(value: string | undefined): value is MockState {
  return MOCK_STATES.some((state) => state === value);
}

function stateFor(key: string): MockState | null {
  const states = new Map<string, MockState>();
  for (const part of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name, state] = part.split(":").map((text) => text.trim());
    if (name && isMockState(state)) states.set(name, state);
  }
  return states.get(key) ?? states.get("*") ?? null;
}

/** `@Type(() => Number) @IsInt() @Min(min) @Max(max)`: reported Max, Min, IsInt. */
function intMessages(
  name: string,
  values: readonly string[],
  min: number,
  max: number,
): string[] {
  if (values.length === 0) return [];
  if (values.length > 1) {
    return [
      `${name} must not be greater than ${max}`,
      `${name} must not be less than ${min}`,
      `${name} must be an integer number`,
    ];
  }
  const n = Number(values[0]);
  const messages: string[] = [];
  if (!(n <= max)) messages.push(`${name} must not be greater than ${max}`);
  if (!(n >= min)) messages.push(`${name} must not be less than ${min}`);
  if (!Number.isInteger(n)) messages.push(`${name} must be an integer number`);
  return messages;
}

/** `@IsString() @IsIn(ADMIN_V2_MEMBER_MESSAGE_CHANNELS)`. */
function channelMessages(values: readonly string[]): string[] {
  if (values.length === 0) return [];
  const isIn = `channel must be one of the following values: ${ADMIN_V2_MEMBER_MESSAGE_CHANNELS.join(", ")}`;
  if (values.length > 1) return [isIn, "channel must be a string"];
  return (ADMIN_V2_MEMBER_MESSAGE_CHANNELS as readonly string[]).includes(
    values[0],
  )
    ? []
    : [isIn];
}

function listMessages(
  userId: string,
  searchParams: URLSearchParams,
  empty: boolean,
  path: string,
): MockApiResult {
  const unknownKeys = [...new Set(searchParams.keys())].filter(
    (key) => !(QUERY_KEYS as readonly string[]).includes(key),
  );
  const messages = [
    ...unknownKeys.map((key) => `property ${key} should not exist`),
    ...channelMessages(searchParams.getAll("channel")),
    ...intMessages(
      "page",
      searchParams.getAll("page"),
      1,
      ADMIN_V2_MEMBER_MESSAGES_MAX_PAGE,
    ),
    ...intMessages(
      "limit",
      searchParams.getAll("limit"),
      1,
      ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT,
    ),
  ];
  if (messages.length > 0) return apiError(400, messages, path);
  if (!OBJECT_ID_HEX.test(userId) && !MOCK_MEMBER_ID.test(userId)) {
    return apiError(400, MEMBER_NOT_FOUND_MESSAGE, path);
  }
  if (!mockUsers.some((user) => user._id === userId)) {
    return apiError(404, MEMBER_NOT_FOUND_MESSAGE, path);
  }
  const page = Number(searchParams.get("page") ?? 1);
  const limit = Number(
    searchParams.get("limit") ?? ADMIN_V2_MEMBER_MESSAGES_DEFAULT_LIMIT,
  );
  const channel = searchParams.get("channel");
  const rows = empty
    ? []
    : [...(FIXTURE[userId] ?? [])]
        .filter((row) => channel === null || row.channel === channel)
        .sort(newestFirst);
  const answer: AdminV2MemberMessagesResponse = {
    data: rows.slice((page - 1) * limit, page * limit).map(toMessage),
    meta: {
      total: rows.length,
      page,
      limit,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
  return { status: 200, body: answer };
}

export function tryMockMemberMessagesRequest(
  input: MockApiInput,
): MockApiResult | null {
  const { path } = input;
  if (
    input.method.toUpperCase() !== "GET" ||
    path.length !== 4 ||
    path[0] !== "admin" ||
    path[1] !== "members" ||
    path[3] !== "messages"
  ) {
    return null;
  }
  const at = apiPath(input);
  if (!meetsApiRoleFloor(input.role ?? "viewer", "superadmin")) {
    return apiError(403, FORBIDDEN_MESSAGE, at);
  }
  const state = stateFor(MOCK_KEY);
  if (state === "error") return apiError(500, INTERNAL_MESSAGE, at);
  if (state === "refused") return apiError(403, OUT_OF_SCOPE_MESSAGE, at);
  return listMessages(
    decodeURIComponent(path[2] ?? ""),
    input.searchParams,
    state === "empty",
    at,
  );
}
