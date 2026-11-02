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
 * every other role reads the page with no edit or decision control.
 */
export default function ProductAccessPage() {
  const { apiRole, ready } = usePermissions();
  // The API's `@Roles('superadmin')` with no permission: either vocabulary
  // of Super Admin passes, and a custom role is refused.
  const canEdit = meetsApiRoleFloor(apiRole, "superadmin");
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const accessQuery = useQuery({
    queryKey: PRODUCT_ACCESS_KEY,
    queryFn: () => apiClient.getProductAccess(),
    retry: false,
  });
  const chromeQuery = useQuery({
    queryKey: [...PRODUCT_ACCESS_KEY, "countries"],
    queryFn: () => apiClient.getAppChrome(),
    retry: false,
  });

  let body;
  if (!ready || accessQuery.isPending || chromeQuery.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading product access"
      />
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
