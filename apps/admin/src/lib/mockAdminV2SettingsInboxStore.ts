/**
 * Admin redesign v2, Phase 6 mock (#4380): answers the routes typed in
 * `packages/contracts/src/admin-v2-settings-inbox-store.ts`, so the
 * Settings, Inbox and Store pages build against the mock while the API lands.
 * Fixture-only; `/api/backend` (real API) never reaches this module.
 *
 * Owned here:
 *   GET    /admin/commerce/orders              key store-orders
 *   PUT    /admin/commerce/orders/:id/status   key store-order-status
 *   GET    /admin/catalog/products             key store-products
 *   POST   /admin/catalog/products             key store-product-create
 *   PUT    /admin/catalog/products/:id         key store-product-save
 *   DELETE /admin/catalog/products/:id         key store-product-archive
 *   GET    /admin/catalog/shops/slug-check     key shop-slug-check
 *   GET    /admin/legal-documents              key legal-documents
 *   GET    /admin/roles                        key roles
 *   POST   /admin/roles                        key role-create
 *   PUT    /admin/roles/:id                    key role-update
 *   DELETE /admin/roles/:id                    key role-delete
 *   GET    /admin/emails/catalog               key email-catalog
 *   GET    /admin/emails/templates/:key/preview
 *                                               key email-preview
 * Customer inbox (BE-08, #4273), under /admin/customer-inbox:
 *   GET    ?paged=1                            key inbox-list
 *   GET    /:threadId?paged=1                  key inbox-thread
 *   POST   /:threadId/unread                   key inbox-unread
 *   POST   /:threadId/following                key inbox-following
 *   POST   /:threadId/alerts                   key inbox-alerts
 *   POST   /:threadId/block                    key inbox-block
 *   DELETE /:threadId/block                    key inbox-unblock
 *   POST   /:threadId/read                     key inbox-read
 *   POST   /:threadId/send                     key inbox-send
 *   GET    /:threadId/attachments/:id          key inbox-photo
 *   GET    /members/:userId/notes              key inbox-notes
 *   POST   /members/:userId/notes              key inbox-note-add
 *   DELETE /members/:userId/notes/:noteId      key inbox-note-delete
 *   GET    /saved-replies                      key inbox-saved-replies
 *   POST   /saved-replies                      key inbox-saved-reply-add
 *   PUT    /saved-replies/:id                  key inbox-saved-reply-update
 *   DELETE /saved-replies/:id                  key inbox-saved-reply-delete
 * The legal list reads the classic store in mockLegalDocuments.ts (its
 * writes stay there); the role routes read and write the shared role store
 * (rbac/roleStore.ts), so `roleCan` sees a custom role at once.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>, where state is
 *   empty    the success shape with nothing in it (no orders, products,
 *            documents or messages; the five built-in roles with no admins;
 *            a name check that finds every name free; no chats, notes or
 *            saved replies, and a chat or a photo answers 404);
 *   error    500, the API's envelope with "Internal server error"
 *            (the drawn "Could not load" / "Could not save");
 *   refused  403, the API's envelope with the API's words.
 * "*" applies to every key; an exact key wins over "*". Unknown keys and
 * states are ignored. Writes ignore "empty". Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="store-orders:empty,roles:error" npm run dev
 * Unset: every route answers success. Tests set it with vi.stubEnv.
 *
 * Errors use the API's envelope (`SanitisedExceptionFilter`): `statusCode`,
 * one `message` string, `timestamp` and `path` (the request path with each
 * query value redacted), and no `error` key; a stale stock save adds `code`
 * and `current_stock`.
 *
 * Roles, as the API: an order's status is approver + orders:manage, a
 * product save approver + catalog:manage, the role writes superadmin +
 * adminUsers:manage (mockApiCore refuses a missing permission first), and the
 * legal list support and up with no permission path, so a viewer, an
 * accountant and a custom role are refused. The orders, products, shop name
 * and roles reads are viewer and up, so a custom role is refused them; the
 * message catalog and a message's preview are viewer and up, or a custom
 * role with notification:view.
 *
 * Fixture-only differences from the API: `brand_id` on the name check is not
 * checked as an ObjectId (the mock shops are cs1 and cs2); a product save
 * checks only the stock numbers and the SKUs (the API checks every field);
 * unknown query keys are ignored (the API answers 400); an archived legal
 * document leaves the list (the API keeps it with `archivedAt`). A role is
 * deleted only when no admin holds it; the classic handler moved holders to
 * Viewer. A message's preview (#5723) answers the API's shape, codes and
 * words, but its HTML is a plain practice page built from the catalog's
 * words, not the server's branded email, and its plain text ends with a
 * practice sign-off; it ignores "empty".
 *
 * The inbox (#4273) wraps the classic inbox store (mockCustomerInbox.ts): its
 * chats, messages, read and send. The list and a chat without `paged=1`,
 * `link`, `close` and `mute` stay with the classic handlers. Inbox reads are
 * viewer and up, or a custom role with inbox:view; inbox writes support and
 * up, or a custom role with inbox:manage, so a viewer and an accountant are
 * refused. Unread, following, alerts and block are shared by the team.
 * Fixture-only differences: every chat and member is in scope (head office),
 * so market scope is not modelled; `channel` and `status` values are not
 * checked (the API answers 400); `systemVars` and `senderDisplayName` are
 * null; the in-app chat switch is not modelled; D10's reply to a linked
 * member's in-app chat is answered but not stored, and not idempotent, and
 * its LINE route is not modelled; notes take any member a chat is linked to
 * (the API reads the members); two fixture photos.
 */

import {
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
  ADMIN_V2_CATALOG_PRODUCTS_DEFAULT_LIMIT,
  ADMIN_V2_CATALOG_PRODUCTS_MAX_LIMIT,
  ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE,
  ADMIN_V2_COMMERCE_ORDER_ADMIN_STATUSES,
  ADMIN_V2_COMMERCE_ORDER_STATUSES,
  ADMIN_V2_COMMERCE_ORDERS_DEFAULT_LIMIT,
  ADMIN_V2_COMMERCE_ORDERS_MAX_LIMIT,
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_EMAIL_PREVIEW_BAD_FORMAT_CODE,
  ADMIN_V2_EMAIL_PREVIEW_BAD_LOCALE_CODE,
  ADMIN_V2_EMAIL_PREVIEW_FORMATS,
  ADMIN_V2_EMAIL_PREVIEW_NOT_FOUND_CODE,
  ADMIN_V2_EMAIL_WORD_LOCALES,
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_CODE,
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
  ADMIN_V2_INBOX_BLOCK_REASON_MAX_LENGTH,
  ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE,
  ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_NOTE_MAX_LENGTH,
  ADMIN_V2_INBOX_NOTE_MESSAGE,
  ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_PHOTO_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_PHOTO_URL_TTL_SECONDS,
  ADMIN_V2_INBOX_PREVIEW_MAX_LENGTH,
  ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_MAX,
  ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH,
  ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLY_TITLE_MAX_LENGTH,
  ADMIN_V2_INBOX_SEARCH_MAX_LENGTH,
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
  ADMIN_V2_ORDER_STEP_BY_STATUS,
  ADMIN_V2_RESERVED_ROLE_IDS,
  ADMIN_V2_ROLE_BUILT_IN_MESSAGE,
  ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH,
  ADMIN_V2_ROLE_DESCRIPTION_MESSAGE,
  ADMIN_V2_ROLE_IN_USE_MESSAGE,
  ADMIN_V2_ROLE_LABEL_MAX_LENGTH,
  ADMIN_V2_ROLE_LABEL_MESSAGE,
  ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE,
  ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
  ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
  ADMIN_V2_SHOP_SLUG_MAX_LENGTH,
  adminV2MemberName,
  SUPPORT_CHAT_PAGE_DEFAULT,
  SUPPORT_CHAT_PAGE_MAX,
  type AdminV2CatalogProduct,
  type AdminV2CatalogProductCurrentStock,
  type AdminV2CommerceOrder,
  type AdminV2CommerceOrderAdminStatus,
  type AdminV2CommerceOrderItem,
  type AdminV2CommercePaymentStatus,
  type AdminV2CommerceOrderStatus,
  type AdminV2EmailCatalogEvent,
  type AdminV2EmailCatalogResponse,
  type AdminV2EmailCategory,
  type AdminV2EmailChannel,
  type AdminV2EmailPreview,
  type AdminV2EmailPreviewFormat,
  type AdminV2EmailSystemEmail,
  type AdminV2EmailWordLocale,
  type AdminV2EmailWords,
  type AdminV2InboxAlertsResponse,
  type AdminV2InboxAttachment,
  type AdminV2InboxBlock,
  type AdminV2InboxBlockResponse,
  type AdminV2InboxFollowingResponse,
  type AdminV2InboxMessage,
  type AdminV2InboxNote,
  type AdminV2InboxNotesResponse,
  type AdminV2InboxOkResponse,
  type AdminV2InboxPhotoLink,
  type AdminV2InboxSavedRepliesResponse,
  type AdminV2InboxSavedReply,
  type AdminV2InboxSendResult,
  type AdminV2InboxThread,
  type AdminV2InboxThreadPage,
  type AdminV2InboxThreadView,
  type AdminV2InboxUnreadResponse,
  type AdminV2LegalDocumentDefinition,
  type AdminV2LegalDocumentsResponse,
  type AdminV2LegalRevision,
  type AdminV2LegalRevisionStatus,
  type AdminV2OrderActor,
  type AdminV2OrderHistoryEntry,
  type AdminV2OrderHistoryStep,
  type AdminV2Role,
  type AdminV2RoleDeleteResponse,
  type AdminV2RolesResponse,
  type AdminV2SettingsInboxStoreErrorBody,
  type AdminV2ShopSlugCheck,
  type LegalDocumentType,
  type SupportDeliveryState,
  type UserLocale,
} from "@gogocash/contracts";
import { mockAdminUsers } from "@/app/api/mock/data";
import type {
  CustomerInboxMessage,
  CustomerInboxThread,
  CustomerInboxThreadDetail,
} from "@/lib/customerInboxTypes";
import {
  __resetMockCustomerInboxForTest,
  mockCustomerInboxList,
  mockCustomerInboxThread,
  mockCustomerInboxWrite,
} from "@/lib/mockCustomerInbox";
import { tryMockLegalDocumentsRequest } from "@/lib/mockLegalDocuments";
import type { Permission } from "@/lib/rbac";
import {
  createRole,
  deleteRole,
  getRoleDef,
  listRoles,
  roleCan,
  updateRole,
} from "@/lib/rbac/roleStore";
import { fromApiRole, meetsApiRoleFloor } from "@/lib/rbac/roles";
import type { RoleDef } from "@/types/api";

// Structural copies of mockApiCore's MockApiInput and MockApiResult. A type
// import from mockApiCore would close a cycle (mockApiCore imports this hook),
// which the no-circular-deps guard counts even though it is erased at runtime.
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
const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const INTERNAL_MESSAGE = "Internal server error";
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const MOCK_ADMIN_ID = "mock-admin";
const MOCK_ADMIN_LABEL = "mock-admin@gogocash.co";
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** A legal document's own country: the API's launch-market suffixes, Thailand being the base. */
const LEGAL_VARIANT_SUFFIX = /-(vn|ph|la)$/;

function ok(body: unknown, status = 200): MockApiResult {
  return { status, body };
}

/** The one builder for every error: the API's envelope (`SanitisedExceptionFilter`). */
function apiError(
  status: number,
  message: string | string[],
  path: string,
  extra: Pick<
    AdminV2SettingsInboxStoreErrorBody,
    "code" | "current_stock"
  > = {},
): MockApiResult {
  const body: AdminV2SettingsInboxStoreErrorBody = {
    statusCode: status,
    message: Array.isArray(message) ? message.join(", ") : message,
    ...extra,
    timestamp: new Date().toISOString(),
    path,
  };
  return { status, body };
}

