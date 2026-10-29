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
  ADMIN_V2_LEGAL_DOCUMENTS_PATH,
  ADMIN_V2_ROLES_PATH,
  ADMIN_V2_SHOP_SLUG_CHECK_PATH,
  adminV2CatalogProductPath,
  adminV2CommerceOrderStatusPath,
  adminV2RolePath,
  type AdminV2CatalogProduct,
  type AdminV2CatalogProductsQuery,
  type AdminV2CatalogProductStockSave,
  type AdminV2CommerceOrder,
  type AdminV2CommerceOrdersQuery,
  type AdminV2CommerceOrderStatusRequest,
  type AdminV2EmailCatalogResponse,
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
