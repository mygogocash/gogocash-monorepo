/**
 * Admin redesign v2, Phase 6 mock (#4380): answers the routes typed in
 * `packages/contracts/src/admin-v2-settings-inbox-store.ts`, so the
 * Settings and Store pages build against the mock while the API lands.
 * Fixture-only; `/api/backend` (real API) never reaches this module.
 *
 * Owned here:
 *   GET    /admin/commerce/orders              key store-orders
 *   PUT    /admin/commerce/orders/:id/status   key store-order-status
 *   GET    /admin/catalog/products             key store-products
 *   PUT    /admin/catalog/products/:id         key store-product-save
 *   GET    /admin/catalog/shops/slug-check     key shop-slug-check
 *   GET    /admin/legal-documents              key legal-documents
 *   GET    /admin/roles                        key roles
 *   POST   /admin/roles                        key role-create
 *   PUT    /admin/roles/:id                    key role-update
 *   DELETE /admin/roles/:id                    key role-delete
 *   GET    /admin/emails/catalog               key email-catalog
 * The legal list reads the classic store in mockLegalDocuments.ts (its
 * writes stay there); the role routes read and write the shared role store
 * (rbac/roleStore.ts), so `roleCan` sees a custom role at once.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>, where state is
 *   empty    the success shape with nothing in it (no orders, products,
 *            documents or messages; the five built-in roles with no admins;
 *            a name check that finds every name free);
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
 * message catalog is viewer and up, or a custom role with notification:view.
 *
 * Fixture-only differences from the API: `brand_id` on the name check is not
 * checked as an ObjectId (the mock shops are cs1 and cs2); a product save
 * checks only the stock numbers and the SKUs (the API checks every field);
 * unknown query keys are ignored (the API answers 400); an archived legal
 * document leaves the list (the API keeps it with `archivedAt`). A role is
 * deleted only when no admin holds it; the classic handler moved holders to
 * Viewer.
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
  type AdminV2EmailWords,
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
  type UserLocale,
} from "@gogocash/contracts";
import { mockAdminUsers } from "@/app/api/mock/data";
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

// Module state: rebuilt at load and by the reset below.
let orders = seedOrders(Date.now());
let products = seedProducts();

export function __resetMockAdminV2SettingsInboxStoreForTest(): void {
  orders = seedOrders(Date.now());
  products = seedProducts();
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
  if (Array.isArray(payload.variants)) {
    // NEW (#4369 D1, owner decision open): the save keeps each stored SKU's
    // `reserved_quantity` and every field not sent, and answers 409 rather than
    // drop a SKU whose `reserved_quantity` is above 0. Pages must not send
    // `variants` before that lands.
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
        ...(typeof sent.price_amount === "number"
          ? { price_amount: sent.price_amount }
          : {}),
        ...(typeof sent.currency === "string"
          ? { currency: sent.currency.toUpperCase() }
          : {}),
        ...(typeof sent.active === "boolean" ? { active: sent.active } : {}),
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
): AdminV2EmailCatalogEvent {
  return {
    key,
    label,
    category,
    channels: [...channels],
    always_send: alwaysSend,
    words: { en: words("en", en), th: words("th", th) },
  };
}

/** The API catalog's 15 messages in its order, with a 1,290.00 THB sample. */
const EMAIL_EVENTS: AdminV2EmailCatalogEvent[] = [
  message(
    "cashback.tracked",
    "Cashback tracked",
    "money",
    EMAIL_AND_LINE,
    false,
    "We tracked 1,290.00 THB cashback on your purchase",
    "เราบันทึกเงินคืน 1,290.00 THB จากการซื้อของคุณแล้ว",
  ),
  message(
    "cashback.confirmed",
    "Cashback confirmed",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB cashback is confirmed",
    "เงินคืน 1,290.00 THB ของคุณได้รับการยืนยันแล้ว",
  ),
  message(
    "withdrawal.requested",
    "Withdrawal requested",
    "money",
    EMAIL_AND_LINE,
    false,
    "We received your 1,290.00 THB withdrawal request",
    "เราได้รับคำขอถอนเงิน 1,290.00 THB ของคุณแล้ว",
  ),
  message(
    "withdrawal.approved",
    "Withdrawal approved",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB withdrawal is approved",
    "อนุมัติการถอนเงิน 1,290.00 THB ของคุณแล้ว",
  ),
  message(
    "withdrawal.paid",
    "Withdrawal paid",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "We paid out your 1,290.00 THB withdrawal",
    "เราโอนเงินที่ถอน 1,290.00 THB ให้คุณแล้ว",
  ),
  message(
    "withdrawal.rejected",
    "Withdrawal rejected",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB withdrawal could not be completed",
    "ไม่สามารถดำเนินการถอนเงิน 1,290.00 THB ของคุณได้",
  ),
  message(
    "withdrawal.returned",
    "Withdrawal returned by the bank",
    "money",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your 1,290.00 THB withdrawal came back from your bank",
    "ยอดถอน 1,290.00 THB ของคุณถูกธนาคารตีกลับ",
  ),
  message(
    "withdrawal.payout_details_requested",
    "Payout details needed",
    "money",
    EMAIL_PUSH_AND_LINE,
    true,
    "Update your bank details to keep your withdrawal",
    "อัปเดตข้อมูลบัญชีธนาคารสำหรับคำขอถอนเงินของคุณ",
  ),
  message(
    "withdrawal.payout_details_reminder",
    "Payout details reminder",
    "money",
    EMAIL_PUSH_AND_LINE,
    true,
    "Reminder: update your bank details for your withdrawal",
    "เตือนความจำ: อัปเดตข้อมูลบัญชีธนาคารสำหรับคำขอถอนเงินของคุณ",
  ),
  message(
    "withdrawal.payout_details_expired",
    "Withdrawal ended without payout details",
    "money",
    EMAIL_PUSH_AND_LINE,
    true,
    "Your 1,290.00 THB withdrawal has ended",
    "คำขอถอนเงิน 1,290.00 THB ของคุณสิ้นสุดลงแล้ว",
  ),
  message(
    "quest.points_earned",
    "Quest points earned",
    "rewards",
    EMAIL_PUSH_AND_LINE,
    false,
    "You earned 120 points",
    "คุณได้รับ 120 คะแนน",
  ),
  message(
    "referral.friend_joined",
    "Invited friend joined",
    "rewards",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your friend joined GoGoCash",
    "เพื่อนของคุณเข้าร่วม GoGoCash แล้ว",
  ),
  message(
    "referral.bonus_credited",
    "Referral bonus credited",
    "rewards",
    EMAIL_PUSH_AND_LINE,
    false,
    "Your referral earned you 1,290.00 THB cashback",
    "การแนะนำเพื่อนทำให้คุณได้รับเงินคืน 1,290.00 THB",
  ),
  message(
    "security.email_changed",
    "Account email changed",
    "security",
    EMAIL_AND_LINE,
    true,
    "Your GoGoCash account email was changed",
    "อีเมลของบัญชี GoGoCash ของคุณถูกเปลี่ยนแปลง",
  ),
  message(
    "security.new_sign_in",
    "New sign-in",
    "security",
    EMAIL_AND_LINE,
    true,
    "New sign-in to your GoGoCash account",
    "มีการเข้าสู่ระบบบัญชี GoGoCash ของคุณ",
  ),
];

/* ---------- Routing ---------- */

/** The mock key of a route this module owns, or null for every other route. */
function routeKey(method: string, path: string[]): string | null {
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
    if (path.length === 4 && method === "PUT") return "store-product-save";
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
      return meetsApiRoleFloor(role, "approver", () =>
        roleCan(role, "catalog:manage"),
      );
    case "store-orders":
    case "store-products":
    case "shop-slug-check":
    case "roles":
      return meetsApiRoleFloor(role, "viewer");
    case "email-catalog":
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
  const key = routeKey(method, input.path);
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
    case "store-product-save":
      return saveProductStock(decodeId(input.path[3] ?? ""), body, path);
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
      };
      return ok(answer);
    }
    default:
      return null;
  }
}
