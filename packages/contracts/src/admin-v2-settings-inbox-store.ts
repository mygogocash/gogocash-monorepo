/**
 * Admin redesign v2, Phase 6 contracts (#4380): the requests and responses
 * the Settings, Inbox and Store pages read and write, agreed before the
 * server work so the pages build against the admin mock
 * (`apps/admin/src/lib/mockAdminV2SettingsInboxStore.ts`) while the API
 * implements the same types.
 *
 * - BE-20 (#4255): order history on `GET /admin/commerce/orders`, and the
 *   shop link name check.
 * - BE-20 (#4369): a stock save made from an older read is refused.
 * - BE-32 (#4370): the country of each legal document.
 * - BE-11 (#4262): how many admins hold each role, and custom role writes.
 * - #5705: an admin account save made from an older read is refused.
 * - BE-21 (#4262): each transactional message's English and Thai words.
 * - BE-08 (#4273): the Customer inbox: names, the last message and the topic
 *   in the list, search, unread, following, alerts off, block with a reason,
 *   notes for admins, saved replies, photos, and late Messenger replies.
 *
 * Field case follows the API module each route lives in: commerce and
 * catalog answer in snake_case, roles and legal documents in camelCase. A new
 * key inside a snake_case row is snake_case, except `memberName`, which every
 * v2 member row carries under that name (#3667).
 * Erasable TypeScript only: the API loads this file at Node runtime.
 */
import type { AdminV2MemberName } from "./admin-v2-shared.ts";
import { BUILT_IN_ADMIN_ROLE_PERMISSIONS } from "./built-in-admin-role-permissions.ts";
import type {
  LegalDocumentNavigation,
  LegalDocumentType,
} from "./legal-documents.ts";
import type {
  SupportChannel,
  SupportContextType,
  SupportCsatReason,
  SupportCsatScore,
  SupportDeliveryKind,
  SupportDeliveryState,
  SupportMessageKind,
  SupportResolvedVia,
  SupportSelfServeOutcome,
  SupportThreadStatus,
  SupportTopic,
} from "./support-chat.ts";
import { SUPPORT_STAFF_TEXT_MAX } from "./support-chat.ts";
import type { UserLocale } from "./user-locale.ts";

/* ---------- Errors (every route below) ---------- */

/**
 * What a refused or failed request answers with. The API's global filter
 * (`apps/api/src/common/sanitised-exception.filter.ts`) sends one envelope for
 * every status: `{ statusCode, message, timestamp, path }`. `message` is one
 * string; a list of validation messages is joined with ", ". There is no
 * `error` key. `path` is the request path with each query value redacted
 * (`?slug=[redacted]`). An allowlisted `code` passes with only its own
 * fields. Pages show `message` as it is; a 5xx or a network failure is the
 * drawn "Could not load" or "Could not save" state.
 * - 400 validation: the ValidationPipe's messages; a route's own check
 *   answers its own message.
 * - 403 refused, 404, 409: the same envelope.
 * - 409 `CATALOG_PRODUCT_CHANGED` adds `code` and `current_stock`.
 * - 500: `{ statusCode: 500, message: "Internal server error", timestamp, path }`.
 */
export interface AdminV2SettingsInboxStoreErrorBody {
  statusCode: number;
  /** One string; a list of validation messages is joined with ", ". */
  message: string;
  /** Stamped on every error by the API's filter. */
  timestamp: string;
  /** The request path, query values redacted, stamped by the API's filter. */
  path: string;
  /** Only an allowlisted code, for example `CATALOG_PRODUCT_CHANGED`. */
  code?: string;
  /** Only with `CATALOG_PRODUCT_CHANGED`. */
  current_stock?: AdminV2CatalogProductCurrentStock;
}

/* ---------- BE-20 (#4255): orders and their history (pages 65 and 70) ---------- */

/**
 * Today's routes (`AdminCommerceController`): the list is `viewer`; the
 * status change is `approver` + `orders:manage`. There is no
 * `/catalog/orders`; these are the admin order routes.
 */
export const ADMIN_V2_COMMERCE_ORDERS_PATH = "/admin/commerce/orders";

export function adminV2CommerceOrderStatusPath(orderId: string): string {
  return `/admin/commerce/orders/${encodeURIComponent(orderId)}/status`;
}

/** Today's `limit`: 50 when it is missing, at most 100. */
export const ADMIN_V2_COMMERCE_ORDERS_DEFAULT_LIMIT = 50;
export const ADMIN_V2_COMMERCE_ORDERS_MAX_LIMIT = 100;

/** The stored order statuses, in the schema's order. */
export const ADMIN_V2_COMMERCE_ORDER_STATUSES = [
  "pending_payment",
  "paid",
  "processing",
  "fulfilled",
  "cancelled",
  "refunded",
] as const;
export type AdminV2CommerceOrderStatus =
  (typeof ADMIN_V2_COMMERCE_ORDER_STATUSES)[number];

export const ADMIN_V2_COMMERCE_PAYMENT_STATUSES = [
  "unpaid",
  "pending",
  "paid",
  "failed",
  "refunded",
] as const;
export type AdminV2CommercePaymentStatus =
  (typeof ADMIN_V2_COMMERCE_PAYMENT_STATUSES)[number];

/** What an admin may set (`UpdateOrderStatusDto`). */
export const ADMIN_V2_COMMERCE_ORDER_ADMIN_STATUSES = [
  "processing",
  "fulfilled",
  "cancelled",
  "refunded",
] as const;
export type AdminV2CommerceOrderAdminStatus =
  (typeof ADMIN_V2_COMMERCE_ORDER_ADMIN_STATUSES)[number];

/** The steps the order panel draws, in order of a normal order's life. */
export const ADMIN_V2_ORDER_HISTORY_STEPS = [
  "made",
  "paid",
  "packing",
  "sent",
  "cancelled",
  "refunded",
] as const;
export type AdminV2OrderHistoryStep =
  (typeof ADMIN_V2_ORDER_HISTORY_STEPS)[number];

/** The step each stored status records. */
export const ADMIN_V2_ORDER_STEP_BY_STATUS: Readonly<
  Record<AdminV2CommerceOrderStatus, AdminV2OrderHistoryStep>