/** The request path as the filter logs it: each query value redacted, the names kept. */
function apiPath(input: MockApiInput): string {
  const base = `/${input.path.join("/")}`;
  const names = [...input.searchParams.keys()];
  if (names.length === 0) return base;
  return `${base}?${names.map((name) => `${name}=[redacted]`).join("&")}`;
}

function isMockState(value: string | undefined): value is MockState {
  return MOCK_STATES.some((state) => state === value);
}

/** `NEXT_PUBLIC_ADMIN_V2_MOCK`, read on every request: an exact key wins over "*". */
function stateFor(key: string): MockState | null {
  const states = new Map<string, MockState>();
  for (const part of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name, state] = part.split(":").map((text) => text.trim());
    if (name && isMockState(state)) states.set(name, state);
  }
  return states.get(key) ?? states.get("*") ?? null;
}

function bodyObject(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function decodeId(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

/** The API's `normalizeSlugSegment(value, 120)`. */
function normalizeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .slice(0, ADMIN_V2_SHOP_SLUG_MAX_LENGTH)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "");
}

/** `@Type(() => Number) @IsInt() @Min(1) @Max(max)` as the ValidationPipe reports it: Max, Min, IsInt. */
function limitProblems(raw: string, max: number): string[] {
  const value = Number(raw);
  const problems: string[] = [];
  if (!(value <= max)) problems.push(`limit must not be greater than ${max}`);
  if (!(value >= 1)) problems.push("limit must not be less than 1");
  if (!Number.isInteger(value))
    problems.push("limit must be an integer number");
  return problems;
}

/** `@Type(() => Number) @IsInt() @Min(0)` as the ValidationPipe reports it: Min, then IsInt. */
function stockProblems(name: string, value: unknown): string[] {
  const n =
    typeof value === "number" || typeof value === "string"
      ? Number(value)
      : Number.NaN;
  const problems: string[] = [];
  if (!(n >= 0)) problems.push(`${name} must not be less than 0`);
  if (!Number.isInteger(n)) problems.push(`${name} must be an integer number`);
  return problems;
}

/* ---------- Store fixtures ---------- */

/** The members of the order fixtures (Phase 1's lookup members); "" = no username. */
const MEMBER_USERNAMES: Readonly<Record<string, string>> = {
  "665f0c0ffee00000000000a1": "somchai.k",
  "665f0c0ffee00000000000a2": "nok.p",
  "665f0c0ffee00000000000a3": "",
};

const EARBUDS: Omit<AdminV2CommerceOrderItem, "quantity"> = {
  product_id: "665f0c0ffee00000000000e1",
  variant_sku: "GH-EAR-001",
  unit_amount: 149000,
  currency: "THB",
  title: "Wireless earbuds",
};
const TOTE: Omit<AdminV2CommerceOrderItem, "quantity"> = {
  product_id: "665f0c0ffee00000000000e2",
  variant_sku: "SM-TOTE-002",
  unit_amount: 39000,
  currency: "THB",
  title: "Cotton tote bag",
};

const MEMBER_ACTOR: AdminV2OrderActor = {
  kind: "member",
  admin_id: null,
  label: null,
};
const SYSTEM_ACTOR: AdminV2OrderActor = {
  kind: "system",
  admin_id: null,
  label: null,
};
const ADMIN_A1: AdminV2OrderActor = {
  kind: "admin",
  admin_id: "a1",
  label: "admin@gogocash.co",
};
const ADMIN_A2: AdminV2OrderActor = {
  kind: "admin",
  admin_id: "a2",
  label: "mod@gogocash.co",
};

function step(
  name: AdminV2OrderHistoryStep,
  at: number,
  actor: AdminV2OrderActor,
  note: string | null = null,
): AdminV2OrderHistoryEntry {
  return {
    step: name,
    at: new Date(at).toISOString(),
    actor: { ...actor },
    note,
  };
}

type OrderSeed = {
  _id: string;
  order_number: string;
  user_id: string;
  lines: AdminV2CommerceOrderItem[];
  status: AdminV2CommerceOrderStatus;
  payment_status: AdminV2CommercePaymentStatus;
  createdAt: number;
  updatedAt: number;
  paid_at?: number;
  fulfilled_at?: number;
  admin_note?: string;
  history: AdminV2OrderHistoryEntry[];
};

function order(seed: OrderSeed): AdminV2CommerceOrder {
  const total = seed.lines.reduce(
    (sum, item) => sum + item.unit_amount * item.quantity,
    0,
  );
  const iso = (at: number) => new Date(at).toISOString();
  return {
    _id: seed._id,
    order_number: seed.order_number,
    user_id: seed.user_id,
    items: seed.lines,
    currency: "THB",
    subtotal_amount: total,
    total_amount: total,
    status: seed.status,
    payment_status: seed.payment_status,
    payment_provider: "stripe",
    checkout_session_id: `cs_test_${seed.order_number.slice(3)}`,
    shipping_address: {},
    ...(seed.admin_note ? { admin_note: seed.admin_note } : {}),
    ...(seed.paid_at ? { paid_at: iso(seed.paid_at) } : {}),
    ...(seed.fulfilled_at ? { fulfilled_at: iso(seed.fulfilled_at) } : {}),
    createdAt: iso(seed.createdAt),
    updatedAt: iso(seed.updatedAt),
    __v: 0,
    memberName: adminV2MemberName(MEMBER_USERNAMES[seed.user_id] ?? ""),
    history: seed.history,
  };
}

/** Five orders, one per drawn life; times are relative to `now`. */
function seedOrders(now: number): AdminV2CommerceOrder[] {
  const kerry = "Sent with Kerry, tracking TH123456789";
  const damaged = "Item arrived damaged";
  return [
    order({
      _id: "665f0c0ffee00000000000d1",
      order_number: "GG-100241",
      user_id: "665f0c0ffee00000000000a1",
      lines: [{ ...EARBUDS, quantity: 1 }],
      status: "paid",
      payment_status: "paid",
      createdAt: now - 2 * DAY_MS,
      updatedAt: now - 2 * DAY_MS + 10 * MINUTE_MS,
      paid_at: now - 2 * DAY_MS + 10 * MINUTE_MS,
      history: [
        step("made", now - 2 * DAY_MS, MEMBER_ACTOR),
        step("paid", now - 2 * DAY_MS + 10 * MINUTE_MS, SYSTEM_ACTOR),
      ],
    }),
    order({
      _id: "665f0c0ffee00000000000d2",
      order_number: "GG-100242",
      user_id: "665f0c0ffee00000000000a2",
      lines: [{ ...TOTE, quantity: 1 }],
      status: "pending_payment",
      payment_status: "pending",
      createdAt: now - 5 * HOUR_MS,
      updatedAt: now - 5 * HOUR_MS,
      history: [step("made", now - 5 * HOUR_MS, MEMBER_ACTOR)],
    }),
    order({
      _id: "665f0c0ffee00000000000d3",
      order_number: "GG-100198",
      user_id: "665f0c0ffee00000000000a1",
      lines: [{ ...EARBUDS, quantity: 2 }],
      status: "fulfilled",
      payment_status: "paid",
      createdAt: now - 6 * DAY_MS - HOUR_MS,
      updatedAt: now - 4 * DAY_MS,
      paid_at: now - 6 * DAY_MS,
      fulfilled_at: now - 4 * DAY_MS,
      admin_note: kerry,
      history: [
        step("made", now - 6 * DAY_MS - HOUR_MS, MEMBER_ACTOR),
        step("paid", now - 6 * DAY_MS, SYSTEM_ACTOR),
        step("packing", now - 5 * DAY_MS, ADMIN_A1),
        step("sent", now - 4 * DAY_MS, ADMIN_A2, kerry),
      ],
    }),
    order({
      _id: "665f0c0ffee00000000000d4",
      order_number: "GG-100175",
      user_id: "665f0c0ffee00000000000a2",
      lines: [{ ...TOTE, quantity: 1 }],
      status: "refunded",
      payment_status: "refunded",
      createdAt: now - 9 * DAY_MS - 30 * MINUTE_MS,
      updatedAt: now - 8 * DAY_MS,
      paid_at: now - 9 * DAY_MS,
      admin_note: damaged,
      history: [
        step("made", now - 9 * DAY_MS - 30 * MINUTE_MS, MEMBER_ACTOR),
        step("paid", now - 9 * DAY_MS, SYSTEM_ACTOR),
        step("packing", now - 8 * DAY_MS - 12 * HOUR_MS, ADMIN_A1),
        step("refunded", now - 8 * DAY_MS, ADMIN_A1, damaged),
      ],
    }),
    order({
      _id: "665f0c0ffee00000000000d5",
      order_number: "GG-100160",
      user_id: "665f0c0ffee00000000000a3",
      lines: [{ ...TOTE, quantity: 1 }],
      status: "cancelled",
      payment_status: "failed",
      createdAt: now - 12 * DAY_MS,
      updatedAt: now - 12 * DAY_MS + 30 * MINUTE_MS,
      history: [
        step("made", now - 12 * DAY_MS, MEMBER_ACTOR),
        step("cancelled", now - 12 * DAY_MS + 30 * MINUTE_MS, SYSTEM_ACTOR),
      ],
    }),
  ];
}

/** Three products with fixed times (the stale-save check compares them). */
function seedProducts(): AdminV2CatalogProduct[] {
  const base = {
    currency: "THB",
    tags: [] as string[],
    created_by: "admin@gogocash.co",
    updated_by: "admin@gogocash.co",
    __v: 0,
  };
  return [
    {
      ...base,
      _id: "665f0c0ffee00000000000e1",
      title: "Wireless earbuds",
      slug: "wireless-earbuds",
      brand_id: "cs1",
      shop_slug: "gadgethub",
      default_sku: "GH-EAR-001",
      price_amount: 149000,
      inventory_quantity: 42,
      reserved_quantity: 3,
      images: ["https://placehold.co/96x96/e2e8f0/64748b.png?text=Earbuds"],
      variants: [
        {
          sku: "GH-EAR-001",
          title: "Black",
          attributes: {},
          price_amount: 149000,
          currency: "THB",
          inventory_quantity: 42,
          reserved_quantity: 3,
          active: true,
        },
      ],
      status: "published",
      published_at: "2026-10-02T03:00:00.000Z",
      createdAt: "2026-10-01T03:00:00.000Z",
      updatedAt: "2026-10-28T09:30:00.000Z",
    },
    {
      ...base,
      _id: "665f0c0ffee00000000000e3",
      title: "Phone case",
      slug: "phone-case",
      brand_id: "cs1",
      shop_slug: "gadgethub",
      default_sku: "GH-CASE-RED",
      price_amount: 25000,
      inventory_quantity: 10,
      reserved_quantity: 0,
      images: [],
      variants: [
        {
          sku: "GH-CASE-RED",
          title: "Red",
          attributes: {},
          price_amount: 25000,
          currency: "THB",
          inventory_quantity: 10,
          reserved_quantity: 0,
          active: true,
        },
        {
          sku: "GH-CASE-BLU",
          title: "Blue",
          attributes: {},
          price_amount: 25000,
          currency: "THB",
          inventory_quantity: 4,
          reserved_quantity: 1,
          active: true,
        },
      ],
      status: "published",
      published_at: "2026-10-11T03:00:00.000Z",
      createdAt: "2026-10-10T03:00:00.000Z",
      updatedAt: "2026-10-27T02:00:00.000Z",
    },
    {
      ...base,
      _id: "665f0c0ffee00000000000e2",
      title: "Cotton tote bag",
      slug: "cotton-tote-bag",
      brand_id: "cs2",
      shop_slug: "stylemart",
      default_sku: "SM-TOTE-002",
      price_amount: 39000,
      inventory_quantity: 0,
      reserved_quantity: 0,
      images: [],
      variants: [],
      status: "draft",
      createdAt: "2026-10-05T03:00:00.000Z",
      updatedAt: "2026-10-20T04:00:00.000Z",
    },
  ];
}

