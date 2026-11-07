"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import Notice from "../ui/Notice";
import { isRefusal } from "../ui/refusal";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import ProductAccessSection from "./ProductAccessSection";
import { PRODUCTS, apiBrakeFor, productCountries } from "./productAccessModel";
import { accessRead, countriesRead } from "./productAccessReads";
import { useQuestionGate } from "./questionGate";
import PageContainer from "../ui/PageContainer";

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

  const failure = accessQuery.error ?? chromeQuery.error;
  // A refusal reads the same on a second try, so it gets no Try again: the
  // kit's RefusalLine, the server's words in grey (#5363). When a Try again
  // comes back refused, focus moves to those words, never the page body.
  const refused = [accessQuery.error, chromeQuery.error].find(isRefusal);
  const { ref: refusalRef, retried } = useRefusalFocus(Boolean(refused));
  function readFailedAgain() {
    retried();
    if (accessQuery.isError) void accessQuery.refetch();
    if (chromeQuery.isError) void chromeQuery.refetch();
  }
  function failureBlock(what: string) {
    if (refused) return <RefusalLine ref={refusalRef} error={refused} />;
    return (
      <StateBlock
        variant="error"
        what={what}
        reason={getApiErrorMessage(failure, LOAD_FALLBACK)}
        onRetry={readFailedAgain}
      />
    );
  }

  const access = accessQuery.data;
  const chrome = chromeQuery.data?.chrome;
  let body;
  if (ready && (shown || landed) && access && chrome) {
    body = (
      <>
        {failure ? failureBlock("product access again") : null}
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
  } else if (
    ready &&
    failure &&
    accessQuery.isFetchedAfterMount &&
    chromeQuery.isFetchedAfterMount
  ) {
    body = failureBlock("product access");
  } else {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading product access"
      />
    );
  }

  return (
    <PageContainer width="reading">
      <PageHeader title="Product access" icon="lock" subtitle={SUBTITLE} />
      {body}
      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}