> = {
  pending_payment: "made",
  paid: "paid",
  processing: "packing",
  fulfilled: "sent",
  cancelled: "cancelled",
  refunded: "refunded",
};

/**
 * Who made a step: the member (the checkout), the system (the payment
 * provider's webhook: paid, or cancelled when the checkout expired or
 * failed) or an admin (a status change here).
 */
export const ADMIN_V2_ORDER_ACTOR_KINDS = [
  "member",
  "system",
  "admin",
] as const;
export type AdminV2OrderActorKind = (typeof ADMIN_V2_ORDER_ACTOR_KINDS)[number];

/** `GET /admin/commerce/orders` query (today). */
export interface AdminV2CommerceOrdersQuery {
  /** One stored status; another word answers 400 "The status you provided is not valid." */
  status?: AdminV2CommerceOrderStatus;
  limit?: number;
}

export interface AdminV2OrderActor {
  kind: AdminV2OrderActorKind;
  /** The admin's id when `kind` is "admin"; null otherwise. */
  admin_id: string | null;
  /** The admin as Platform activity names admins (email or username) when `kind` is "admin"; null otherwise. Never a member's name. */
  label: string | null;
}

/** NEW (#4255). One step of an order's life. */
export interface AdminV2OrderHistoryEntry {
  step: AdminV2OrderHistoryStep;
  /** When the step happened (ISO 8601). */
  at: string;
  actor: AdminV2OrderActor;
  /** The admin note sent with this change; null when none was sent. */
  note: string | null;
}

/** One line of an order, as stored. Amounts are as the API stores them today; this contract does not change them. */
export interface AdminV2CommerceOrderItem {
  product_id: string;
  variant_sku: string;
  quantity: number;
  unit_amount: number;
  currency: string;
  title: string;
  image_url?: string;
}

/**
 * One order as the list and the status change answer it: the stored order
 * (a lean document) plus two NEW keys.
 */
export interface AdminV2CommerceOrder {
  _id: string;
  order_number: string;
  /** The member's User ID. */
  user_id: string;
  items: AdminV2CommerceOrderItem[];
  currency: string;
  subtotal_amount: number;
  total_amount: number;
  status: AdminV2CommerceOrderStatus;
  payment_status: AdminV2CommercePaymentStatus;
  payment_provider: string;
  checkout_session_id?: string;
  /** As the checkout stored it; personal data, shown only in the order panel. */
  shipping_address: Record<string, unknown>;
  admin_note?: string;
  paid_at?: string;
  fulfilled_at?: string;
  createdAt: string;
  updatedAt: string;
  /** Mongo's version key on stored rows; ignore it. */
  __v?: number;
  /** NEW (#3667, BE-01): the member's name, as on every v2 member row. */
  memberName: AdminV2MemberName;
  /** NEW (#4255): every step, oldest first; each status change adds one. */
  history: AdminV2OrderHistoryEntry[];
}

/** `PUT /admin/commerce/orders/:id/status` body (today). */
export interface AdminV2CommerceOrderStatusRequest {
  status: AdminV2CommerceOrderAdminStatus;
  /** At most 1000 characters; saved as the order's note and on its new history step. */
  admin_note?: string;
}

/* ---------- BE-20 (#4255): the shop link name check (page 67) ---------- */

/**
 * NEW route (path to confirm on #4255), `viewer` like the other admin catalog
 * reads. Answers whether `PUT /admin/catalog/shops/:brandId` would accept
 * `shop_slug`; today that save answers 409 "Shop slug already exists" when
 * another shop holds the name. No personal data.
 */
export const ADMIN_V2_SHOP_SLUG_CHECK_PATH = "/admin/catalog/shops/slug-check";
/** The save's limit (`UpdateShopDto.shop_slug`; `normalizeSlugSegment(value, 120)`). */
export const ADMIN_V2_SHOP_SLUG_MAX_LENGTH = 120;

export const ADMIN_V2_SHOP_SLUG_REFUSALS = ["taken", "empty"] as const;
export type AdminV2ShopSlugRefusal =
  (typeof ADMIN_V2_SHOP_SLUG_REFUSALS)[number];

export interface AdminV2ShopSlugCheckQuery {
  /** What the admin typed; at most 120 characters. */
  slug: string;
  /** The shop being edited (its brand id), so its own name reads as free. */
  brand_id?: string;
}

export interface AdminV2ShopSlugCheck {
  /** The name as the save would store it: lower case, a-z and 0-9 joined by "-", no "-" at either end. */
  slug: string;
  available: boolean;
  /** Why it is not available; null when it is. */
  reason: AdminV2ShopSlugRefusal | null;
}

/* ---------- BE-20 (#4369): stock saves (page 69) ---------- */

/** Today's routes: the list is `viewer`; the save is `approver` + `catalog:manage`. */
export const ADMIN_V2_CATALOG_PRODUCTS_PATH = "/admin/catalog/products";

export function adminV2CatalogProductPath(productId: string): string {
  return `/admin/catalog/products/${encodeURIComponent(productId)}`;
}

/** Today's `limit`: 50 when it is missing; 1 to 100. */
export const ADMIN_V2_CATALOG_PRODUCTS_DEFAULT_LIMIT = 50;
export const ADMIN_V2_CATALOG_PRODUCTS_MAX_LIMIT = 100;

export const ADMIN_V2_CATALOG_PRODUCT_STATUSES = [
  "draft",
  "published",
  "archived",
] as const;
export type AdminV2CatalogProductStatus =
  (typeof ADMIN_V2_CATALOG_PRODUCT_STATUSES)[number];

/** NEW error code (#4369); the API adds it to the filter's allowlist, with `current_stock`. */
export const ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE = "CATALOG_PRODUCT_CHANGED";
export const ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE =
  "Someone changed this product's stock while you were editing. Check the new numbers, then save again.";
/**
 * NEW (#4369 D1): a stock save that drops a SKU with held stock answers 409
 * with this message and no `code`.
 */
export const ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE =
  "This size has stock held for open orders, so it cannot be removed yet. Save again once those orders are paid or released.";

/** `GET /admin/catalog/products` query (today's `ListCatalogDto` keys the page uses). */
export interface AdminV2CatalogProductsQuery {
  shop_slug?: string;
  search?: string;
  limit?: number;
}

