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
 * - BE-21 (#4262): each transactional message's English and Thai words.
 * - BE-08 (#4273), the Customer inbox, is added by a second change.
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
   * Today the API rebuilds every variant from what is sent: `reserved_quantity`
   * 0, unsent `title`, `attributes`, `image_url` dropped, `active` true. NEW
   * (#4369 D1, owner decision open): the save keeps each stored SKU's
   * `reserved_quantity` and every field not sent, and answers 409 rather than
   * drop a SKU whose `reserved_quantity` is above 0. Pages must not send
   * `variants` before that lands.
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
 * with the role (`adminCount` 0).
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
 */
export interface AdminV2RoleUpdateRequest {
  label?: string;
  description?: string;
  permissions?: string[];
}

/**
 * NEW `DELETE /admin/roles/:id` answer. A built-in role answers 400; an
 * unknown id 404; a role any admin holds 409 `ADMIN_V2_ROLE_IN_USE_MESSAGE`,
 * so nobody's access changes silently.
 */
export interface AdminV2RoleDeleteResponse {
  ok: true;
  id: string;
}

/* ---------- BE-21 (#4262): transactional message words (page 79) ---------- */

/** Today's route: `viewer` + `notification:view`. NEW: `words` on every event. */
export const ADMIN_V2_EMAIL_CATALOG_PATH = "/admin/emails/catalog";

export const ADMIN_V2_EMAIL_CATEGORIES = [
  "money",
  "rewards",
  "security",
] as const;
export type AdminV2EmailCategory = (typeof ADMIN_V2_EMAIL_CATEGORIES)[number];

export const ADMIN_V2_EMAIL_CHANNELS = ["email", "push", "line"] as const;
export type AdminV2EmailChannel = (typeof ADMIN_V2_EMAIL_CHANNELS)[number];

/** The languages page 79 shows. */
export const ADMIN_V2_EMAIL_WORD_LOCALES = ["en", "th"] as const;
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
  words: Record<AdminV2EmailWordLocale, AdminV2EmailWords>;
}

/** `GET /admin/emails/catalog`: every message, in the API catalog's order. */
export interface AdminV2EmailCatalogResponse {
  events: AdminV2EmailCatalogEvent[];
}