/** The shop names the classic list holds (`mockCatalogShops`, mockApiCore.ts). */
const SHOP_SLUGS: ReadonlyArray<{ id: string; slug: string }> = [
  { id: "cs1", slug: "gadgethub" },
  { id: "cs2", slug: "stylemart" },
];

/* ---------- Inbox fixtures (BE-08, #4273) ---------- */

/** The members of the classic inbox fixture; "" = no username. */
const INBOX_MEMBER_USERNAMES = new Map<string, string>([
  ["66f6a1b2c3d4e5f6a7b8c9d1", "ploy.s"],
  ["66f6a1b2c3d4e5f6a7b8c9d3", "krit.w"],
  ["66f6a1b2c3d4e5f6a7b8c9d5", ""],
]);

/** The fixture photos: receipts members sent in the two in-app chats. */
const INBOX_PHOTOS: readonly AdminV2InboxAttachment[] = [
  { id: "att_receipt_1", width: 1080, height: 1920, contentType: "image/jpeg" },
  { id: "att_receipt_2", width: 1200, height: 1600, contentType: "image/png" },
];
/**
 * The members' photo messages, by chat. The self-serve chat ends on its photo:
 * it has the time of the chat's last message and a larger id, so it sorts
 * last (the API orders by createdAt, then _id) and `lastMessageAt` stays true.
 * Its `lastInboundAt` and status stay the classic row's; on the API a member
 * message would also move them (the chat would be open and waiting).
 */
const INBOX_PHOTO_MESSAGES = new Map<string, CustomerInboxMessage[]>([
  [
    "66f6a1b2c3d4e5f6a7b8c9d0",
    [
      {
        id: "66f6a1b2c3d4e5f6a7b8ca99",
        direction: "inbound",
        body: "",
        createdAt: "2026-09-27T03:09:00.000Z",
        sentByAdminId: null,
        kind: "text",
        attachmentIds: ["att_receipt_1"],
      },
    ],
  ],
  [
    "66f6a1b2c3d4e5f6a7b8c9d4",
    [
      {
        id: "66f6a1b2c3d4e5f6a7b8ca23",
        direction: "inbound",
        body: "",
        createdAt: "2026-09-26T11:00:02.000Z",
        sentByAdminId: null,
        kind: "text",
        attachmentIds: ["att_receipt_2"],
      },
    ],
  ],
]);
/** Every mock photo link opens this admin asset. */
const RECEIPT_URL = "/images/merchant-logos/gadgethub-th.png";

/** Per chat, shared by the team: Mark as unread, following, alerts, block. */
type InboxFlags = {
  markedUnread: boolean;
  following: boolean;
  alertsMuted: boolean;
  block: AdminV2InboxBlock | null;
};
const NO_FLAGS: InboxFlags = {
  markedUnread: false,
  following: false,
  alertsMuted: false,
  block: null,
};

function seedInboxNotes(): AdminV2InboxNote[] {
  return [
    {
      id: "note_1",
      userId: "66f6a1b2c3d4e5f6a7b8c9d1",
      text: "Asked about a missing Shopee order on 27 Sep.",
      createdAt: "2026-09-27T03:20:00.000Z",
      authorId: "a3",
      authorLabel: "support@gogocash.co",
    },
  ];
}

/** Two replies, not in title order, so the list's sort shows. */
function seedSavedReplies(): AdminV2InboxSavedReply[] {
  return [
    {
      id: "reply_1",
      title: "Withdrawal time",
      body: "We are checking your withdrawal and will reply in this chat.",
      updatedAt: "2026-10-01T02:00:00.000Z",
      updatedByLabel: "support@gogocash.co",
    },
    {
      id: "reply_2",
      title: "Missing cashback",
      body: "Send us the order number and the shop name, and we will check it.",
      updatedAt: "2026-10-02T02:00:00.000Z",
      updatedByLabel: "support@gogocash.co",
    },
  ];
}

// Module state: rebuilt at load and by the reset below.
let orders = seedOrders(Date.now());
let products = seedProducts();
let inboxFlags = new Map<string, InboxFlags>();
let inboxNotes = seedInboxNotes();
let savedReplies = seedSavedReplies();
let inboxSequence = 0;

export function __resetMockAdminV2SettingsInboxStoreForTest(): void {
  orders = seedOrders(Date.now());
  products = seedProducts();
  inboxFlags = new Map();
  inboxNotes = seedInboxNotes();
  savedReplies = seedSavedReplies();
  inboxSequence = 0;
  __resetMockCustomerInboxForTest();
}

/* ---------- Store (BE-20, #4369) ---------- */

function listOrders(
  searchParams: URLSearchParams,
  empty: boolean,
  path: string,
): MockApiResult {
  const status = searchParams.get("status");
  if (
    status &&
    !(ADMIN_V2_COMMERCE_ORDER_STATUSES as readonly string[]).includes(status)
  ) {
    return apiError(400, "The status you provided is not valid.", path);
  }
  const asked = Math.trunc(Number(searchParams.get("limit") ?? Number.NaN));
  const limit =
    asked > 0
      ? Math.min(asked, ADMIN_V2_COMMERCE_ORDERS_MAX_LIMIT)
      : ADMIN_V2_COMMERCE_ORDERS_DEFAULT_LIMIT;
  const rows = (empty ? [] : orders)
    .filter((row) => !status || row.status === status)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit);
  const answer: AdminV2CommerceOrder[] = copy(rows);
  return ok(answer);
}

/** `UpdateOrderStatusDto` as the ValidationPipe reports it: `status`, then `admin_note` (MaxLength, IsString). */
function orderStatusMessages(payload: Record<string, unknown>): string[] {
  const messages: string[] = [];
  if (
    !(ADMIN_V2_COMMERCE_ORDER_ADMIN_STATUSES as readonly unknown[]).includes(
      payload.status,
    )
  ) {
    messages.push(
      `status must be one of the following values: ${ADMIN_V2_COMMERCE_ORDER_ADMIN_STATUSES.join(", ")}`,
    );
  }
  const note = payload.admin_note;
  if (note !== undefined && note !== null) {
    if (typeof note !== "string" || note.length > 1000) {
      messages.push(
        "admin_note must be shorter than or equal to 1000 characters",
      );
    }
    if (typeof note !== "string") messages.push("admin_note must be a string");
  }
  return messages;
}

const TRANSITION_REFUSALS: Record<AdminV2CommerceOrderAdminStatus, string> = {
  processing: "Only paid orders can move to processing",
  fulfilled: "Only paid or processing orders can be fulfilled",
  cancelled: "Only unpaid pending orders can be cancelled",
  refunded: "Only paid orders can be refunded",
};

/** The API's `validateAdminOrderStatusTransition`. */
function transitionAllowed(
  row: AdminV2CommerceOrder,
  next: AdminV2CommerceOrderAdminStatus,
): boolean {
  switch (next) {
    case "processing":
      return row.payment_status === "paid" && row.status === "paid";
    case "fulfilled":
      return (
        row.payment_status === "paid" &&
        (row.status === "paid" || row.status === "processing")
      );
    case "cancelled":
      return (
        row.status === "pending_payment" &&
        ["unpaid", "pending", "failed"].includes(row.payment_status)
      );
    case "refunded":
      return (
        row.payment_status === "paid" &&
        ["paid", "processing", "fulfilled"].includes(row.status)
      );
    default:
      return false;
  }
}

function setOrderStatus(
  id: string,
  body: unknown,
  path: string,
): MockApiResult {
  const payload = bodyObject(body);
  const messages = orderStatusMessages(payload);
  if (messages.length > 0) return apiError(400, messages, path);
  if (!OBJECT_ID_HEX.test(id)) {
    return apiError(400, "The order id you provided is not valid.", path);
  }
  const row = orders.find((item) => item._id === id);
  if (!row) return apiError(404, "Order not found", path);
  const next = payload.status as AdminV2CommerceOrderAdminStatus;
  if (!transitionAllowed(row, next)) {
    return apiError(400, TRANSITION_REFUSALS[next], path);
  }
  const now = new Date().toISOString();
  const note =
    typeof payload.admin_note === "string" ? payload.admin_note : null;
  row.status = next;
  if (note !== null) row.admin_note = note;
  if (next === "fulfilled") row.fulfilled_at = now;
  if (next === "refunded") row.payment_status = "refunded";
  if (next === "cancelled") row.payment_status = "failed";
  row.updatedAt = now;
  row.history.push({
    step: ADMIN_V2_ORDER_STEP_BY_STATUS[next],
    at: now,
    actor: { kind: "admin", admin_id: MOCK_ADMIN_ID, label: MOCK_ADMIN_LABEL },
    note,
  });
  const answer: AdminV2CommerceOrder = copy(row);
  return ok(answer);
}

function listProducts(
  searchParams: URLSearchParams,
  empty: boolean,
  path: string,
): MockApiResult {
  const shopSlug = searchParams.get("shop_slug");
  const search = searchParams.get("search");
  const rawLimit = searchParams.get("limit");
  const messages: string[] = [];
  if (shopSlug !== null && shopSlug.length > 120) {
    messages.push("shop_slug must be shorter than or equal to 120 characters");
  }
  if (search !== null && search.length > 120) {
    messages.push("search must be shorter than or equal to 120 characters");
  }
  if (rawLimit !== null) {
    messages.push(
      ...limitProblems(rawLimit, ADMIN_V2_CATALOG_PRODUCTS_MAX_LIMIT),
    );
  }
  if (messages.length > 0) return apiError(400, messages, path);
  const limit =
    rawLimit === null
      ? ADMIN_V2_CATALOG_PRODUCTS_DEFAULT_LIMIT
      : Number(rawLimit);
  const shop = shopSlug ? normalizeSlug(shopSlug) : "";
  const term = (search ?? "").trim().toLowerCase();
  const rows = (empty ? [] : products)
    .filter((row) => !shop || row.shop_slug === shop)
    .filter((row) => !term || row.title.toLowerCase().includes(term))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, limit);
  const answer: AdminV2CatalogProduct[] = copy(rows);
  return ok(answer);
}

/** The stock part of `UpdateCatalogProductDto`, then the NEW precondition. */
function stockSaveMessages(payload: Record<string, unknown>): string[] {
  const messages: string[] = [];
  if (payload.inventory_quantity !== undefined) {
    messages.push(
      ...stockProblems("inventory_quantity", payload.inventory_quantity),
    );
  }
  if (payload.variants !== undefined) {
    if (!Array.isArray(payload.variants)) {
      messages.push("variants must be an array");
    } else {
      payload.variants.forEach((variant: unknown, index: number) => {
        const sent = bodyObject(variant);
        if (typeof sent.sku !== "string" || sent.sku.trim() === "") {
          messages.push(`variants.${index}.sku must be a string`);
        }
        messages.push(
          ...stockProblems(
            `variants.${index}.inventory_quantity`,
            sent.inventory_quantity,
          ),
        );
      });
    }
  }
  const expected = payload.expected_updated_at;
  if (
    expected !== undefined &&
    (typeof expected !== "string" || Number.isNaN(Date.parse(expected)))
  ) {
    messages.push("expected_updated_at must be a valid ISO 8601 date string");
  }
  return messages;
}

function currentStock(
  row: AdminV2CatalogProduct,
): AdminV2CatalogProductCurrentStock {
  return {
    inventory_quantity: row.inventory_quantity,
    variants: Object.fromEntries(
      row.variants.map((variant) => [variant.sku, variant.inventory_quantity]),
    ),
    updated_at: row.updatedAt,
  };
}