export interface AdminV2CatalogProductVariant {
  sku: string;
  title?: string;
  attributes: Record<string, string>;
  price_amount: number;
  currency: string;
  inventory_quantity: number;
  reserved_quantity: number;
  active: boolean;
  image_url?: string;
}

/**
 * One product as the list and the save answer it (the stored lean document).
 * `updatedAt` is sent today; the page sends it back as `expected_updated_at`.
 */
export interface AdminV2CatalogProduct {
  _id: string;
  title: string;
  slug: string;
  description?: string;
  brand_id: string;
  offer_id?: string;
  shop_slug?: string;
  default_sku: string;
  price_amount: number;
  currency: string;
  inventory_quantity: number;
  reserved_quantity: number;
  images: string[];
  variants: AdminV2CatalogProductVariant[];
  tags: string[];
  status: AdminV2CatalogProductStatus;
  published_at?: string;
  scheduled_start_at?: string;
  scheduled_end_at?: string;
  seo_title?: string;
  seo_description?: string;
  created_by?: string;
  updated_by?: string;
  createdAt: string;
  updatedAt: string;
  /** Mongo's version key on stored rows; ignore it. */
  __v?: number;
}

/**
 * A variant as the save takes it (`CatalogProductVariantDto`). No
 * `reserved_quantity`: the API refuses it as an unknown key. The API replaces
 * `variants`, so send every variant.
 */
export interface AdminV2CatalogProductVariantInput {
  sku: string;
  title?: string;
  attributes?: Record<string, string>;
  price_amount: number;
  currency: string;
  inventory_quantity: number;
  active?: boolean;
  image_url?: string;
}

/**
 * `PUT /admin/catalog/products/:id` body for a stock save. The route takes
 * every product field (`UpdateCatalogProductDto`); the Inventory page sends
 * only these. NEW: `expected_updated_at`, the `updatedAt` the page read. When
 * the stored `updatedAt` differs, the save changes nothing and answers 409
 * with `code: CATALOG_PRODUCT_CHANGED` and `current_stock`. Without it the
 * save behaves as today (no check), so older callers keep working.
 */
export interface AdminV2CatalogProductStockSave {
  inventory_quantity?: number;
  /**
   * D1 is in: the save keeps each stored SKU's `reserved_quantity` and every
   * field not sent (`title`, `attributes`, `image_url`, `active`), and answers
   * 409 rather than drop a SKU whose `reserved_quantity` is above 0.
   */
  variants?: AdminV2CatalogProductVariantInput[];
  expected_updated_at?: string;
}

/** NEW (#4369): the stock at the moment of the refusal. */
export interface AdminV2CatalogProductCurrentStock {
  /** The product's own stock (its default SKU). */
  inventory_quantity: number;
  /** Each variant's stock, keyed by SKU. */
  variants: Record<string, number>;
  /** The stored `updatedAt`: send it as `expected_updated_at` to save again. */
  updated_at: string;
}

/* ---------- BE-32 (#4370): the country of each legal document (page 73) ---------- */

/** Today's route: `support` and up, with no permission path (a custom role is refused). */
export const ADMIN_V2_LEGAL_DOCUMENTS_PATH = "/admin/legal-documents";

export const ADMIN_V2_LEGAL_REVISION_STATUSES = [
  "draft",
  "scheduled",
  "published",
  "cancelled",
] as const;
export type AdminV2LegalRevisionStatus =
  (typeof ADMIN_V2_LEGAL_REVISION_STATUSES)[number];

/** One document as the list sends it (today's `asAdminDefinition`). NEW: `market`. */
export interface AdminV2LegalDocumentDefinition {
  id: string;
  slug: string;
  type: LegalDocumentType;
  /** The document's own revision counter (archive sends it as `expectedRevision`). */
  revision: number;
  archivedAt: string | null;
  updatedAt: string | null;
  /**
   * NEW. The one country this document serves (upper-case ISO-2), or null
   * for the base document, which every country without its own version reads
   * (the page shows "All countries"). The API already stores it
   * (`LegalDocument.market`, set from the `<slug>-<market>` suffix when the
   * document is made); this only sends it. A country's own version is made
   * with the slug `<base slug>-vn`, `-ph` or `-la`; Thailand is the base.
   */
  market: string | null;
}

/** One revision as the list sends it (today's `asAdminRevision`). */
export interface AdminV2LegalRevision {
  id: string;
  slug: string;
  type: LegalDocumentType;
  title: string;
  version: string;
  effectiveAt: string;
  publishedAt: string | null;
  contentSha256: string;
  markdown: string;
  navigation: LegalDocumentNavigation;
  status: AdminV2LegalRevisionStatus;
  revision: number;
  updatedAt: string;
  updatedBy: string;
}

/** `GET /admin/legal-documents`: documents by slug; revisions by slug, newest first. */
export interface AdminV2LegalDocumentsResponse {
  documents: AdminV2LegalDocumentDefinition[];
  revisions: AdminV2LegalRevision[];
}

/* ---------- BE-11 (#4262): roles (pages 76 and 77) ---------- */

/** Today's read: `viewer`. */
export const ADMIN_V2_ROLES_PATH = "/admin/roles";

/** NEW writes (paths to confirm on #4262): `superadmin` + `adminUsers:manage`. */
export function adminV2RolePath(roleId: string): string {
  return `/admin/roles/${encodeURIComponent(roleId)}`;
}

export const ADMIN_V2_ROLE_LABEL_MAX_LENGTH = 60;
export const ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH = 200;

/**
 * Permissions on Admin's list that a Super Admin route checks. Until #4262
 * caps custom roles at the approver floor in RolesGuard, a custom role passes
 * a `@Roles('superadmin')` route on its permission alone, so these stay out of
 * `ADMIN_V2_CUSTOM_ROLE_PERMISSIONS`: `fee:manage` (PATCH
 * /admin/update-fee-rate/:id), `brands:manage` (PATCH
 * /admin/offer/:id/country-membership) and `sponsor:manage` (POST
 * /admin/sponsors/invoices/:id/signoff). Drop an entry once #4262 lands
 * (#4348 D6).
 */
