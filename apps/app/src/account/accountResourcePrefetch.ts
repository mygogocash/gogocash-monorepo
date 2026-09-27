import type { QueryClient } from "@tanstack/react-query";

import {
  resolveCustomerAccountResourceEndpoint,
  resolveCustomerAccountResourceRequest,
} from "@mobile/account/customerAccountResourceEndpoints";
import type { CustomerAccountResourceId } from "@mobile/account/customerAccountResourceIds";
import { shouldFetchCustomerAccountResourceFromBackend } from "@mobile/account/customerAccountResourceEndpoints";
import {
  AUTH_SCOPED_CUSTOMER_ACCOUNT_RESOURCE_IDS,
  resolveCustomerAccountResourceQueryKey,
  resolveCustomerAccountResourceSessionScope,
} from "@mobile/account/customerAccountResourceQueryKey";
import { resolveCustomerAccountResourceQueryOptions } from "@mobile/account/customerAccountResourceQueryOptions";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import {
  resolveMobileSessionIdentity,
  type MobileSession,
} from "@mobile/auth/session";

const AUTHED_PREFETCH_RESOURCE_IDS = ["profile", "wallet"] as const satisfies readonly CustomerAccountResourceId[];

const PUBLIC_PREFETCH_RESOURCE_IDS = ["homeBanner", "topBrand", "landingRails", "brandCatalog"] as const satisfies readonly CustomerAccountResourceId[];

export const PUBLIC_CATALOG_REFETCH_RESOURCE_IDS = [
  "allBrandBanner",
  "allShopBanner",
  "homeBanner",
  "topBrand",
  "landingRails",
  "merchantCoupons",
  "brandCatalog",
  "categoryList",
  "catalog",
  "productDiscoveryBanner",
] as const satisfies readonly CustomerAccountResourceId[];

const PUBLIC_CATALOG_RESOURCE_ID_SET = new Set<string>(
  PUBLIC_CATALOG_REFETCH_RESOURCE_IDS,
);

async function prefetchResource(
  queryClient: QueryClient,
  apiUrl: string,
  accountDataSource: AccountDataSource,
  resourceId: CustomerAccountResourceId,
  session: Pick<MobileSession, "_id" | "access_token"> | null | undefined,
  catalogCountry: string,
): Promise<void> {
  if (
    !shouldFetchCustomerAccountResourceFromBackend({
      accountDataSource,
      apiUrl,
      enabled: true,
      resourceId,
    })
  ) {
    return;
  }

  const isAuthScoped = (
    AUTH_SCOPED_CUSTOMER_ACCOUNT_RESOURCE_IDS as readonly string[]
  ).includes(resourceId);
  const requestIdentity = resolveMobileSessionIdentity(session);
  const sessionScope = resolveCustomerAccountResourceSessionScope(
    resourceId,
    session,
  );
  if (isAuthScoped && (!requestIdentity || sessionScope === "anon")) {
    return;
  }

  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    return;
  }

  const endpoint = resolveCustomerAccountResourceEndpoint({ regionCode: catalogCountry, resourceId });
  const request = resolveCustomerAccountResourceRequest({ regionCode: catalogCountry, resourceId });
  const requestOptions = requestIdentity
    ? { expectedSessionIdentity: requestIdentity }
    : undefined;

  await queryClient.prefetchQuery({
    queryFn: async () =>
      request.method === "POST"
        ? client.post(request.path, request.body, undefined, requestOptions)
        : client.get(request.path, requestOptions),
    queryKey: resolveCustomerAccountResourceQueryKey({
      apiUrl,
      endpoint,
      regionCode: catalogCountry,
      resourceId,
      sessionScope,
    }),
    ...resolveCustomerAccountResourceQueryOptions(resourceId),
  });
}

export async function prefetchPublicHomeResources(
  queryClient: QueryClient,
  apiUrl: string,
  accountDataSource: AccountDataSource,
  catalogCountry: string,
  { includeDeals = false }: { includeDeals?: boolean } = {},
): Promise<void> {
  // V2 makes Deals a primary destination. Warm the same region-scoped query
  // as its screen so the first menu tap does not start a network waterfall.
  const resourceIds: readonly CustomerAccountResourceId[] = includeDeals
    ? [...PUBLIC_PREFETCH_RESOURCE_IDS, "publicCoupons"]
    : PUBLIC_PREFETCH_RESOURCE_IDS;
  await Promise.all(
    resourceIds.map((resourceId) =>
      prefetchResource(
        queryClient,
        apiUrl,
        accountDataSource,
        resourceId,
        null,
        catalogCountry,
      ),
    ),
  );
}

export async function prefetchAuthedAccountResources(
  queryClient: QueryClient,
  apiUrl: string,
  accountDataSource: AccountDataSource,
  session: Pick<MobileSession, "_id" | "access_token"> | null | undefined,
  catalogCountry: string,
): Promise<void> {
  await Promise.all(
    AUTHED_PREFETCH_RESOURCE_IDS.map((resourceId) =>
      prefetchResource(
        queryClient,
        apiUrl,
        accountDataSource,
        resourceId,
        session,
        catalogCountry,
      ),
    ),
  );
}

/** Refetch public catalog feeds when the app returns to foreground (native + web). */
export async function refetchPublicCatalogResources(
  queryClient: QueryClient,
  apiUrl: string,
  accountDataSource: AccountDataSource,
): Promise<void> {
  if (!apiUrl || accountDataSource !== "backend") {
    return;
  }

  await queryClient.refetchQueries({
    predicate: (query) => {
      const key = query.queryKey;
      return (
        Array.isArray(key) &&
        key[0] === "customer-account-resource" &&
        typeof key[1] === "string" &&
        PUBLIC_CATALOG_RESOURCE_ID_SET.has(key[1]) &&
        key[3] === apiUrl
      );
    },
    type: "active",
  });
}