function saveProductStock(
  id: string,
  body: unknown,
  path: string,
): MockApiResult {
  const payload = bodyObject(body);
  const messages = stockSaveMessages(payload);
  if (messages.length > 0) return apiError(400, messages, path);
  if (!OBJECT_ID_HEX.test(id)) {
    return apiError(400, "The id you provided is not valid.", path);
  }
  const row = products.find((item) => item._id === id);
  if (!row) return apiError(404, "Product not found", path);
  const expected = payload.expected_updated_at;
  // #4369: a save from an older read changes nothing and names the stock now.
  if (
    typeof expected === "string" &&
    Date.parse(expected) !== Date.parse(row.updatedAt)
  ) {
    return apiError(409, ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE, path, {
      code: ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
      current_stock: currentStock(row),
    });
  }
  // NEW (#4369 D1): a save that drops a SKU with held stock changes nothing.
  // It answers the held-stock words, with no `code`.
  if (Array.isArray(payload.variants)) {
    const sent = new Set(
      payload.variants.map((variant: unknown) =>
        String(bodyObject(variant).sku),
      ),
    );
    if (
      row.variants.some(
        (stored) => stored.reserved_quantity > 0 && !sent.has(stored.sku),
      )
    ) {
      return apiError(409, ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE, path);
    }
  }
  if (payload.inventory_quantity !== undefined) {
    row.inventory_quantity = Number(payload.inventory_quantity);
  }
  // #4259: full product edit also sends title / shop / status / dates.
  if (typeof payload.title === "string" && payload.title.trim()) {
    row.title = payload.title.trim();
  }
  if (typeof payload.slug === "string" && payload.slug.trim()) {
    row.slug = payload.slug.trim();
  }
  if (typeof payload.description === "string") {
    row.description = payload.description;
  }
  if (typeof payload.shop_slug === "string") {
    row.shop_slug = payload.shop_slug;
  }
  if (typeof payload.brand_id === "string" && payload.brand_id.trim()) {
    row.brand_id = payload.brand_id.trim();
  }
  if (typeof payload.default_sku === "string" && payload.default_sku.trim()) {
    row.default_sku = payload.default_sku.trim();
  }
  if (typeof payload.price_amount === "number") {
    row.price_amount = payload.price_amount;
  }
  if (Array.isArray(payload.images)) {
    row.images = payload.images.map((item) => String(item));
  }
  if (
    payload.status === "draft" ||
    payload.status === "published" ||
    payload.status === "archived"
  ) {
    row.status = payload.status;
    if (payload.status === "published" && !row.published_at) {
      row.published_at = new Date().toISOString();
    }
  }
  if (typeof payload.scheduled_start_at === "string") {
    row.scheduled_start_at = payload.scheduled_start_at;
  }
  if (typeof payload.scheduled_end_at === "string") {
    row.scheduled_end_at = payload.scheduled_end_at;
  }
  if (Array.isArray(payload.variants)) {
    // #4369 D1: keep each stored SKU's reserved_quantity and unsent fields.
    row.variants = payload.variants.map((variant: unknown) => {
      const sent = bodyObject(variant);
      const sku = String(sent.sku);
      const stored = row.variants.find((item) => item.sku === sku);
      return {
        ...(stored ?? {
          sku,
          attributes: {},
          price_amount: 0,
          currency: row.currency,
          inventory_quantity: 0,
          reserved_quantity: 0,
          active: true,
        }),
        ...(typeof sent.title === "string" ? { title: sent.title } : {}),
        ...(sent.attributes &&
        typeof sent.attributes === "object" &&
        !Array.isArray(sent.attributes)
          ? { attributes: sent.attributes as Record<string, string> }
          : {}),
        ...(typeof sent.price_amount === "number"
          ? { price_amount: sent.price_amount }
          : {}),
        ...(typeof sent.currency === "string"
          ? { currency: sent.currency.toUpperCase() }
          : {}),
        ...(typeof sent.active === "boolean" ? { active: sent.active } : {}),
        ...(typeof sent.image_url === "string"
          ? { image_url: sent.image_url }
          : {}),
        sku,
        inventory_quantity: Number(sent.inventory_quantity),
      };
    });
  }
  row.updatedAt = new Date(
    Math.max(Date.now(), Date.parse(row.updatedAt) + 1),
  ).toISOString();
  row.updated_by = MOCK_ADMIN_LABEL;
  const answer: AdminV2CatalogProduct = copy(row);
  return ok(answer);
}

/** #4259: create a draft product (append-only on the closed #4380 mock). */
function createProduct(body: unknown, path: string): MockApiResult {
  const payload = bodyObject(body);
  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  if (!title) return apiError(400, "title must be a string", path);
  const brandId =
    typeof payload.brand_id === "string" ? payload.brand_id.trim() : "";
  if (!brandId) return apiError(400, "brand_id must be a string", path);
  const now = new Date().toISOString();
  const id =
    `665f0c0ffee0000000${String(products.length + 1).padStart(6, "0")}`.slice(
      0,
      24,
    );
  const variants = Array.isArray(payload.variants)
    ? payload.variants.map((variant: unknown) => {
        const sent = bodyObject(variant);
        return {
          sku: String(sent.sku ?? "default"),
          title: typeof sent.title === "string" ? sent.title : undefined,
          attributes: {},
          price_amount:
            typeof sent.price_amount === "number" ? sent.price_amount : 10000,
          currency: "THB",
          inventory_quantity:
            typeof sent.inventory_quantity === "number"
              ? sent.inventory_quantity
              : 0,
          reserved_quantity: 0,
          active: true,
        };
      })
    : [];
  const row: AdminV2CatalogProduct = {
    _id: OBJECT_ID_HEX.test(id)
      ? id
      : `665f0c0ffee0000000000${String(100 + products.length)}`,
    title,
    slug:
      typeof payload.slug === "string" && payload.slug.trim()
        ? payload.slug.trim()
        : title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    description:
      typeof payload.description === "string" ? payload.description : undefined,
    brand_id: brandId,
    shop_slug:
      typeof payload.shop_slug === "string" ? payload.shop_slug : undefined,
    default_sku:
      typeof payload.default_sku === "string" && payload.default_sku.trim()
        ? payload.default_sku.trim()
        : variants[0]?.sku || "default",
    price_amount:
      typeof payload.price_amount === "number" ? payload.price_amount : 10000,
    currency: "THB",
    inventory_quantity:
      typeof payload.inventory_quantity === "number"
        ? payload.inventory_quantity
        : variants.reduce((sum, row) => sum + row.inventory_quantity, 0),
    reserved_quantity: 0,
    images: Array.isArray(payload.images)
      ? payload.images.map((item) => String(item))
      : [],
    variants,
    tags: [],
    status:
      payload.status === "published" || payload.status === "archived"
        ? payload.status
        : "draft",
    published_at: payload.status === "published" ? now : undefined,
    scheduled_start_at:
      typeof payload.scheduled_start_at === "string"
        ? payload.scheduled_start_at
        : undefined,
    scheduled_end_at:
      typeof payload.scheduled_end_at === "string"
        ? payload.scheduled_end_at
        : undefined,
    created_by: MOCK_ADMIN_LABEL,
    updated_by: MOCK_ADMIN_LABEL,
    createdAt: now,
    updatedAt: now,
    __v: 0,
  };
  products = [row, ...products];
  const answer: AdminV2CatalogProduct = copy(row);
  return ok(answer, 201);
}

/** #4259: archive via DELETE (status archived). */
function archiveProduct(id: string, path: string): MockApiResult {
  if (!OBJECT_ID_HEX.test(id)) {
    return apiError(400, "The id you provided is not valid.", path);
  }
  const row = products.find((item) => item._id === id);
  if (!row) return apiError(404, "Product not found", path);
  row.status = "archived";
  row.updatedAt = new Date(
    Math.max(Date.now(), Date.parse(row.updatedAt) + 1),
  ).toISOString();
  row.updated_by = MOCK_ADMIN_LABEL;
  const answer: AdminV2CatalogProduct = copy(row);
  return ok(answer);
}

function checkShopSlug(
  searchParams: URLSearchParams,
  empty: boolean,
  path: string,
): MockApiResult {
  const raw = searchParams.get("slug");
  const tooLong = `slug must be shorter than or equal to ${ADMIN_V2_SHOP_SLUG_MAX_LENGTH} characters`;
  if (raw === null)
    return apiError(400, [tooLong, "slug must be a string"], path);
  if (raw.length > ADMIN_V2_SHOP_SLUG_MAX_LENGTH)
    return apiError(400, tooLong, path);
  const slug = normalizeSlug(raw);
  const brandId = searchParams.get("brand_id") ?? "";
  const taken =
    !empty &&
    SHOP_SLUGS.some((shop) => shop.slug === slug && shop.id !== brandId);
  const answer: AdminV2ShopSlugCheck =
    slug === ""
      ? { slug, available: false, reason: "empty" }
      : taken
        ? { slug, available: false, reason: "taken" }
        : { slug, available: true, reason: null };
  return ok(answer);
}

/* ---------- Legal documents (BE-32) ---------- */

type ClassicLegalList = {
  documents?: Array<{
    slug: string;
    type: LegalDocumentType;
    revision: number;
  }>;
  revisions?: Array<Record<string, unknown>>;
};

function legalMarket(slug: string): string | null {
  return LEGAL_VARIANT_SUFFIX.exec(slug)?.[1]?.toUpperCase() ?? null;
}

/** A classic revision (snake_case or camelCase) in the API's `asAdminRevision` shape. */
function legalRevision(raw: Record<string, unknown>): AdminV2LegalRevision {
  const navigation = bodyObject(raw.navigation);
  const publishedAt = raw.published_at ?? raw.publishedAt;
  return {
    id: String(raw._id ?? raw.id),
    slug: String(raw.slug),
    type: raw.type as LegalDocumentType,
    title: String(raw.title),
    version: String(raw.version),
    effectiveAt: String(raw.effective_at ?? raw.effectiveAt),
    publishedAt: typeof publishedAt === "string" ? publishedAt : null,
    contentSha256: String(raw.content_sha256 ?? raw.contentSha256),
    markdown: String(raw.markdown),
    navigation: {
      profile: navigation.profile === true,
      footer: navigation.footer === true,
      labelEn: String(navigation.label_en ?? navigation.labelEn ?? ""),
      labelTh: String(navigation.label_th ?? navigation.labelTh ?? ""),
      order: typeof navigation.order === "number" ? navigation.order : 0,
    },
    status: (raw.publication_status ??
      raw.status) as AdminV2LegalRevisionStatus,
    revision: Number(raw.revision),
    updatedAt: String(raw.updatedAt),
    updatedBy: String(raw.updated_by ?? raw.updatedBy ?? ""),
  };
}

function legalLibrary(empty: boolean): AdminV2LegalDocumentsResponse {
  if (empty) return { documents: [], revisions: [] };
  const classic = tryMockLegalDocumentsRequest({
    method: "GET",
    path: ["admin", "legal-documents"],
    body: undefined,
  });
  const list = (classic?.body ?? {}) as ClassicLegalList;
  const bySlug = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const revisions = (list.revisions ?? [])
    .map(legalRevision)
    .sort((a, b) =>
      a.slug === b.slug
        ? Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
        : bySlug(a.slug, b.slug),
    );
  const documents = (list.documents ?? [])
    .map((row): AdminV2LegalDocumentDefinition => {
      const latest = revisions.find((revision) => revision.slug === row.slug);
      return {
        id: `legal-document-${row.slug}`,
        slug: row.slug,
        type: row.type,
        revision: row.revision,
        archivedAt: null,
        updatedAt: latest ? latest.updatedAt : null,
        market: legalMarket(row.slug),
      };
    })
    .sort((a, b) => bySlug(a.slug, b.slug));
  return { documents, revisions };
}