const ADMIN_V2_SUPER_ADMIN_ROUTE_PERMISSIONS: readonly string[] = [
  "fee:manage",
  "brands:manage",
  "sponsor:manage",
];

/**
 * D6 option (a), the recommended answer (#4348 has no answer yet): a custom
 * role holds only the view and manage permissions the built-in Admin holds,
 * less the Super Admin routes above. So `withdraw:approve`,
 * `payments:refund`, `partner:credentials`, `legal:publish`,
 * `notification:approve` and `adminUsers:manage` stay with the built-in roles,
 * and a custom role can never write roles itself. If the founder answers (b),
 * this list becomes every permission; no shape changes.
 */
export const ADMIN_V2_CUSTOM_ROLE_PERMISSIONS: readonly string[] =
  BUILT_IN_ADMIN_ROLE_PERMISSIONS.admin.filter(
    (permission) =>
      /:(view|manage)$/.test(permission) &&
      !ADMIN_V2_SUPER_ADMIN_ROUTE_PERMISSIONS.includes(permission),
  );

/**
 * Role ids a custom role cannot take: the five UI ids and the API's own
 * vocabulary (`ROLE_RANK` in `user-admin.schema.ts`, `API_ROLE_TO_UI` in
 * `built-in-admin-roles.ts`). A label whose id is one of these answers 409
 * `ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE`, so a custom role named "Support",
 * "Approver" or "Superadmin" cannot become a built-in tier in the API.
 */
export const ADMIN_V2_RESERVED_ROLE_IDS: readonly string[] = [
  "super_admin",
  "admin",
  "accountant",
  "editor",
  "viewer",
  "superadmin",
  "approver",
  "support",
];

export const ADMIN_V2_ROLE_LABEL_MESSAGE =
  "Enter a role name of 1 to 60 characters.";
export const ADMIN_V2_ROLE_DESCRIPTION_MESSAGE =
  "Keep what the role is for to 200 characters or fewer.";
export const ADMIN_V2_ROLE_PERMISSIONS_MESSAGE =
  "Pick at least one action. A custom role can only see and change what an Admin can, and never a Super Admin action.";
export const ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE =
  "A role with this name already exists.";
export const ADMIN_V2_ROLE_BUILT_IN_MESSAGE =
  "Built-in roles cannot be changed or deleted.";
export const ADMIN_V2_ROLE_IN_USE_MESSAGE =
  "Move the admins on this role to another role, then delete it.";
export const ADMIN_V2_ROLE_NOT_FOUND_MESSAGE = "Role not found";

/** One role (today's `AdminRoleDef`). NEW: `adminCount`. */
export interface AdminV2Role {
  id: string;
  label: string;
  description: string;
  /** True for the five built-in roles, which never change here. */
  system: boolean;
  /** Every permission the role holds: what page 77 calls its actions. Sent today. */
  permissions: string[];
  /** NEW. Admin accounts that hold the role now; invites not yet accepted are not counted. */
  adminCount: number;
}

/** `GET /admin/roles`: the built-in roles (super_admin, admin, accountant, editor, viewer), then custom roles by id. */
export interface AdminV2RolesResponse {
  data: AdminV2Role[];
}

/**
 * NEW `POST /admin/roles` body. Checks, first failure answers: `label` 1 to
 * 60 characters after trimming (400 `ADMIN_V2_ROLE_LABEL_MESSAGE`);
 * `description` at most 200 (400 `ADMIN_V2_ROLE_DESCRIPTION_MESSAGE`);
 * `permissions` at least one, each in `ADMIN_V2_CUSTOM_ROLE_PERMISSIONS`
 * (400 `ADMIN_V2_ROLE_PERMISSIONS_MESSAGE`); a label another role uses,
 * compared without case, or whose id is in `ADMIN_V2_RESERVED_ROLE_IDS` (409
 * `ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE`). The id is the label in lower case with
 * every run of other characters as "_" (`_2`, `_3` when taken). Answers 201
 * with the role (`adminCount` 0). #5862: a country-scoped Super Admin or a
 * region lead gets 403 `GLOBAL_SETTING_COUNTRY_SCOPED` before the 400 and 409
 * checks above (a body of the wrong shape still answers 400 first).
 */
export interface AdminV2RoleCreateRequest {
  label: string;
  description?: string;
  permissions: string[];
}

/**
 * NEW `PUT /admin/roles/:id` body: only the keys sent change, with the same
 * checks. A built-in role answers 400 `ADMIN_V2_ROLE_BUILT_IN_MESSAGE`; an
 * unknown id 404 `ADMIN_V2_ROLE_NOT_FOUND_MESSAGE`. Answers 200 with the role.
 * #5862: a country-scoped Super Admin or a region lead gets 403
 * `GLOBAL_SETTING_COUNTRY_SCOPED` before the 400, 404 and 409 checks.
 */
export interface AdminV2RoleUpdateRequest {
  label?: string;
  description?: string;
  permissions?: string[];
}

/**
 * NEW `DELETE /admin/roles/:id` answer. A built-in role answers 400; an
 * unknown id 404; a role any admin holds 409 `ADMIN_V2_ROLE_IN_USE_MESSAGE`,
 * so nobody's access changes silently. #5862: a country-scoped Super Admin
 * or a region lead gets 403 `GLOBAL_SETTING_COUNTRY_SCOPED` before all three.
 */
export interface AdminV2RoleDeleteResponse {
  ok: true;
  id: string;
}

/* ---------- #5705: an admin account save made from an older read ---------- */

/** An admin's countries as `GET /admin` lists them (`scope` on each row). */
export interface AdminV2AdminGeoScope {
  kind: "hq" | "region" | "country";
  regionIds?: string[];
  countryCodes?: string[];
}

export const ADMIN_V2_ADMIN_ROLE_CHANGED_CODE = "ADMIN_ROLE_CHANGED";
export const ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE =
  "This admin's role changed after you opened it, so nothing was saved. Check their role now, then choose again.";
export const ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE = "ADMIN_SCOPE_CHANGED";
export const ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE =
  "This admin's countries changed after you opened it, so nothing was saved. Check their countries now, then choose again.";

