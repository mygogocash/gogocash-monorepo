/**
 * Admin redesign v2 Phase 6 pages (#4380): typed calls for the routes in
 * `packages/contracts/src/admin-v2-settings-inbox-store.ts`. Mock mode
 * answers from `@/lib/mockAdminV2SettingsInboxStore`. Errors are not caught:
 * the page shows `error.response.data.message`; a stale stock save carries
 * `code` and `current_stock` there.
 */
import client from "@/lib/axios/client";
import {
  ADMIN_V2_CATALOG_PRODUCTS_PATH,
  ADMIN_V2_COMMERCE_ORDERS_PATH,
  ADMIN_V2_EMAIL_CATALOG_PATH,
  ADMIN_V2_INBOX_PATH,
  ADMIN_V2_INBOX_SAVED_REPLIES_PATH,
  ADMIN_V2_LEGAL_DOCUMENTS_PATH,
  ADMIN_V2_ROLES_PATH,
  ADMIN_V2_SHOP_SLUG_CHECK_PATH,
  adminV2CatalogProductPath,
  adminV2CommerceOrderStatusPath,
  adminV2EmailPreviewPath,
  adminV2InboxMemberNotePath,
  adminV2InboxMemberNotesPath,
  adminV2InboxPhotoPath,
  adminV2InboxSavedReplyPath,
  adminV2InboxThreadActionPath,
  adminV2InboxThreadPath,
  adminV2RolePath,
  type AdminV2CatalogProduct,
  type AdminV2CatalogProductsQuery,
  type AdminV2CatalogProductStockSave,
  type AdminV2CommerceOrder,
  type AdminV2CommerceOrdersQuery,
  type AdminV2CommerceOrderStatusRequest,
  type AdminV2EmailCatalogResponse,
  type AdminV2EmailPreview,
  type AdminV2EmailPreviewQuery,
  type AdminV2InboxAlertsRequest,
  type AdminV2InboxAlertsResponse,
  type AdminV2InboxBlockRequest,
  type AdminV2InboxBlockResponse,
  type AdminV2InboxFollowingRequest,
  type AdminV2InboxFollowingResponse,
  type AdminV2InboxListQuery,
  type AdminV2InboxNote,
  type AdminV2InboxNoteRequest,
  type AdminV2InboxNotesResponse,
  type AdminV2InboxOkResponse,
  type AdminV2InboxPhotoLink,
  type AdminV2InboxSavedRepliesResponse,
  type AdminV2InboxSavedReply,
  type AdminV2InboxSavedReplyRequest,
  type AdminV2InboxSendRequest,
  type AdminV2InboxSendResult,
  type AdminV2InboxThreadPage,
  type AdminV2InboxThreadView,
  type AdminV2InboxUnreadResponse,
  type AdminV2LegalDocumentsResponse,
  type AdminV2Role,
  type AdminV2RoleCreateRequest,
  type AdminV2RoleDeleteResponse,
  type AdminV2RolesResponse,
  type AdminV2RoleUpdateRequest,
  type AdminV2ShopSlugCheck,
  type AdminV2ShopSlugCheckQuery,
} from "@gogocash/contracts";

export async function getStoreOrders(
  query: AdminV2CommerceOrdersQuery = {},
): Promise<AdminV2CommerceOrder[]> {
  const { data } = await client.get<AdminV2CommerceOrder[]>(
    ADMIN_V2_COMMERCE_ORDERS_PATH,
    { params: query },
  );
  return data;
}

export async function setStoreOrderStatus(
  orderId: string,
  body: AdminV2CommerceOrderStatusRequest,
): Promise<AdminV2CommerceOrder> {
  const { data } = await client.put<AdminV2CommerceOrder>(
    adminV2CommerceOrderStatusPath(orderId),
    body,
  );
  return data;
}

export async function getCatalogProducts(
  query: AdminV2CatalogProductsQuery = {},
): Promise<AdminV2CatalogProduct[]> {
  const { data } = await client.get<AdminV2CatalogProduct[]>(
    ADMIN_V2_CATALOG_PRODUCTS_PATH,
    { params: query },
  );
  return data;
}

