"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import ProductAccessSection from "./ProductAccessSection";
import {
  PRODUCT_ACCESS_KEY,
  PRODUCTS,
  productCountries,
  statusOf,
} from "./productAccessModel";

const SUBTITLE =
  "Who can use GoGoSpend and GoGoCompare. A country must be switched on in Markets, and the member must be allowed here. An empty list means nobody.";

const LOAD_FALLBACK = "The server did not answer. Try again in a moment.";

/**
 * Product access (redesign tab 29, #4215). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=product-access.
 *
 * The classic page's reads and writes: GET `/admin/product-access` (mode and
 * list count per product, the GoGoCompare API brake), GET `/admin/app-chrome`
 * (the countries where each product is on; changed on Markets, read only
 * here), and the list per product. Writes are Super Admin on the API, so
 * any other role that reaches the page gets no edit or decision control.
 * Today the edge gates /product-access to `adminUsers:manage` (Super Admin,
 * or a custom role that holds it, whose reads the API refuses with 403).
 */
export default function ProductAccessPage() {
  const { apiRole, ready } = usePermissions();
  // The API's `@Roles('superadmin')` with no permission: either vocabulary
  // of Super Admin passes, and a custom role is refused.
  const canEdit = meetsApiRoleFloor(apiRole, "superadmin");
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // The browser client keeps reads 30 minutes and does not read again on
  // mount. The countries change on Markets, one link away, and the 1B
  // question names them, so every visit reads again.
  const accessQuery = useQuery({
    queryKey: PRODUCT_ACCESS_KEY,
    queryFn: () => apiClient.getProductAccess(),
    retry: false,
    refetchOnMount: "always",
  });
  const chromeQuery = useQuery({
    queryKey: [...PRODUCT_ACCESS_KEY, "countries"],
    queryFn: () => apiClient.getAppChrome(),
    retry: false,
    refetchOnMount: "always",
  });

  // A refusal reads the same on a second try, so it gets no Try again.
  const refused = [accessQuery.error, chromeQuery.error].find(
    (error) => statusOf(error) === 403,
  );

  let body;
  if (
    !ready ||
    accessQuery.isPending ||
    chromeQuery.isPending ||
    // Cached data from an earlier visit is not drawn until this visit's
    // read lands, so the page never names countries that have moved.
    !accessQuery.isFetchedAfterMount ||
    !chromeQuery.isFetchedAfterMount
  ) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading product access"
      />
    );
  } else if (refused) {
    body = (
      <p role="alert" className="text-ggc-body text-ggc-danger m-0">
        {`Could not load product access. ${getApiErrorMessage(
          refused,
          "The server refused it.",
        )}`}
      </p>
    );
  } else if (accessQuery.isError || chromeQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="product access"
        reason={getApiErrorMessage(
          accessQuery.error ?? chromeQuery.error,
          LOAD_FALLBACK,
        )}
        onRetry={() => {
          if (accessQuery.isError) void accessQuery.refetch();
          if (chromeQuery.isError) void chromeQuery.refetch();
        }}
      />
    );
  } else {
    const access = accessQuery.data;
    const chrome = chromeQuery.data.chrome;
    body = (
      <>
        {!canEdit ? (
          <Notice tone="rule">
            Read only. Changing who can use GoGoSpend and GoGoCompare needs a
            Super Admin.
          </Notice>
        ) : null}
        {PRODUCTS.map((product) => (
          <ProductAccessSection
            key={product}
            product={product}
            mode={access[product].mode}
            listCount={access[product].grant_count}
            countries={productCountries(chrome, product)}
            apiBrakeOn={
              product === "compare" ? access.compare.api_brake_on : undefined
            }
            canEdit={canEdit}
            onDone={setToast}
          />
        ))}
      </>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      <PageHeader title="Product access" icon="lock" subtitle={SUBTITLE} />
      {body}
      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