export type AdminV2AdminUpdateConflictCode =
  | typeof ADMIN_V2_ADMIN_ROLE_CHANGED_CODE
  | typeof ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE;

/**
 * `PATCH /admin/:id` body (`superadmin`; the target must be inside the
 * admin's countries). `role` and `scope` are today's fields.
 *
 * NEW (founder decision, 7 Nov 2026): `expectedRole` and `expectedScope`,
 * the role and countries the page read. When one is sent and the stored
 * value differs, nothing is written (no role, no countries, no activity row)
 * and the route answers 409 with `ADMIN_V2_ADMIN_ROLE_CHANGED_CODE` or
 * `ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE` and its message; the role is checked
 * first. The checks run after the 404, the body checks and the country gate,
 * so an admin outside the target's countries still gets 403. Left out or
 * null, the route behaves as before, so older callers keep working.
 */
export interface AdminV2AdminUserUpdateRequest {
  role: string;
  scope?: AdminV2AdminGeoScope;
  /** The stored role the page read, exactly as `GET /admin` lists it; "" for an admin with no role. */
  expectedRole?: string | null;
  /** The countries the page read: the same kind and the same regions or countries, in any order. */
  expectedScope?: AdminV2AdminGeoScope | null;
}

function sameStringSet(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  const a = new Set(left ?? []);
  const b = new Set(right ?? []);
  return a.size === b.size && [...a].every((item) => b.has(item));
}

/**
 * The refusal an admin account save gets for an older read, or null when the
 * save may go ahead. `stored.scope` and `expected.expectedScope` are already
 * normalized by the caller (the API's `parseAdminGeoScope`). A stored role
 * that is not a non-empty string reads as "" (no role).
 */
export function adminV2AdminUpdateConflict(
  stored: { role: unknown; scope: AdminV2AdminGeoScope },
  expected: {
    expectedRole?: string | null;
    expectedScope?: AdminV2AdminGeoScope | null;
  },
): AdminV2AdminUpdateConflictCode | null {
  if (expected.expectedRole != null) {
    const storedRole = typeof stored.role === "string" ? stored.role : "";
    if (storedRole !== expected.expectedRole) {
      return ADMIN_V2_ADMIN_ROLE_CHANGED_CODE;
    }
  }
  const scope = expected.expectedScope;
  if (scope != null) {
    const same =
      stored.scope.kind === scope.kind &&
      (scope.kind === "hq" ||
        (scope.kind === "region"
          ? sameStringSet(stored.scope.regionIds, scope.regionIds)
          : sameStringSet(stored.scope.countryCodes, scope.countryCodes)));
    if (!same) return ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE;
  }
  return null;
}

/* ---------- BE-21 (#4262): transactional message words (page 79) ---------- */

/** Today's route: `viewer` + `notification:view`. NEW: `words` on every event. */
export const ADMIN_V2_EMAIL_CATALOG_PATH = "/admin/emails/catalog";

export const ADMIN_V2_EMAIL_CATEGORIES = [
  "money",
  "rewards",
  "security",
  // #5726 slice 5.6: the welcome email, the one that is none of the three.
  "welcome",
] as const;
export type AdminV2EmailCategory = (typeof ADMIN_V2_EMAIL_CATEGORIES)[number];

export const ADMIN_V2_EMAIL_CHANNELS = ["email", "push", "line"] as const;
export type AdminV2EmailChannel = (typeof ADMIN_V2_EMAIL_CHANNELS)[number];

/** The languages page 79 shows. #5723 added Vietnamese. */
export const ADMIN_V2_EMAIL_WORD_LOCALES = ["en", "th", "vi"] as const;
export type AdminV2EmailWordLocale =
  (typeof ADMIN_V2_EMAIL_WORD_LOCALES)[number];

export interface AdminV2EmailPushWords {
  title: string;
  body: string;
}

/**
 * NEW. One message's words in one language, rendered by the API's own copy
 * catalog (`renderNotificationCopy`) with fixed sample values (an amount, a
 * shop, a reference), never a member's data. Read only.
 */
export interface AdminV2EmailWords {
  /** The language the words are really in: "en" in the Thai slot means the Thai words are not written yet. */
  locale: UserLocale;
  subject: string;
  /** The email body lines, in order. */
  lines: string[];
  /** The same words as a push notification. */
  push: AdminV2EmailPushWords;
}

/** One message (today's `AdminEmailCatalogEvent`, with narrowed values). NEW: `words`. */
export interface AdminV2EmailCatalogEvent {
  key: string;
  label: string;
  category: AdminV2EmailCategory;
  channels: AdminV2EmailChannel[];
  /** Sent even when the member switched notifications off. */
  always_send: boolean;
  /**
   * #5723: true when code in the API sends this message today. False means
   * the message and its words exist but nothing sends it yet: "Not sent yet".
   */
  sent_by_code: boolean;
  words: Record<AdminV2EmailWordLocale, AdminV2EmailWords>;
}

/** #5723: who receives a system email. */
export const ADMIN_V2_EMAIL_SYSTEM_AUDIENCES = ["member", "admin"] as const;
export type AdminV2EmailSystemAudience =
  (typeof ADMIN_V2_EMAIL_SYSTEM_AUDIENCES)[number];

/**
 * #5723: one email the API sends outside the messages above and the ops
 * alerts: verification and claim codes, campaign email, the personal data export,
 * the closed-beta invite, and the admin invite and password reset. Read only;
 * the API's `system-email.catalog.ts` is the list.
 */
export interface AdminV2EmailSystemEmail {
  key: string;
  label: string;
  audience: AdminV2EmailSystemAudience;
  /** One sentence: what makes the API send it. */
  when: string;
  /** The languages the sending code can write it in today. */
  languages: UserLocale[];
  /** True when code in the API sends it today. */
  sent_by_code: boolean;
}

/** `GET /admin/emails/catalog`: every message, in the API catalog's order. */
export interface AdminV2EmailCatalogResponse {
  events: AdminV2EmailCatalogEvent[];
  /** #5723: every other email the API sends, in the API's order. */
  system_emails: AdminV2EmailSystemEmail[];
  /** #5723: how many kinds of ops alert email exist; Alert routing lists them. */
  ops_alert_count: number;
}