/* ---------- Roles (BE-11) ---------- */

/** Admin accounts that hold the role now; invites not yet accepted are not counted. */
function holders(roleId: string): number {
  return mockAdminUsers.filter(
    (user) => user.status !== "pending" && fromApiRole(user.role) === roleId,
  ).length;
}

function roleView(role: RoleDef, empty = false): AdminV2Role {
  return {
    id: role.id,
    label: role.label,
    description: role.description ?? "",
    system: role.system,
    permissions: [...role.permissions],
    adminCount: empty ? 0 : holders(role.id),
  };
}

function rolesList(empty: boolean): AdminV2RolesResponse {
  const all = listRoles();
  const builtIn = all.filter((role) => role.system);
  const custom = empty
    ? []
    : all
        .filter((role) => !role.system)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { data: [...builtIn, ...custom].map((role) => roleView(role, empty)) };
}

/** The id `createRole` derives from a label, before any `_2` suffix (roleStore's slugify). */
function roleIdFor(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || "role";
}

function labelTaken(label: string, exceptId?: string): boolean {
  const wanted = label.trim().toLowerCase();
  return listRoles().some(
    (role) =>
      role.id !== exceptId && role.label.trim().toLowerCase() === wanted,
  );
}

/** The first failing check of a role body, or null; `partial` skips keys not sent (an update). */
function roleBodyProblem(
  payload: Record<string, unknown>,
  partial: boolean,
): string | null {
  const { label, description, permissions } = payload;
  if (!partial || label !== undefined) {
    if (
      typeof label !== "string" ||
      label.trim() === "" ||
      label.trim().length > ADMIN_V2_ROLE_LABEL_MAX_LENGTH
    ) {
      return ADMIN_V2_ROLE_LABEL_MESSAGE;
    }
  }
  if (
    description !== undefined &&
    (typeof description !== "string" ||
      description.trim().length > ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH)
  ) {
    return ADMIN_V2_ROLE_DESCRIPTION_MESSAGE;
  }
  if (!partial || permissions !== undefined) {
    if (
      !Array.isArray(permissions) ||
      permissions.length === 0 ||
      !permissions.every(
        (permission) =>
          typeof permission === "string" &&
          ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.includes(permission),
      )
    ) {
      return ADMIN_V2_ROLE_PERMISSIONS_MESSAGE;
    }
  }
  return null;
}

function uniquePermissions(value: unknown): Permission[] {
  return [...new Set(value as string[])] as Permission[];
}

function createCustomRole(body: unknown, path: string): MockApiResult {
  const payload = bodyObject(body);
  const problem = roleBodyProblem(payload, false);
  if (problem) return apiError(400, problem, path);
  const label = String(payload.label).trim();
  // A reserved id is taken too: a custom role cannot become a built-in tier.
  if (
    labelTaken(label) ||
    ADMIN_V2_RESERVED_ROLE_IDS.includes(roleIdFor(label))
  ) {
    return apiError(409, ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE, path);
  }
  const created = createRole({
    label,
    description:
      typeof payload.description === "string" ? payload.description : undefined,
    permissions: uniquePermissions(payload.permissions),
  });
  const answer: AdminV2Role = roleView(created);
  return ok(answer, 201);
}

function updateCustomRole(
  id: string,
  body: unknown,
  path: string,
): MockApiResult {
  const existing = getRoleDef(id);
  if (existing?.system)
    return apiError(400, ADMIN_V2_ROLE_BUILT_IN_MESSAGE, path);
  if (!existing) return apiError(404, ADMIN_V2_ROLE_NOT_FOUND_MESSAGE, path);
  const payload = bodyObject(body);
  const problem = roleBodyProblem(payload, true);
  if (problem) return apiError(400, problem, path);
  if (typeof payload.label === "string" && labelTaken(payload.label, id)) {
    return apiError(409, ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE, path);
  }
  const updated = updateRole(id, {
    label: typeof payload.label === "string" ? payload.label.trim() : undefined,
    description:
      typeof payload.description === "string" ? payload.description : undefined,
    permissions: Array.isArray(payload.permissions)
      ? uniquePermissions(payload.permissions)
      : undefined,
  });
  if (!updated) return apiError(404, ADMIN_V2_ROLE_NOT_FOUND_MESSAGE, path);
  const answer: AdminV2Role = roleView(updated);
  return ok(answer);
}

function deleteCustomRole(id: string, path: string): MockApiResult {
  const existing = getRoleDef(id);
  if (existing?.system)
    return apiError(400, ADMIN_V2_ROLE_BUILT_IN_MESSAGE, path);
  if (!existing) return apiError(404, ADMIN_V2_ROLE_NOT_FOUND_MESSAGE, path);
  // Refused while held: moving holders to Viewer could widen their access.
  if (holders(id) > 0) return apiError(409, ADMIN_V2_ROLE_IN_USE_MESSAGE, path);
  deleteRole(id);
  const answer: AdminV2RoleDeleteResponse = { ok: true, id };
  return ok(answer);
}

/* ---------- Message catalog (BE-21) ---------- */

const EMAIL_AND_LINE: AdminV2EmailChannel[] = ["email", "line"];
const EMAIL_PUSH_AND_LINE: AdminV2EmailChannel[] = ["email", "push", "line"];

/** Fixture words: the subject is also the only line and the push words. */
function words(locale: UserLocale, subject: string): AdminV2EmailWords {
  return {
    locale,
    subject,
    lines: [subject],
    push: { title: subject, body: subject },
  };
}

function message(
  key: string,
  label: string,
  category: AdminV2EmailCategory,
  channels: AdminV2EmailChannel[],
  alwaysSend: boolean,
  en: string,
  th: string,
  vi: string,
  sentByCode = true,
): AdminV2EmailCatalogEvent {
  return {
    key,
    label,
    category,
    channels: [...channels],
    always_send: alwaysSend,
    sent_by_code: sentByCode,
    words: { en: words("en", en), th: words("th", th), vi: words("vi", vi) },
  };
}

/**
 * The API's `email/system-email.catalog.ts` rows in its order (#5723), as the
 * catalog serves them; the parity test pins the two together.
 */
const SYSTEM_EMAILS: AdminV2EmailSystemEmail[] = [
  {
    key: "otp.email_verification",
    label: "Email verification code",
    audience: "member",
    when: "A member asks for a code to verify an email address, as LINE sign-up does.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "otp.mycashback_claim",
    label: "MyCashback claim code",
    audience: "member",
    when: "A member asks for a code to claim their MyCashback balance by email.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "otp.contact_change",
    label: "Contact change code",
    audience: "member",
    when: "An approver starts a change to a member's email, and the member gets a code to confirm it.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "otp.mycashback_link",
    label: "MyCashback link code",
    audience: "member",
    when: "An operator links a MyCashback balance to a member's account, and the member gets a code to give that operator.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "campaign.email",
    label: "Campaign email",
    audience: "member",
    when: "An admin sends a campaign with email on; it reaches members who verified their email and turned email on.",
    languages: ["en", "th", "vi"],
    sent_by_code: true,
  },
  {
    key: "pdpa.data_export",
    label: "Personal data export",
    audience: "member",
    when: "A member asks for a copy of their data; the email carries the file or a link to it.",
    languages: ["en", "th"],
    sent_by_code: true,
  },
  {
    key: "beta.invite",
    label: "Closed beta invite",
    audience: "member",
    when: "A Super Admin invites testers to the closed beta on Google Play.",
    languages: ["en", "th"],
    sent_by_code: true,
  },
  {
    key: "admin.invite",
    label: "Admin invite",
    audience: "admin",
    when: "An approver or a higher role invites someone to GoGoCash Admin.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "admin.password_reset",
    label: "Admin password reset",
    audience: "admin",
    when: "An admin asks to reset their GoGoCash Admin password from the sign-in page.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "admin.problem_report",
    label: "Problem report",
    audience: "admin",
    when: "An admin presses Send to Super Admin in Report this problem; it goes to the address a head-office Super Admin set on Alert routing.",
    languages: ["en"],
    sent_by_code: true,
  },
];

/** The API's `OPS_ALERT_EVENT_KEYS.length`; the parity test pins it. */
const OPS_ALERT_COUNT = 38;

/** The API catalog's 17 messages in its order, with a 1,290.00 THB sample. */
const EMAIL_EVENTS: AdminV2EmailCatalogEvent[] = [
  message(
    "cashback.tracked",
    "Cashback tracked",
    "money",
    EMAIL_AND_LINE,
    false,
    "We tracked 1,290.00 THB cashback on your purchase",
    "เราบันทึกเงินคืน 1,290.00 THB จากการซื้อของคุณแล้ว",
    "Đã ghi nhận 1,290.00 THB hoàn tiền cho đơn hàng của bạn",
  ),
  message(
    "cashback.confirmed",
    "Cashback confirmed",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB cashback is confirmed",
    "เงินคืน 1,290.00 THB ของคุณได้รับการยืนยันแล้ว",
    "Khoản hoàn tiền 1,290.00 THB của bạn đã được xác nhận",
    false,
  ),
  message(
    "withdrawal.requested",
    "Withdrawal requested",
    "money",
    EMAIL_AND_LINE,
    false,
    "We received your 1,290.00 THB withdrawal request",
    "เราได้รับคำขอถอนเงิน 1,290.00 THB ของคุณแล้ว",
    "Chúng tôi đã nhận yêu cầu rút 1,290.00 THB của bạn",
  ),
  message(
    "withdrawal.approved",
    "Withdrawal approved",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB withdrawal is approved",
    "อนุมัติการถอนเงิน 1,290.00 THB ของคุณแล้ว",
    "Yêu cầu rút 1,290.00 THB của bạn đã được duyệt",
  ),
  message(
    "withdrawal.paid",
    "Withdrawal paid",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "We paid out your 1,290.00 THB withdrawal",
    "เราโอนเงินที่ถอน 1,290.00 THB ให้คุณแล้ว",
    "Chúng tôi đã chi trả khoản rút 1,290.00 THB của bạn",
  ),
  message(
    "withdrawal.rejected",
    "Withdrawal rejected",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB withdrawal could not be completed",
    "ไม่สามารถดำเนินการถอนเงิน 1,290.00 THB ของคุณได้",
    "Không thể hoàn tất yêu cầu rút 1,290.00 THB của bạn",
  ),
  message(
    "withdrawal.returned",
    "Withdrawal returned by the bank",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB withdrawal came back from your bank",
    "ยอดถอน 1,290.00 THB ของคุณถูกธนาคารตีกลับ",
    "Khoản rút 1,290.00 THB đã bị ngân hàng hoàn lại",
  ),
  message(
    "withdrawal.payout_details_requested",
    "Payout details needed",
    "money",
    EMAIL_PUSH_AND_LINE,
    true,
    "Update your bank details by 6 Aug 2026",
    "อัปเดตข้อมูลบัญชีธนาคารภายในวันที่ 6 ส.ค. 2569",
    "Cập nhật thông tin ngân hàng chậm nhất vào ngày 6 thg 8, 2026",
  ),
  message(
    "withdrawal.payout_details_reminder",
    "Payout details reminder",
    "money",
    EMAIL_PUSH_AND_LINE,
    true,
    "Reminder: update your bank details by 6 Aug 2026",
    "เตือนความจำ: อัปเดตข้อมูลบัญชีธนาคารภายในวันที่ 6 ส.ค. 2569",
    "Nhắc nhở: cập nhật thông tin ngân hàng chậm nhất vào ngày 6 thg 8, 2026",
  ),
  message(
    "withdrawal.payout_details_expired",
    "Withdrawal ended without payout details",
    "money",
    EMAIL_PUSH_AND_LINE,
    true,
    "Your 1,290.00 THB withdrawal has ended",
    "คำขอถอนเงิน 1,290.00 THB ของคุณสิ้นสุดลงแล้ว",
    "Khoản rút 1,290.00 THB của bạn đã kết thúc",
  ),
  message(
    "quest.points_earned",
    "Quest points earned",
    "rewards",
    EMAIL_PUSH_AND_LINE,
    false,
    "You earned 120 points",
    "คุณได้รับ 120 คะแนน",
    "Bạn đã nhận 120 điểm",
  ),
  message(
    "referral.friend_joined",
    "Invited friend joined",
    "rewards",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your friend joined GoGoCash",
    "เพื่อนของคุณเข้าร่วม GoGoCash แล้ว",
    "Bạn bè của bạn đã tham gia GoGoCash",
  ),
  message(
    "referral.bonus_credited",
    "Referral bonus credited",
    "rewards",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your referral earned you 1,290.00 THB cashback",
    "การแนะนำเพื่อนทำให้คุณได้รับเงินคืน 1,290.00 THB",
    "Giới thiệu bạn bè mang về cho bạn 1,290.00 THB hoàn tiền",
  ),
  message(
    "referral.bonus_taken_back",
    "Referral bonus taken back",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB Referral bonus was taken back",
    "โบนัสแนะนำเพื่อน 1,290.00 THB ของคุณถูกเรียกคืน",
    "Thưởng giới thiệu 1,290.00 THB của bạn đã bị thu hồi",
  ),
  message(
    "referral.bonus_restored",
    "Referral bonus given back",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB Referral bonus was given back",
    "โบนัสแนะนำเพื่อน 1,290.00 THB ของคุณได้รับคืนแล้ว",
    "Thưởng giới thiệu 1,290.00 THB của bạn đã được trả lại",
  ),
  message(
    "security.email_changed",
    "Account email changed",
    "security",
    EMAIL_AND_LINE,
    true,
    "Your GoGoCash account email was changed",
    "อีเมลของบัญชี GoGoCash ของคุณถูกเปลี่ยนแปลง",
    "Email tài khoản GoGoCash của bạn đã được thay đổi",
  ),
  message(
    "security.new_sign_in",
    "New sign-in",
    "security",
    EMAIL_AND_LINE,
    true,
    "New sign-in to your GoGoCash account",
    "มีการเข้าสู่ระบบบัญชี GoGoCash ของคุณ",
    "Có phiên đăng nhập mới vào tài khoản GoGoCash của bạn",
  ),
  // #5726 slice 5.6: one welcome per account, an email only, always sent.
  message(
    "account.welcome",
    "Welcome",
    "welcome",
    ["email"],
    true,
    "Welcome to GoGoCash",
    "ยินดีต้อนรับสู่ GoGoCash",
    "Chào mừng bạn đến với GoGoCash",
  ),
];