export async function saveCatalogProductStock(
  productId: string,
  body: AdminV2CatalogProductStockSave,
): Promise<AdminV2CatalogProduct> {
  const { data } = await client.put<AdminV2CatalogProduct>(
    adminV2CatalogProductPath(productId),
    body,
  );
  return data;
}

export async function checkShopSlug(
  query: AdminV2ShopSlugCheckQuery,
): Promise<AdminV2ShopSlugCheck> {
  const { data } = await client.get<AdminV2ShopSlugCheck>(
    ADMIN_V2_SHOP_SLUG_CHECK_PATH,
    { params: query },
  );
  return data;
}

export async function getLegalLibrary(): Promise<AdminV2LegalDocumentsResponse> {
  const { data } = await client.get<AdminV2LegalDocumentsResponse>(
    ADMIN_V2_LEGAL_DOCUMENTS_PATH,
  );
  return data;
}

export async function getRoleList(): Promise<AdminV2RolesResponse> {
  const { data } = await client.get<AdminV2RolesResponse>(ADMIN_V2_ROLES_PATH);
  return data;
}

export async function createCustomRole(
  body: AdminV2RoleCreateRequest,
): Promise<AdminV2Role> {
  const { data } = await client.post<AdminV2Role>(ADMIN_V2_ROLES_PATH, body);
  return data;
}

export async function updateCustomRole(
  roleId: string,
  body: AdminV2RoleUpdateRequest,
): Promise<AdminV2Role> {
  const { data } = await client.put<AdminV2Role>(adminV2RolePath(roleId), body);
  return data;
}

export async function deleteCustomRole(
  roleId: string,
): Promise<AdminV2RoleDeleteResponse> {
  const { data } = await client.delete<AdminV2RoleDeleteResponse>(
    adminV2RolePath(roleId),
  );
  return data;
}

export async function getEmailCatalog(): Promise<AdminV2EmailCatalogResponse> {
  const { data } = await client.get<AdminV2EmailCatalogResponse>(
    ADMIN_V2_EMAIL_CATALOG_PATH,
  );
  return data;
}

/**
 * #5723 (email slice 2.2): `GET /admin/emails/templates/:key/preview`, one
 * message as a send renders it from fixed sample values. The HTML goes into a
 * sandboxed frame only.
 */
export async function getEmailPreview(
  key: string,
  query: Required<AdminV2EmailPreviewQuery>,
): Promise<AdminV2EmailPreview> {
  const { data } = await client.get<AdminV2EmailPreview>(
    adminV2EmailPreviewPath(key),
    { params: { locale: query.locale, format: query.format } },
  );
  return data;
}

/**
 * `GET /admin/customer-inbox?paged=1`: one page of chats, newest first.
 * `search` needs an API with #4273 slice 1; an older API refuses the list
 * with 400.
 */
export async function getInboxThreads(
  query: Omit<AdminV2InboxListQuery, "paged"> = {},
): Promise<AdminV2InboxThreadPage> {
  const params: AdminV2InboxListQuery = { ...query, paged: "1" };
  const { data } = await client.get<AdminV2InboxThreadPage>(
    ADMIN_V2_INBOX_PATH,
    { params },
  );
  return data;
}

/** `GET /admin/customer-inbox/:threadId?paged=1`: newest messages, older through `before`. */
export async function getInboxThread(
  threadId: string,
  query: { before?: string; limit?: number } = {},
): Promise<AdminV2InboxThreadView> {
  const { data } = await client.get<AdminV2InboxThreadView>(
    adminV2InboxThreadPath(threadId),
    { params: { ...query, paged: "1" } },
  );
  return data;
}

export async function markInboxThreadUnread(
  threadId: string,
): Promise<AdminV2InboxUnreadResponse> {
  const { data } = await client.post<AdminV2InboxUnreadResponse>(
    adminV2InboxThreadActionPath(threadId, "unread"),
  );
  return data;
}