/**
 * #5723 (email slice 2.2): the two shapes a message's preview comes in: the
 * HTML email a send puts in the inbox, or its plain-text part.
 */
export const ADMIN_V2_EMAIL_PREVIEW_FORMATS = ["html", "text"] as const;
export type AdminV2EmailPreviewFormat =
  (typeof ADMIN_V2_EMAIL_PREVIEW_FORMATS)[number];

/**
 * #5723: `GET /admin/emails/templates/:key/preview?locale=en|th|vi&format=html|text`.
 * `viewer` + `notification:view`, rate-limited per admin. `:key` is one of the
 * catalog's message keys (`AdminV2EmailCatalogEvent.key`); the system emails
 * and ops alerts have no preview yet.
 */
export function adminV2EmailPreviewPath(key: string): string {
  return `/admin/emails/templates/${encodeURIComponent(key)}/preview`;
}

/** #5723: the preview's query. Leaving one out means `en` and `html`. */
export interface AdminV2EmailPreviewQuery {
  locale?: AdminV2EmailWordLocale;
  format?: AdminV2EmailPreviewFormat;
}

/**
 * #5723: an unknown `:key` answers 404 with this code; the message is "There
 * is no email with that key.".
 */
export const ADMIN_V2_EMAIL_PREVIEW_NOT_FOUND_CODE = "EMAIL_TEMPLATE_NOT_FOUND";
/** #5723: a `locale` other than `en`, `th` or `vi` answers 400 with this code. */
export const ADMIN_V2_EMAIL_PREVIEW_BAD_LOCALE_CODE =
  "EMAIL_PREVIEW_LOCALE_INVALID";
/** #5723: a `format` other than `html` or `text` answers 400 with this code. */
export const ADMIN_V2_EMAIL_PREVIEW_BAD_FORMAT_CODE =
  "EMAIL_PREVIEW_FORMAT_INVALID";

/**
 * #5723: one message as a send renders it, in one language and one shape.
 * The API renders it with the same copy catalog and `BrandedEmailRenderer`
 * call a send makes, from the fixed sample values the catalog words use
 * (an amount, a shop, a reference), never a member's data. Read only.
 */
export interface AdminV2EmailPreview {
  key: string;
  /** The language asked for. */
  locale: AdminV2EmailWordLocale;
  /**
   * The language the words are really in: "en" for a Thai or Vietnamese
   * preview means those words are not written yet, and a send to that member
   * goes out in English too.
   */
  rendered_locale: UserLocale;
  format: AdminV2EmailPreviewFormat;
  /** The subject line a send uses. */
  subject: string;
  /**
   * `html`: the whole HTML document a send puts in the email, to show in a
   * sandboxed frame only (no scripts, no same-origin). `text`: the plain-text
   * part, sign-off included.
   */
  body: string;
}

/* ---------- BE-08 (#4273): Customer inbox (page 12) ---------- */

/**
 * Today's routes: `apps/api/src/support-inbox/admin-support-inbox.controller.ts`.
 * Reads are `viewer` + `inbox:view`, writes `support` + `inbox:manage`; every
 * NEW route keeps those rules, logs each personal-data read like today's
 * reads, and writes one Platform activity event per change with ids and
 * lengths only, never message, note or block-reason text.
 *
 * Every NEW route keeps today's market scope (S14). A chat outside the
 * admin's markets answers 404 `ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE`:
 * call `assertThreadInScope` before any read or write of a chat, its photos,
 * flags or block. The notes routes check the member with the users filter
 * `requireThreadInScope` uses (`marketScopeFilter`) and answer 404
 * `ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE` outside the admin's markets.
 * Unlinked LINE and Messenger chats are head office only; `search` runs
 * inside the list's scope stages; an empty country assignment sees nothing.
 * The mock is head office only: it does not model the scope.
 *
 * Founder decisions of 6 Nov 2026 (#4273): notes are kept while the account
 * exists and deleted with the member (`deleteForUser`); they are left out of
 * the member's self-serve export and given on request through the rights
 * process; a note addressed to a closed (merged) account lands on the kept
 * account, whose reads also show the closed account's older notes. An erased
 * member answers 404 like an unknown one. Saved replies are read by every
 * admin with `inbox:view` and changed by head office only. The static
 * `saved-replies` and `members` paths are matched before `:threadId`. NEW thread actions answer 200 (`@HttpCode(200)`, as `mute`
 * does); today's `send` answers 201 and `read` 204. Chats never close or
 * time out (founder's rule): the v2 page calls neither `close` nor today's
 * `mute`.
 */
export const ADMIN_V2_INBOX_PATH = "/admin/customer-inbox";

export const ADMIN_V2_INBOX_THREAD_ACTIONS = [
  "unread",
  "following",
  "alerts",
  "block",
] as const;
export type AdminV2InboxThreadAction =
  (typeof ADMIN_V2_INBOX_THREAD_ACTIONS)[number];

export function adminV2InboxThreadPath(threadId: string): string {
  return `/admin/customer-inbox/${encodeURIComponent(threadId)}`;
}

/** Today's `link`, `send`, `read`, and the NEW thread actions. */
export function adminV2InboxThreadActionPath(
  threadId: string,
  action: AdminV2InboxThreadAction | "link" | "send" | "read",
): string {
  return `${adminV2InboxThreadPath(threadId)}/${action}`;
}

