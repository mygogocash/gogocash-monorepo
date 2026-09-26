import { secureRandomUUID } from "@mobile/security/secureRandomId";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";
import type { MobileSessionIdentity } from "@mobile/auth/session";

import type {
  CustomerCart,
  CustomerCatalogHome,
  CustomerCatalogProduct,
  CustomerCheckoutSession,
  CustomerOrder,
} from "./types";

export async function getCatalogHome() {
  const client = await getRequiredClient();
  return client.get<CustomerCatalogHome>("/catalog/home");
}

export async function getCatalogProduct(slug: string) {
  const client = await getRequiredClient();
  return client.get<CustomerCatalogProduct>(
    `/catalog/products/${encodeURIComponent(slug)}`,
  );
}

export async function getCommerceCart(requestIdentity: MobileSessionIdentity) {
  const client = await getRequiredClient();
  return client.get<CustomerCart>("/commerce/cart", {
    expectedSessionIdentity: requestIdentity,
  });
}

export async function addCommerceCartItem(
  productId: string,
  variantSku: string,
  quantity: number,
  requestIdentity: MobileSessionIdentity,
) {
  const client = await getRequiredClient();
  return client.post<CustomerCart>(
    "/commerce/cart/items",
    {
      product_id: productId,
      variant_sku: variantSku,
      quantity,
    },
    undefined,
    { expectedSessionIdentity: requestIdentity },
  );
}

export async function createCommerceCheckoutSession(
  requestIdentity: MobileSessionIdentity,
) {
  const client = await getRequiredClient();
  return client.post<CustomerCheckoutSession>(
    "/commerce/checkout/session",
    {
      // CSPRNG via expo-crypto (Hermes has no `crypto` global).
      idempotency_key: `mobile-${secureRandomUUID()}`,
    },
    undefined,
    { expectedSessionIdentity: requestIdentity },
  );
}

export async function getCommerceOrders(
  requestIdentity: MobileSessionIdentity,
) {
  const client = await getRequiredClient();
  return client.get<CustomerOrder[]>("/commerce/orders", {
    expectedSessionIdentity: requestIdentity,
  });
}

async function getRequiredClient() {
  const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
  if (!client) {
    throw new Error("Mobile API client is not available.");
  }
  return client;
}