export async function setInboxThreadFollowing(
  threadId: string,
  body: AdminV2InboxFollowingRequest,
): Promise<AdminV2InboxFollowingResponse> {
  const { data } = await client.post<AdminV2InboxFollowingResponse>(
    adminV2InboxThreadActionPath(threadId, "following"),
    body,
  );
  return data;
}

export async function setInboxThreadAlerts(
  threadId: string,
  body: AdminV2InboxAlertsRequest,
): Promise<AdminV2InboxAlertsResponse> {
  const { data } = await client.post<AdminV2InboxAlertsResponse>(
    adminV2InboxThreadActionPath(threadId, "alerts"),
    body,
  );
  return data;
}

export async function blockInboxThread(
  threadId: string,
  body: AdminV2InboxBlockRequest,
): Promise<AdminV2InboxBlockResponse> {
  const { data } = await client.post<AdminV2InboxBlockResponse>(
    adminV2InboxThreadActionPath(threadId, "block"),
    body,
  );
  return data;
}

export async function unblockInboxThread(
  threadId: string,
): Promise<AdminV2InboxBlockResponse> {
  const { data } = await client.delete<AdminV2InboxBlockResponse>(
    adminV2InboxThreadActionPath(threadId, "block"),
  );
  return data;
}

/** Today's `read` (204): the chat is no longer unread. */
export async function markInboxThreadRead(threadId: string): Promise<void> {
  await client.post(adminV2InboxThreadActionPath(threadId, "read"));
}

export async function sendInboxReply(
  threadId: string,
  body: AdminV2InboxSendRequest,
): Promise<AdminV2InboxSendResult> {
  const { data } = await client.post<AdminV2InboxSendResult>(
    adminV2InboxThreadActionPath(threadId, "send"),
    body,
  );
  return data;
}

export async function getInboxPhotoLink(
  threadId: string,
  attachmentId: string,
): Promise<AdminV2InboxPhotoLink> {
  const { data } = await client.get<AdminV2InboxPhotoLink>(
    adminV2InboxPhotoPath(threadId, attachmentId),
  );
  return data;
}

export async function getInboxNotes(
  userId: string,
): Promise<AdminV2InboxNotesResponse> {
  const { data } = await client.get<AdminV2InboxNotesResponse>(
    adminV2InboxMemberNotesPath(userId),
  );
  return data;
}

export async function addInboxNote(
  userId: string,
  body: AdminV2InboxNoteRequest,
): Promise<AdminV2InboxNote> {
  const { data } = await client.post<AdminV2InboxNote>(
    adminV2InboxMemberNotesPath(userId),
    body,
  );
  return data;
}

export async function deleteInboxNote(
  userId: string,
  noteId: string,
): Promise<AdminV2InboxOkResponse> {
  const { data } = await client.delete<AdminV2InboxOkResponse>(
    adminV2InboxMemberNotePath(userId, noteId),
  );
  return data;
}

export async function getSavedReplies(): Promise<AdminV2InboxSavedRepliesResponse> {
  const { data } = await client.get<AdminV2InboxSavedRepliesResponse>(
    ADMIN_V2_INBOX_SAVED_REPLIES_PATH,
  );
  return data;
}

export async function addSavedReply(
  body: AdminV2InboxSavedReplyRequest,
): Promise<AdminV2InboxSavedReply> {
  const { data } = await client.post<AdminV2InboxSavedReply>(
    ADMIN_V2_INBOX_SAVED_REPLIES_PATH,
    body,
  );
  return data;
}

export async function updateSavedReply(
  replyId: string,
  body: AdminV2InboxSavedReplyRequest,
): Promise<AdminV2InboxSavedReply> {
  const { data } = await client.put<AdminV2InboxSavedReply>(
    adminV2InboxSavedReplyPath(replyId),
    body,
  );
  return data;
}

export async function deleteSavedReply(
  replyId: string,
): Promise<AdminV2InboxOkResponse> {
  const { data } = await client.delete<AdminV2InboxOkResponse>(
    adminV2InboxSavedReplyPath(replyId),
  );
  return data;
}