export function adminV2InboxPhotoPath(
  threadId: string,
  attachmentId: string,
): string {
  return `${adminV2InboxThreadPath(threadId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export function adminV2InboxMemberNotesPath(userId: string): string {
  return `/admin/customer-inbox/members/${encodeURIComponent(userId)}/notes`;
}

export function adminV2InboxMemberNotePath(
  userId: string,
  noteId: string,
): string {
  return `${adminV2InboxMemberNotesPath(userId)}/${encodeURIComponent(noteId)}`;
}

export const ADMIN_V2_INBOX_SAVED_REPLIES_PATH =
  "/admin/customer-inbox/saved-replies";

export function adminV2InboxSavedReplyPath(replyId: string): string {
  return `${ADMIN_V2_INBOX_SAVED_REPLIES_PATH}/${encodeURIComponent(replyId)}`;
}

export const ADMIN_V2_INBOX_SEARCH_MAX_LENGTH = 100;
export const ADMIN_V2_INBOX_PREVIEW_MAX_LENGTH = 120;
export const ADMIN_V2_INBOX_BLOCK_REASON_MAX_LENGTH = 500;
export const ADMIN_V2_INBOX_NOTE_MAX_LENGTH = 1000;
export const ADMIN_V2_INBOX_SAVED_REPLY_TITLE_MAX_LENGTH = 60;
/** The words of a saved reply: a staff reply's limit, so a saved reply always sends. */
export const ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH =
  SUPPORT_STAFF_TEXT_MAX;
export const ADMIN_V2_INBOX_SAVED_REPLIES_MAX = 100;
/** How long a photo link works. */
export const ADMIN_V2_INBOX_PHOTO_URL_TTL_SECONDS = 300;

/** NEW error code; #4273 adds it to `SUPPORT_CHAT_ERROR_CODES`, which the filter allowlists. */
export const ADMIN_V2_INBOX_BLOCK_FORBIDDEN_CODE = "THREAD_BLOCK_FORBIDDEN";
export const ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE =
  "Only in-app chats can be blocked. LINE and Messenger messages always reach the inbox.";
export const ADMIN_V2_INBOX_SEARCH_MESSAGE = "Search with 1 to 100 characters.";
/**
 * 503: a search (the list or its side-menu counts) ran past its time cap.
 * The page keeps the search and stops polling until the admin changes it.
 */
export const ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE =
  "The search took too long. Add more of the name, ID or words and try again.";
export const ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE =
  "Give a reason of 1 to 500 characters.";
export const ADMIN_V2_INBOX_NOTE_MESSAGE =
  "Write a note of 1 to 1000 characters.";
export const ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE =
  "Give the saved reply a title of 1 to 60 characters and words of 1 to 5000 characters.";
/** 409: the 101st saved reply. */
export const ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE =
  "There are 100 saved replies. Delete one to add another.";
export const ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE =
  "Support thread not found.";
/** The NEW routes' 404 words; the API answers each with exactly these. */
export const ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE = "User not found.";
export const ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE = "Note not found.";
export const ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE =
  "Saved reply not found.";
export const ADMIN_V2_INBOX_PHOTO_NOT_FOUND_MESSAGE = "Photo not found.";

/** `GET /admin/customer-inbox?paged=1` query: today's keys plus NEW `search`. */
export interface AdminV2InboxListQuery {
  paged: "1";
  channel?: SupportChannel;
  status?: SupportThreadStatus;
  unanswered?: "1";
  cursor?: string;
  limit?: number;
  /**
   * NEW. 1 to 100 characters after trimming, with no NUL byte (else 400
   * `ADMIN_V2_INBOX_SEARCH_MESSAGE`), matched without case against the
   * member's name, the User ID, the LINE or Messenger ID and the last
   * message's words; applied before paging and inside the admin's markets.
   * The side-menu counts (`/summary`) apply it too, to every count, in one
   * pass. A search is capped at 5 s and answers 503
   * `ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE` past it. The access log keeps its
   * kind and length, never its words: the list's row names the members
   * shown, and each searched `/summary` read (#4273 slice 3) writes one row
   * naming the members whose chats it matched (at most
   * `SUPPORT_CHAT_PAGE_MAX`); counts without a search write none. An API
   * from before #4273 refuses the whole list with 400 when `search` is sent
   * (its query pipe forbids unknown keys).
   */
  search?: string;
}

export interface AdminV2InboxCsat {
  score: SupportCsatScore;
  reason: SupportCsatReason | null;
  at: string;
}

/** NEW. The newest message, for the list row. */
export interface AdminV2InboxLastMessage {
  direction: "inbound" | "outbound";
  kind: SupportMessageKind;
  /** Text only, at most 120 characters; "" for a photo with no words. */
  preview: string;
  hasPhotos: boolean;
  at: string;
}

/** NEW. A block: the member's new in-app messages are refused, with no end date. */
export interface AdminV2InboxBlock {
  reason: string;
  at: string;
  /** The admin who blocked, as Platform activity names admins. */
  byLabel: string;
}

/** One chat (today's thread fields) plus NEW keys; list rows and the thread view carry them. */
export interface AdminV2InboxThread {
  id: string;
  channel: SupportChannel;
  channelUserId: string;
  gogocashUserId: string | null;
  linked: boolean;
  linkedHow: string | null;
  status: SupportThreadStatus;
  lastInboundAt: string;
  messagingWindowEndsAt: string | null;
  lastMessageAt: string | null;
  memberLastReadAt: string | null;
  staffLastReadAt: string | null;
  closedAt: string | null;
  resolvedVia: SupportResolvedVia | null;
  csat: AdminV2InboxCsat | null;
  /** Today's pause (S14). The v2 page shows `block` instead. */
  supportBlockedUntil: string | null;
  /** NEW (#3667): null name for an unlinked chat. */
  memberName: AdminV2MemberName;
  /** NEW. */
  lastMessage: AdminV2InboxLastMessage | null;
  /** NEW. The last topic the member picked in the app; null otherwise. */
  topic: SupportTopic | null;
  /** NEW. A member message no admin has opened, or "Mark as unread". Opening the chat (today's `read`) clears it. */
  unread: boolean;
  /** NEW. "Mark as following", shared by the team. */
  following: boolean;
  /** NEW. Alerts off: no new-message alert; the member can still write and the chat stays in Waiting. */
  alertsMuted: boolean;
  /** NEW. In-app chats only; null when not blocked. */
  block: AdminV2InboxBlock | null;
}

export interface AdminV2InboxThreadPage {
  items: AdminV2InboxThread[];
  next_cursor: string | null;
}

/** NEW on each message: its photos. */
export interface AdminV2InboxAttachment {
  id: string;
  width: number;
  height: number;
  contentType: string;
}

export interface AdminV2InboxMessageContext {
  type: SupportContextType;
  refId: string;
  snapshot: Record<string, unknown> | null;
}

/** One message (today's `serializeMessage`). NEW: `attachments`. */
export interface AdminV2InboxMessage {
  id: string;
  direction: "inbound" | "outbound";
  body: string;
  createdAt: string;
  sentByAdminId: string | null;
  kind: SupportMessageKind;
  systemCode: string | null;
  systemVars: Record<string, unknown> | null;
  topic: SupportTopic | null;
  context: AdminV2InboxMessageContext | null;
  outcome: SupportSelfServeOutcome | null;
  attachmentIds: string[];
  senderDisplayName: string | null;
  deliveryKind: SupportDeliveryKind | null;
  deliveryState: SupportDeliveryState;
  attachments: AdminV2InboxAttachment[];
}

export interface AdminV2InboxLastConversion {
  status: string;
  at: string | null;
}

/** The member card (today's thread snapshot). */
export interface AdminV2InboxSnapshot {
  linked: boolean;
  country: string | null;
  lastConversion: AdminV2InboxLastConversion | null;
  openMissingOrders: number;
}

/** `GET /admin/customer-inbox/:threadId?paged=1`. */
export interface AdminV2InboxThreadView {
  thread: AdminV2InboxThread;
  messages: AdminV2InboxMessage[];
  snapshot: AdminV2InboxSnapshot;
  next_before: string | null;
}

/**
 * Today's `send` body (`SendSupportReplyDto`): `body` 1 to 5000 characters
 * (`SUPPORT_STAFF_TEXT_MAX`; only spaces answers 400 "Reply body is
 * required."); `client_request_id` a UUID v4, made once per compose and
 * reused on retry (else 400 "client_request_id must be a UUID").
 */
export interface AdminV2InboxSendRequest {
  body: string;
  client_request_id?: string;
}

/** Today's `send` answer (201) plus NEW `deliveredVia`. */
export interface AdminV2InboxSendResult {
  ok: true;
  providerMessageId: string;
  messageId: string;
  deliveryState: SupportDeliveryState;
  duplicate: boolean;
  /**
   * NEW, and present only when the reply did not go to the chat's own
   * channel: for a Messenger chat past Meta's reply window that is linked to a
   * member (D10), the member's in-app chat while in-app chat is on
   * (`SUPPORT_CHAT_ENABLED`; made if the member has none), else the member's
   * newest linked LINE chat (`"line_oa"`). The reply is also recorded on the
   * Messenger chat, which leaves Waiting. Only when neither is possible (an
   * unlinked chat, or in-app chat off and no linked LINE chat) is the reply
   * refused with today's 403. An ordinary reply carries no `deliveredVia`.
   * The mock models the in-app route only.
   */
  deliveredVia?: SupportChannel;
}

/** Today's `link` body. */
export interface AdminV2InboxLinkRequest {
  userId: string;
}

/** NEW `POST :threadId/unread`, no body, 200. */
export interface AdminV2InboxUnreadResponse {
  ok: true;
  unread: true;
}

/** NEW `POST :threadId/following`, 200. */
export interface AdminV2InboxFollowingRequest {
  following: boolean;
}

export interface AdminV2InboxFollowingResponse {
  ok: true;
  following: boolean;
}

/** NEW `POST :threadId/alerts`, 200. */
export interface AdminV2InboxAlertsRequest {
  muted: boolean;
}

export interface AdminV2InboxAlertsResponse {
  ok: true;
  alertsMuted: boolean;
}

/**
 * NEW `POST :threadId/block` (200) and `DELETE :threadId/block` (200, `block`
 * null). In-app chats only: other channels answer 409
 * `THREAD_BLOCK_FORBIDDEN`. Replaces today's `mute` on the v2 page. `reason`:
 * 1 to 500 characters after trimming (else 400
 * `ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE`); it is free text about a member, so
 * it is never logged (the activity event keeps its length only).
 */
export interface AdminV2InboxBlockRequest {
  reason: string;
}

export interface AdminV2InboxBlockResponse {
  ok: true;
  block: AdminV2InboxBlock | null;
}

/** NEW. A note for admins about a member, seen in all their chats. */
export interface AdminV2InboxNote {
  id: string;
  userId: string;
  text: string;
  createdAt: string;
  authorId: string;
  /** The author as Platform activity names admins. */
  authorLabel: string;
}

/**
 * NEW `GET members/:userId/notes`, newest first. A member who is unknown, or
 * outside the admin's markets, answers 404
 * `ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE`.
 */
export interface AdminV2InboxNotesResponse {
  items: AdminV2InboxNote[];
}

/**
 * NEW `POST members/:userId/notes` body: `text` 1 to 1000 characters after
 * trimming (else 400 `ADMIN_V2_INBOX_NOTE_MESSAGE`); 201 with the note. A
 * member who is unknown, or outside the admin's markets, answers 404
 * `ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE`.
 */
export interface AdminV2InboxNoteRequest {
  text: string;
}

/**
 * NEW `DELETE members/:userId/notes/:noteId` and `DELETE saved-replies/:id`
 * answer. An unknown id answers 404 `ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE`
 * or `ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE`; a member outside the
 * admin's markets, 404 `ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE`.
 */
export interface AdminV2InboxOkResponse {
  ok: true;
}

/** NEW. A saved reply, shared by the team. */
export interface AdminV2InboxSavedReply {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
  updatedByLabel: string;
}

/** NEW `GET saved-replies`, by title. */
export interface AdminV2InboxSavedRepliesResponse {
  items: AdminV2InboxSavedReply[];
}

/**
 * NEW `POST saved-replies` (201) and `PUT saved-replies/:id` (200) body:
 * `title` 1 to 60 and `body` 1 to 5000 characters, both after trimming (else
 * 400 `ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE`). The 101st answers 409
 * `ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE`. These writes and `DELETE
 * saved-replies/:id` are head office only: a country admin or a region lead
 * gets 403 `GLOBAL_SETTING_COUNTRY_SCOPED`, as the global settings do.
 */
export interface AdminV2InboxSavedReplyRequest {
  title: string;
  body: string;
}

/**
 * NEW `GET :threadId/attachments/:attachmentId`: a short-lived link, each
 * view logged as a personal-data read. A photo not in that chat answers 404
 * `ADMIN_V2_INBOX_PHOTO_NOT_FOUND_MESSAGE`; a chat outside the admin's
 * markets answers 404 like a missing chat.
 */
export interface AdminV2InboxPhotoLink {
  url: string;
  expiresAt: string;
}