/* ---------- #5723 slice 2.2: a message's preview ---------- */

/** The API's refusal words (`admin-email-preview.service.ts`); the parity test pins them. */
const EMAIL_PREVIEW_NOT_FOUND_MESSAGE = "There is no email with that key.";
const EMAIL_PREVIEW_BAD_LOCALE_MESSAGE = "Choose a language: en, th or vi.";
const EMAIL_PREVIEW_BAD_FORMAT_MESSAGE = "Choose a format: html or text.";

/** The practice sign-off under the mock's plain text, per language. */
const PRACTICE_SIGN_OFF: Record<UserLocale, string> = {
  en: "The GoGoCash team",
  th: "ทีมงาน GoGoCash",
  vi: "Đội ngũ GoGoCash",
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * The query value the API reads: absent is the default, one known value is
 * itself, anything else (an empty or unknown value, or the name twice) is
 * null, which the API refuses with 400.
 */
function oneOf<T extends string>(
  searchParams: URLSearchParams,
  name: string,
  known: readonly T[],
  fallback: T,
): T | null {
  const values = searchParams.getAll(name);
  if (values.length === 0) return fallback;
  if (values.length > 1) return null;
  return known.find((value) => value === values[0]) ?? null;
}

/** A plain practice page with the catalog's words: never the server's branded email. */
function practiceEmailHtml(words: AdminV2EmailWords): string {
  // Unstyled on purpose: the branded look is the server's to draw, and a
  // practice page that copied it could be mistaken for the real email.
  const lines = words.lines.map((line) => `<p>${escapeHtml(line)}</p>`);
  return [
    "<!DOCTYPE html>",
    `<html lang="${words.locale}"><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(words.subject)}</title></head><body>`,
    "<p><strong>GoGoCash</strong></p>",
    `<h1>${escapeHtml(words.subject)}</h1>`,
    ...lines,
    "<p><small>Practice data from the admin mock. The server renders the real email.</small></p>",
    "</body></html>",
  ].join("");
}

/** `GET /admin/emails/templates/:key/preview`, refused in the API's order: key, language, format. */
function emailPreview(
  key: string,
  searchParams: URLSearchParams,
  path: string,
): MockApiResult {
  const event = EMAIL_EVENTS.find((candidate) => candidate.key === key);
  if (!event) {
    return apiError(404, EMAIL_PREVIEW_NOT_FOUND_MESSAGE, path, {
      code: ADMIN_V2_EMAIL_PREVIEW_NOT_FOUND_CODE,
    });
  }
  const locale = oneOf<AdminV2EmailWordLocale>(
    searchParams,
    "locale",
    ADMIN_V2_EMAIL_WORD_LOCALES,
    "en",
  );
  if (locale === null) {
    return apiError(400, EMAIL_PREVIEW_BAD_LOCALE_MESSAGE, path, {
      code: ADMIN_V2_EMAIL_PREVIEW_BAD_LOCALE_CODE,
    });
  }
  const format = oneOf<AdminV2EmailPreviewFormat>(
    searchParams,
    "format",
    ADMIN_V2_EMAIL_PREVIEW_FORMATS,
    "html",
  );
  if (format === null) {
    return apiError(400, EMAIL_PREVIEW_BAD_FORMAT_MESSAGE, path, {
      code: ADMIN_V2_EMAIL_PREVIEW_BAD_FORMAT_CODE,
    });
  }
  const words = event.words[locale];
  const answer: AdminV2EmailPreview = {
    key: event.key,
    locale,
    rendered_locale: words.locale,
    format,
    subject: words.subject,
    body:
      format === "html"
        ? practiceEmailHtml(words)
        : [...words.lines, PRACTICE_SIGN_OFF[words.locale]].join("\n\n"),
  };
  return ok(answer);
}

/* ---------- Customer inbox (BE-08, #4273) ---------- */

// The NEW routes' 404 words, as the contract exports them for #4273.
const PHOTO_NOT_FOUND_MESSAGE = ADMIN_V2_INBOX_PHOTO_NOT_FOUND_MESSAGE;
const NOTE_NOT_FOUND_MESSAGE = ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE;
const SAVED_REPLY_NOT_FOUND_MESSAGE =
  ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE;
const MEMBER_NOT_FOUND_MESSAGE = ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE;
/** The API's `@IsUUID('4')` on `client_request_id` (class-validator's pattern). */
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Today's chat and every message: the classic view without `paged=1`. */
type ClassicView = {
  thread: CustomerInboxThread;
  messages: CustomerInboxMessage[];
};
type ClassicPage = {
  items: CustomerInboxThread[];
  next_cursor: string | null;
};
type ClassicSent = {
  messageId: string;
  deliveryState: SupportDeliveryState;
  duplicate: boolean;
};

/** A path segment, decoded. */
function segment(input: MockApiInput, index: number): string {
  return decodeId(input.path[index] ?? "");
}

/** The classic chat with every message, or null when there is none. */
function classicView(threadId: string): ClassicView | null {
  const res = mockCustomerInboxThread(threadId, new URLSearchParams());
  return res.status === 200 ? (res.body as ClassicView) : null;
}

/** A classic refusal in the API's envelope; an allowlisted `code` stays. */
function classicError(
  res: { status: number; body: unknown },
  path: string,
): MockApiResult {
  const body = bodyObject(res.body);
  const text = Array.isArray(body.message)
    ? body.message.map(String)
    : String(body.message ?? INTERNAL_MESSAGE);
  const code = typeof body.code === "string" ? { code: body.code } : {};
  return apiError(res.status, text, path, code);
}

function threadMissing(path: string): MockApiResult {
  return apiError(404, ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE, path);
}

function flagsOf(threadId: string): InboxFlags {
  return inboxFlags.get(threadId) ?? NO_FLAGS;
}

function setFlags(threadId: string, patch: Partial<InboxFlags>): void {
  inboxFlags.set(threadId, { ...flagsOf(threadId), ...patch });
}

/** Every message of a chat, oldest first, with its fixture photos. */
function inboxMessages(view: ClassicView): CustomerInboxMessage[] {
  const extra = INBOX_PHOTO_MESSAGES.get(view.thread.id) ?? [];
  return [...view.messages, ...extra].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
}

/** One message as `serializeMessage` sends it, plus its photos. */
function inboxMessage(row: CustomerInboxMessage): AdminV2InboxMessage {
  const attachmentIds = [...(row.attachmentIds ?? [])];
  const context = row.context
    ? {
        type: row.context.type,
        refId: row.context.refId,
        snapshot: row.context.snapshot ? { ...row.context.snapshot } : null,
      }
    : null;
  return {
    id: row.id,
    direction: row.direction,
    body: row.body,
    createdAt: row.createdAt,
    sentByAdminId: row.sentByAdminId,
    kind: row.kind ?? "text",
    systemCode: row.systemCode ?? null,
    systemVars: null,
    topic: row.topic ?? null,
    context,
    outcome: row.outcome ?? null,
    attachmentIds,
    senderDisplayName: null,
    deliveryKind: row.deliveryKind ?? null,
    deliveryState: row.deliveryState ?? "sent",
    attachments: attachmentIds.flatMap((id) => {
      const photo = INBOX_PHOTOS.find((item) => item.id === id);
      return photo ? [{ ...photo }] : [];
    }),
  };
}

/** One chat as `serializeThread` sends it, plus the NEW keys. */
function inboxThread(view: ClassicView): AdminV2InboxThread {
  const row = view.thread;
  const flags = flagsOf(row.id);
  const messages = inboxMessages(view);
  const last = messages[messages.length - 1];
  const topics = messages.filter(
    (item) => item.direction === "inbound" && item.kind === "topic",
  );
  const topic = topics[topics.length - 1]?.topic ?? null;
  const staffLastReadAt = row.staffLastReadAt ?? null;
  return {
    id: row.id,
    channel: row.channel,
    channelUserId: row.channelUserId,
    gogocashUserId: row.gogocashUserId,
    linked: row.linked,
    linkedHow: row.linkedHow,
    status: row.status,
    lastInboundAt: row.lastInboundAt,
    messagingWindowEndsAt: row.messagingWindowEndsAt,
    lastMessageAt: row.lastMessageAt ?? row.lastInboundAt,
    memberLastReadAt: row.memberLastReadAt ?? null,
    staffLastReadAt,
    closedAt: row.closedAt ?? null,
    resolvedVia: row.resolvedVia ?? null,
    csat: row.csat ? { ...row.csat } : null,
    supportBlockedUntil: row.supportBlockedUntil ?? null,
    memberName: adminV2MemberName(
      INBOX_MEMBER_USERNAMES.get(row.gogocashUserId ?? ""),
    ),
    lastMessage: last
      ? {
          direction: last.direction,
          kind: last.kind ?? "text",
          preview: last.body.slice(0, ADMIN_V2_INBOX_PREVIEW_MAX_LENGTH),
          hasPhotos: (last.attachmentIds ?? []).length > 0,
          at: last.createdAt,
        }
      : null,
    topic,
    unread:
      flags.markedUnread ||
      staffLastReadAt === null ||
      Date.parse(row.lastInboundAt) > Date.parse(staffLastReadAt),
    following: flags.following,
    alertsMuted: flags.alertsMuted,
    block: flags.block ? { ...flags.block } : null,
  };
}

/** Every chat the classic list holds for these filters, newest first. */
function classicRows(query: URLSearchParams): CustomerInboxThread[] {
  const rows: CustomerInboxThread[] = [];
  let cursor: string | null = null;
  do {
    const ask = new URLSearchParams(query);
    ask.set("limit", String(SUPPORT_CHAT_PAGE_MAX));
    if (cursor) ask.set("cursor", cursor);
    else ask.delete("cursor");
    const page = mockCustomerInboxList(ask).body as ClassicPage;
    rows.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return rows;
}

/** The API's search: name, User ID, LINE or Messenger ID, last message. */
function matchesSearch(
  view: ClassicView,
  row: AdminV2InboxThread,
  needle: string,
): boolean {
  const lastWords = inboxMessages(view).pop()?.body;
  return [
    row.memberName.displayName,
    row.gogocashUserId,
    row.channelUserId,
    lastWords,
  ].some((text) => (text ?? "").toLowerCase().includes(needle));
}

/**
 * `GET /admin/customer-inbox?paged=1`: the classic filters and order, then
 * the search before paging, as the API. The cursor is the classic offset.
 */
function inboxList(
  searchParams: URLSearchParams,
  empty: boolean,
  path: string,
): MockApiResult {
  const search = searchParams.get("search");
  const trimmed = search === null ? null : search.trim();
  // As the API's query pipe: a NUL byte is refused too (#4273 slice 3).
  if (
    trimmed !== null &&
    (trimmed.length < 1 ||
      trimmed.length > ADMIN_V2_INBOX_SEARCH_MAX_LENGTH ||
      trimmed.includes("\u0000"))
  ) {
    return apiError(400, ADMIN_V2_INBOX_SEARCH_MESSAGE, path);
  }
  const query = new URLSearchParams(searchParams);
  query.delete("search");
  const checked = mockCustomerInboxList(query);
  if (checked.status !== 200) return classicError(checked, path);
  const needle = trimmed === null ? null : trimmed.toLowerCase();
  const rows: AdminV2InboxThread[] = [];
  for (const classic of empty ? [] : classicRows(query)) {
    const view = classicView(classic.id);
    if (!view) continue;
    const row = inboxThread(view);
    if (needle === null || matchesSearch(view, row, needle)) rows.push(row);
  }
  const limit = Number(query.get("limit") || SUPPORT_CHAT_PAGE_DEFAULT);
  const offset = Number(query.get("cursor")?.slice(1) || 0);
  const answer: AdminV2InboxThreadPage = {
    items: rows.slice(offset, offset + limit),
    next_cursor: offset + limit < rows.length ? `o${offset + limit}` : null,
  };
  return ok(answer);
}

/**
 * `GET /admin/customer-inbox/:threadId?paged=1`: pages from the newest end,
 * oldest first within a page, as the classic view; `before` is its offset.
 */
function inboxThreadView(
  threadId: string,
  searchParams: URLSearchParams,
  empty: boolean,
  path: string,
): MockApiResult {
  const view = empty ? null : classicView(threadId);
  if (!view) return threadMissing(path);
  const checked = mockCustomerInboxThread(threadId, searchParams);
  if (checked.status !== 200) return classicError(checked, path);
  const messages = inboxMessages(view);
  const limit = Number(searchParams.get("limit") || SUPPORT_CHAT_PAGE_DEFAULT);
  const skipped = Number(searchParams.get("before")?.slice(1) || 0);
  const end = Math.max(0, messages.length - skipped);
  const start = Math.max(0, end - limit);
  const detail = checked.body as CustomerInboxThreadDetail;
  const answer: AdminV2InboxThreadView = {
    thread: inboxThread(view),
    messages: messages.slice(start, end).map(inboxMessage),
    snapshot: copy(detail.snapshot),
    next_before: start > 0 ? `o${messages.length - start}` : null,
  };
  return ok(answer);
}

function markInboxUnread(threadId: string, path: string): MockApiResult {
  if (!classicView(threadId)) return threadMissing(path);
  setFlags(threadId, { markedUnread: true });
  const answer: AdminV2InboxUnreadResponse = { ok: true, unread: true };
  return ok(answer);
}

function setInboxFollowing(
  threadId: string,
  body: unknown,
  path: string,
): MockApiResult {
  const following = bodyObject(body).following;
  if (typeof following !== "boolean") {
    return apiError(400, "following must be a boolean value", path);
  }
  if (!classicView(threadId)) return threadMissing(path);
  setFlags(threadId, { following });
  const answer: AdminV2InboxFollowingResponse = { ok: true, following };
  return ok(answer);
}

function setInboxAlerts(
  threadId: string,
  body: unknown,
  path: string,
): MockApiResult {
  const muted = bodyObject(body).muted;
  if (typeof muted !== "boolean") {
    return apiError(400, "muted must be a boolean value", path);
  }
  if (!classicView(threadId)) return threadMissing(path);
  setFlags(threadId, { alertsMuted: muted });
  const answer: AdminV2InboxAlertsResponse = { ok: true, alertsMuted: muted };
  return ok(answer);
}

function blockForbidden(path: string): MockApiResult {
  return apiError(409, ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE, path, {
    code: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_CODE,
  });
}

/** Block with a reason, or lift it (`reason` null): in-app chats only. */
function setInboxBlock(
  threadId: string,
  reason: string | null,
  path: string,
): MockApiResult {
  const view = classicView(threadId);
  if (!view) return threadMissing(path);
  if (view.thread.channel !== "in_app") return blockForbidden(path);
  const block: AdminV2InboxBlock | null = reason
    ? { reason, at: new Date().toISOString(), byLabel: MOCK_ADMIN_LABEL }
    : null;
  setFlags(threadId, { block });
  const answer: AdminV2InboxBlockResponse = {
    ok: true,
    block: block ? { ...block } : null,
  };
  return ok(answer);
}

function blockInboxThread(
  threadId: string,
  body: unknown,
  path: string,
): MockApiResult {
  const raw = bodyObject(body).reason;
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (
    reason.length < 1 ||
    reason.length > ADMIN_V2_INBOX_BLOCK_REASON_MAX_LENGTH
  ) {
    return apiError(400, ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE, path);
  }
  return setInboxBlock(threadId, reason, path);
}

/** Today's `read` (204, through the classic store); it ends Mark as unread. */
function readInboxThread(segments: string[], path: string): MockApiResult {
  const res = mockCustomerInboxWrite(segments, undefined);
  if (res?.status !== 204) {
    return res ? classicError(res, path) : threadMissing(path);
  }
  setFlags(decodeId(segments[2] ?? ""), { markedUnread: false });
  return { status: 204, body: null };
}

/**
 * Today's `send`, through the classic store (201, as the API's POST). A
 * `client_request_id` that is not a UUID v4 is refused first, as the API's
 * pipe refuses it. D10: a Messenger chat past its reply window that is linked
 * to a member answers as sent to the member's in-app chat; the mock does not
 * store that reply and does not model the LINE route.
 */
function sendInboxReply(
  segments: string[],
  body: unknown,
  path: string,
): MockApiResult {
  const requestId = bodyObject(body).client_request_id;
  const keyed = requestId !== undefined && requestId !== null;
  if (keyed && !(typeof requestId === "string" && UUID_V4.test(requestId))) {
    return apiError(400, "client_request_id must be a UUID", path);
  }
  const threadId = decodeId(segments[2] ?? "");
  const view = classicView(threadId);
  if (!view) return threadMissing(path);
  const res = mockCustomerInboxWrite(segments, body);
  if (res?.status === 200) {
    const sent = res.body as ClassicSent;
    const claim = typeof requestId === "string" ? requestId : sent.messageId;
    const answer: AdminV2InboxSendResult = {
      ok: true,
      providerMessageId: `out:${threadId}:${claim}`,
      messageId: sent.messageId,
      deliveryState: sent.deliveryState,
      duplicate: sent.duplicate,
      deliveredVia: view.thread.channel,
    };
    return ok(answer, 201);
  }
  const late =
    res?.status === 403 &&
    view.thread.channel === "messenger" &&
    view.thread.linked;
  if (late) {
    inboxSequence += 1;
    const id = `mock-fallback-${inboxSequence}`;
    const answer: AdminV2InboxSendResult = {
      ok: true,
      providerMessageId: id,
      messageId: id,
      deliveryState: "sent",
      duplicate: false,
      deliveredVia: "in_app",
    };
    return ok(answer, 201);
  }
  return res ? classicError(res, path) : threadMissing(path);
}

/** A short link to a photo shown in this chat (a personal-data read). */
function inboxPhotoLink(
  threadId: string,
  attachmentId: string,
  empty: boolean,
  path: string,
): MockApiResult {
  const view = classicView(threadId);
  if (!view) return threadMissing(path);
  const ids = inboxMessages(view).flatMap((row) => row.attachmentIds ?? []);
  if (empty || !ids.includes(attachmentId)) {
    return apiError(404, PHOTO_NOT_FOUND_MESSAGE, path);
  }
  const ttl = ADMIN_V2_INBOX_PHOTO_URL_TTL_SECONDS * 1000;
  const answer: AdminV2InboxPhotoLink = {
    url: RECEIPT_URL,
    expiresAt: new Date(Date.now() + ttl).toISOString(),
  };
  return ok(answer);
}

/** A member some chat is linked to (the API reads its members). */
function inboxMemberKnown(userId: string): boolean {
  const all = mockCustomerInboxList(new URLSearchParams());
  const rows = all.body as CustomerInboxThread[];
  return rows.some((row) => row.gogocashUserId === userId);
}

function listInboxNotes(
  userId: string,
  empty: boolean,
  path: string,
): MockApiResult {
  if (!inboxMemberKnown(userId)) {
    return apiError(404, MEMBER_NOT_FOUND_MESSAGE, path);
  }
  const notes = inboxNotes.filter((note) => note.userId === userId);
  const answer: AdminV2InboxNotesResponse = {
    items: empty ? [] : copy(notes).reverse(),
  };
  return ok(answer);
}

function addInboxNote(
  userId: string,
  body: unknown,
  path: string,
): MockApiResult {
  const raw = bodyObject(body).text;
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length < 1 || text.length > ADMIN_V2_INBOX_NOTE_MAX_LENGTH) {
    return apiError(400, ADMIN_V2_INBOX_NOTE_MESSAGE, path);
  }
  if (!inboxMemberKnown(userId)) {
    return apiError(404, MEMBER_NOT_FOUND_MESSAGE, path);
  }
  inboxSequence += 1;
  const note: AdminV2InboxNote = {
    id: `mock-note-${inboxSequence}`,
    userId,
    text,
    createdAt: new Date().toISOString(),
    authorId: MOCK_ADMIN_ID,
    authorLabel: MOCK_ADMIN_LABEL,
  };
  inboxNotes.push(note);
  return ok(copy(note), 201);
}

/** Any inbox:manage holder may delete a note, not only its author. */
function deleteInboxNote(
  userId: string,
  noteId: string,
  path: string,
): MockApiResult {
  if (!inboxMemberKnown(userId)) {
    return apiError(404, MEMBER_NOT_FOUND_MESSAGE, path);
  }
  const index = inboxNotes.findIndex(
    (note) => note.userId === userId && note.id === noteId,
  );
  if (index < 0) return apiError(404, NOTE_NOT_FOUND_MESSAGE, path);
  inboxNotes.splice(index, 1);
  const answer: AdminV2InboxOkResponse = { ok: true };
  return ok(answer);
}

/** A saved reply's title and words, trimmed; null when out of bounds. */
function savedReplyInput(
  body: unknown,
): { title: string; body: string } | null {
  const payload = bodyObject(body);
  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  const text = typeof payload.body === "string" ? payload.body.trim() : "";
  const fits =
    title.length >= 1 &&
    title.length <= ADMIN_V2_INBOX_SAVED_REPLY_TITLE_MAX_LENGTH &&
    text.length >= 1 &&
    text.length <= ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH;
  return fits ? { title, body: text } : null;
}

function sortedSavedReplies(): AdminV2InboxSavedReply[] {
  return copy(savedReplies).sort((a, b) => a.title.localeCompare(b.title));
}

function addSavedReply(body: unknown, path: string): MockApiResult {
  const input = savedReplyInput(body);
  if (!input) return apiError(400, ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE, path);
  if (savedReplies.length >= ADMIN_V2_INBOX_SAVED_REPLIES_MAX) {
    return apiError(409, ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE, path);
  }
  inboxSequence += 1;
  const reply: AdminV2InboxSavedReply = {
    id: `mock-reply-${inboxSequence}`,
    ...input,
    updatedAt: new Date().toISOString(),
    updatedByLabel: MOCK_ADMIN_LABEL,
  };
  savedReplies.push(reply);
  return ok(copy(reply), 201);
}

function updateSavedReply(
  replyId: string,
  body: unknown,
  path: string,
): MockApiResult {
  const input = savedReplyInput(body);
  if (!input) return apiError(400, ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE, path);
  const reply = savedReplies.find((row) => row.id === replyId);
  if (!reply) return apiError(404, SAVED_REPLY_NOT_FOUND_MESSAGE, path);
  Object.assign(reply, input, {
    updatedAt: new Date().toISOString(),
    updatedByLabel: MOCK_ADMIN_LABEL,
  });
  return ok(copy(reply));
}

function deleteSavedReply(replyId: string, path: string): MockApiResult {
  const index = savedReplies.findIndex((row) => row.id === replyId);
  if (index < 0) return apiError(404, SAVED_REPLY_NOT_FOUND_MESSAGE, path);
  savedReplies.splice(index, 1);
  const answer: AdminV2InboxOkResponse = { ok: true };
  return ok(answer);
}

/** The `POST :threadId/<action>` routes this module answers (a Map: no inherited keys). */
const INBOX_THREAD_POSTS = new Map<string, string>([
  ["unread", "inbox-unread"],
  ["following", "inbox-following"],
  ["alerts", "inbox-alerts"],
  ["block", "inbox-block"],
  ["read", "inbox-read"],
  ["send", "inbox-send"],
]);

/**
 * The inbox keys. Static segments (`summary`, `saved-replies`, `members`)
 * win over a thread id, as the API declares them first. The list and a chat
 * without `paged=1`, `link`, `close` and `mute` stay with the classic handlers.
 */
function inboxRouteKey(
  method: string,
  path: string[],
  searchParams: URLSearchParams,
): string | null {
  const [, , first, second, third] = path;
  const paged = searchParams.get("paged") === "1";
  if (path.length === 2) {
    return method === "GET" && paged ? "inbox-list" : null;
  }
  if (!first || first === "summary") return null;
  if (first === "saved-replies") {
    if (path.length === 3 && method === "GET") return "inbox-saved-replies";
    if (path.length === 3 && method === "POST") return "inbox-saved-reply-add";
    if (path.length === 4 && method === "PUT") {
      return "inbox-saved-reply-update";
    }
    if (path.length === 4 && method === "DELETE") {
      return "inbox-saved-reply-delete";
    }
    return null;
  }
  if (first === "members") {
    if (!second || third !== "notes") return null;
    if (path.length === 5 && method === "GET") return "inbox-notes";
    if (path.length === 5 && method === "POST") return "inbox-note-add";
    if (path.length === 6 && method === "DELETE") return "inbox-note-delete";
    return null;
  }
  if (path.length === 3) {
    return method === "GET" && paged ? "inbox-thread" : null;
  }
  if (path.length === 4 && method === "POST") {
    return INBOX_THREAD_POSTS.get(second ?? "") ?? null;
  }
  if (path.length === 4 && method === "DELETE" && second === "block") {
    return "inbox-unblock";
  }
  if (path.length === 5 && method === "GET" && second === "attachments") {
    return "inbox-photo";
  }
  return null;
}

/* ---------- Routing ---------- */

/** The mock key of a route this module owns, or null for every other route. */
function routeKey(
  method: string,
  path: string[],
  searchParams: URLSearchParams,
): string | null {
  if (path[0] !== "admin") return null;
  const [, area, second, third, fourth] = path;
  if (area === "commerce" && second === "orders") {
    if (path.length === 3 && method === "GET") return "store-orders";
    if (path.length === 5 && method === "PUT" && fourth === "status") {
      return "store-order-status";
    }
    return null;
  }
  if (area === "catalog" && second === "products") {
    if (path.length === 3 && method === "GET") return "store-products";
    if (path.length === 3 && method === "POST") return "store-product-create";
    if (path.length === 4 && method === "PUT") return "store-product-save";
    if (path.length === 4 && method === "DELETE")
      return "store-product-archive";
    return null;
  }
  if (area === "catalog" && second === "shops" && third === "slug-check") {
    return path.length === 4 && method === "GET" ? "shop-slug-check" : null;
  }
  if (area === "legal-documents" && path.length === 2) {
    return method === "GET" ? "legal-documents" : null;
  }
  if (area === "roles") {
    if (path.length === 2 && method === "GET") return "roles";
    if (path.length === 2 && method === "POST") return "role-create";
    if (path.length === 3 && method === "PUT") return "role-update";
    if (path.length === 3 && method === "DELETE") return "role-delete";
    return null;
  }
  if (area === "emails" && second === "catalog" && path.length === 3) {
    return method === "GET" ? "email-catalog" : null;
  }
  if (
    area === "emails" &&
    second === "templates" &&
    path.length === 5 &&
    path[4] === "preview"
  ) {
    return method === "GET" ? "email-preview" : null;
  }
  if (area === "customer-inbox") {
    return inboxRouteKey(method, path, searchParams);
  }
  return null;
}

/**
 * The API's guards: the writes, the legal list, and the reads a custom role
 * is refused.
 */
function allowed(key: string, role: string): boolean {
  switch (key) {
    case "store-order-status":
      return meetsApiRoleFloor(role, "approver", () =>
        roleCan(role, "orders:manage"),
      );
    case "store-product-save":
    case "store-product-create":
    case "store-product-archive":
      return meetsApiRoleFloor(role, "approver", () =>
        roleCan(role, "catalog:manage"),
      );
    case "store-orders":
    case "store-products":
    case "shop-slug-check":
    case "roles":
      return meetsApiRoleFloor(role, "viewer");
    case "email-catalog":
    case "email-preview":
      return meetsApiRoleFloor(role, "viewer", () =>
        roleCan(role, "notification:view"),
      );
    case "legal-documents":
      return meetsApiRoleFloor(role, "support");
    case "role-create":
    case "role-update":
    case "role-delete":
      return meetsApiRoleFloor(role, "superadmin", () =>
        roleCan(role, "adminUsers:manage"),
      );
    case "inbox-list":
    case "inbox-thread":
    case "inbox-photo":
    case "inbox-notes":
    case "inbox-saved-replies":
      return meetsApiRoleFloor(role, "viewer", () =>
        roleCan(role, "inbox:view"),
      );
    case "inbox-unread":
    case "inbox-following":
    case "inbox-alerts":
    case "inbox-block":
    case "inbox-unblock":
    case "inbox-read":
    case "inbox-send":
    case "inbox-note-add":
    case "inbox-note-delete":
    case "inbox-saved-reply-add":
    case "inbox-saved-reply-update":
    case "inbox-saved-reply-delete":
      return meetsApiRoleFloor(role, "support", () =>
        roleCan(role, "inbox:manage"),
      );
    default:
      return true;
  }
}

/**
 * Answers the routes this module owns, or returns null so the next module
 * (and then today's handlers in mockApiCore) answers. Synchronous, like the
 * other hooks; `handleMockApiRequest` calls it after its own write check.
 */
export function tryMockAdminV2SettingsInboxStoreRequest(
  input: MockApiInput,
): MockApiResult | null {
  const method = input.method.toUpperCase();
  const key = routeKey(method, input.path, input.searchParams);
  if (!key) return null;
  const path = apiPath(input);
  if (!allowed(key, input.role ?? "viewer")) {
    return apiError(403, FORBIDDEN_MESSAGE, path);
  }
  const state = stateFor(key);
  if (state === "error") return apiError(500, INTERNAL_MESSAGE, path);
  if (state === "refused") return apiError(403, FORBIDDEN_MESSAGE, path);
  const empty = state === "empty" && method === "GET";
  const { searchParams, body } = input;
  switch (key) {
    case "store-orders":
      return listOrders(searchParams, empty, path);
    case "store-order-status":
      return setOrderStatus(decodeId(input.path[3] ?? ""), body, path);
    case "store-products":
      return listProducts(searchParams, empty, path);
    case "store-product-create":
      return createProduct(body, path);
    case "store-product-save":
      return saveProductStock(decodeId(input.path[3] ?? ""), body, path);
    case "store-product-archive":
      return archiveProduct(decodeId(input.path[3] ?? ""), path);
    case "shop-slug-check":
      return checkShopSlug(searchParams, empty, path);
    case "legal-documents":
      return ok(legalLibrary(empty));
    case "roles":
      return ok(rolesList(empty));
    case "role-create":
      return createCustomRole(body, path);
    case "role-update":
      return updateCustomRole(decodeId(input.path[2] ?? ""), body, path);
    case "role-delete":
      return deleteCustomRole(decodeId(input.path[2] ?? ""), path);
    case "email-catalog": {
      const answer: AdminV2EmailCatalogResponse = {
        events: empty ? [] : copy(EMAIL_EVENTS),
        // `empty` is a catalog with no emails at all, page 79's empty state.
        system_emails: empty ? [] : copy(SYSTEM_EMAILS),
        ops_alert_count: OPS_ALERT_COUNT,
      };
      return ok(answer);
    }
    case "email-preview":
      return emailPreview(decodeId(input.path[3] ?? ""), searchParams, path);
    case "inbox-list":
      return inboxList(searchParams, empty, path);
    case "inbox-thread":
      return inboxThreadView(segment(input, 2), searchParams, empty, path);
    case "inbox-unread":
      return markInboxUnread(segment(input, 2), path);
    case "inbox-following":
      return setInboxFollowing(segment(input, 2), body, path);
    case "inbox-alerts":
      return setInboxAlerts(segment(input, 2), body, path);
    case "inbox-block":
      return blockInboxThread(segment(input, 2), body, path);
    case "inbox-unblock":
      return setInboxBlock(segment(input, 2), null, path);
    case "inbox-read":
      return readInboxThread(input.path, path);
    case "inbox-send":
      return sendInboxReply(input.path, body, path);
    case "inbox-photo":
      return inboxPhotoLink(segment(input, 2), segment(input, 4), empty, path);
    case "inbox-notes":
      return listInboxNotes(segment(input, 3), empty, path);
    case "inbox-note-add":
      return addInboxNote(segment(input, 3), body, path);
    case "inbox-note-delete":
      return deleteInboxNote(segment(input, 3), segment(input, 5), path);
    case "inbox-saved-replies": {
      const answer: AdminV2InboxSavedRepliesResponse = {
        items: empty ? [] : sortedSavedReplies(),
      };
      return ok(answer);
    }
    case "inbox-saved-reply-add":
      return addSavedReply(body, path);
    case "inbox-saved-reply-update":
      return updateSavedReply(segment(input, 3), body, path);
    case "inbox-saved-reply-delete":
      return deleteSavedReply(segment(input, 3), path);
    default:
      return null;
  }
}
