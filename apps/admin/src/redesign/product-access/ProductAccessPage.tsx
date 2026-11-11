"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import ErrorLine from "../ui/ErrorLine";
import Notice from "../ui/Notice";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import ProductAccessSection from "./ProductAccessSection";
import { PRODUCTS, apiBrakeFor, productCountries } from "./productAccessModel";
import { accessRead, countriesRead } from "./productAccessReads";
import { useQuestionGate } from "./questionGate";
import PageContainer from "../ui/PageContainer";

const SUBTITLE =
  "Who can use GoGoSpend and GoGoCompare. A country must be switched on in Markets, and the member must be allowed here. An empty list means nobody.";

const LIST_HREF = "/product-access";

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
 * Who can use each product is one setting for every country, so it is head
 * office's (founder decisions, 2 Nov 2026: #4215 item 1, then #5326): a
 * Super Admin who is a region lead or assigned to countries sees it read
 * only, and keeps Add and Remove. The server's own check is #5301 and #5326,
 * and the list following their countries #5302.
 */
export default function ProductAccessPage() {
  const { apiRole, canChangeGlobalSetting, isHq, ready } = usePermissions();
  // The API's `@Roles('superadmin')` with no permission: either vocabulary
  // of Super Admin passes, and a custom role is refused.
  const canEdit = meetsApiRoleFloor(apiRole, "superadmin");
  // Review r5 M1, then #5326: a head-office Super Admin only.
  const canChooseMode = canEdit && canChangeGlobalSetting;
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // Both products' questions and the Remove questions take turns.
  const questionGate = useQuestionGate();

  // The browser client keeps reads 30 minutes and does not read again on
  // mount or on focus. The countries change on Markets, one link away, so
  // every visit reads again, and so does every opening of the 1B question,
  // which names them (ProductAccessSection).
  const accessQuery = useQuery({ ...accessRead, refetchOnMount: "always" });
  const chromeQuery = useQuery({ ...countriesRead, refetchOnMount: "always" });

  // Cached data from an earlier visit is not drawn until this visit's reads
  // land, so the page never names countries that have moved. Once they have
  // landed the page stays drawn: a read that fails later, such as the one
  // after a saved write, shows above it instead of taking it away.
  const landed =
    accessQuery.isSuccess &&
    chromeQuery.isSuccess &&
    accessQuery.isFetchedAfterMount &&
    chromeQuery.isFetchedAfterMount;
  const [shown, setShown] = useState(false);
  if (landed && !shown) setShown(true);

  // A 403 wins over the other read: the kit draws only that refusal, with
  // no Try again, even when the other read is a 5xx (#5363, review r3 L3).
  const failure =
    [accessQuery.error, chromeQuery.error].find(isRefusal) ??
    accessQuery.error ??
    chromeQuery.error ??
    null;
  function readFailedAgain() {
    if (accessQuery.isError) void accessQuery.refetch();
    if (chromeQuery.isError) void chromeQuery.refetch();
  }
  // The line stays mounted from the first paint, so a wait's words arrive
  // in a status that was already there. The loading shape shares that branch.
  const initialFailed =
    ready &&
    failure != null &&
    accessQuery.isFetchedAfterMount &&
    chromeQuery.isFetchedAfterMount;

  const access = accessQuery.data;
  const chrome = chromeQuery.data?.chrome;
  let body;
  if (ready && (shown || landed) && access && chrome) {
    body = (
      <>
        <ErrorLine
          error={failure}
          op="read"
          about="Could not load product access again."
          onRetry={readFailedAgain}
          onReload={readFailedAgain}
          listHref={LIST_HREF}
        />
        {!canEdit ? (
          <Notice tone="rule">
            Read only. Changing who can use GoGoSpend and GoGoCompare needs a
            Super Admin.
          </Notice>
        ) : null}
        {canEdit && !canChooseMode ? (
          <Notice tone="rule">
            Who can use each product is set by head office for every country, so
            it is read only here. You can still add and remove members on a
            product&apos;s list.
          </Notice>
        ) : null}
        {PRODUCTS.map((product) => (
          <ProductAccessSection
            key={product}
            product={product}
            mode={access[product].mode}
            listCount={access[product].grant_count}
            countsYourCountries={!isHq}
            countries={productCountries(chrome, product)}
            apiBrakeOn={apiBrakeFor(access, product)}
            canEdit={canEdit}
            canChooseMode={canChooseMode}
            gate={questionGate}
            readFailing={Boolean(failure)}
            onDone={setToast}
          />
        ))}
      </>
    );
  } else {
    body = (
      <>
        {initialFailed ? null : (
          <StateBlock
            variant="loading"
            shape="rows"
            count={4}
            label="Loading product access"
          />
        )}
        <ErrorLine
          error={initialFailed ? failure : null}
          op="read"
          about="Could not load product access."
          onRetry={readFailedAgain}
          onReload={readFailedAgain}
          listHref={LIST_HREF}
        />
      </>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader title="Product access" icon="lock" subtitle={SUBTITLE} />
      {body}
      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}
