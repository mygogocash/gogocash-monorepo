"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { usePermissions } from "@/hooks/usePermissions";
import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { ResponseFee } from "@/types/api";

import PageHeader from "../PageHeader";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import CashbackFeeSection from "./CashbackFeeSection";
import FeeChangeHistory, { FEE_HISTORY_QUERY_KEY } from "./FeeChangeHistory";
import ProcessingTimeSection from "./ProcessingTimeSection";
import WithdrawalFeeSection from "./WithdrawalFeeSection";
import { summaryTotals, toFeeStructure } from "./feeModel";
import PageContainer from "../ui/PageContainer";

const FEE_STRUCTURE_QUERY_KEY = ["admin", "fee-structure"] as const;
/** `useSystemFeePercent`'s cache: the brand editors read the cashback fee from it. */
const SYSTEM_FEE_PERCENT_QUERY_KEY = ["admin", "system-fee-percent"] as const;

type SectionKey = "cashback" | "withdrawal" | "processing";

const SECTION_NAMES: Record<SectionKey, string> = {
  cashback: "cashback fee",
  withdrawal: "withdrawal fee",
  processing: "withdrawal processing time",
};

/**
 * Fee structure (redesign tab 8; boards 8A, 8B, 8C). The one fee record for
 * every brand and withdrawal: three summary frames, the Cashback fee and
 * Withdrawal fee sections, the withdrawal processing time when the API carries
 * it, each with its own Edit, and the change history.
 *
 * Same data and rules as the old Fee Structure form: `GET
 * /admin/get-fee-rate` to read, `PATCH /admin/update-fee-rate/:id` to save.
 * Edit needs what the server needs: a Super Admin with the `fee:manage`
 * permission on a worldwide (HQ) account. Everyone else sees the page read only.
 */
export default function FeeStructurePage() {
  const { apiRole, can, canMutateGlobal } = usePermissions();
  // `PATCH /admin/update-fee-rate/:id` is `@Roles('superadmin')` with
  // `fee:manage`: an Admin or a custom role holding fee:manage is still
  // refused (roles.guard.ts), so Edit is a head-office Super Admin's (#6548).
  const mayEdit =
    canMutateGlobal && can("fee:manage") && isSuperadminApiRole(apiRole);
  const queryClient = useQueryClient();
  const feeQuery = useQuery({
    queryKey: FEE_STRUCTURE_QUERY_KEY,
    queryFn: () => apiClient.getFee(),
  });
  const [editing, setEditing] = useState<SectionKey | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const record = feeQuery.data?.[0];
  const fee = useMemo(() => (record ? toFeeStructure(record) : null), [record]);

  function open(section: SectionKey) {
    setSaved(null);
    setEditing(section);
  }

  function onSaved(message: string, savedRecord: ResponseFee | null) {
    if (savedRecord) {
      queryClient.setQueryData(FEE_STRUCTURE_QUERY_KEY, [savedRecord]);
    }
    setEditing(null);
    setSaved(message);
    void queryClient.invalidateQueries({ queryKey: FEE_STRUCTURE_QUERY_KEY });
    void queryClient.invalidateQueries({
      queryKey: SYSTEM_FEE_PERCENT_QUERY_KEY,
    });
    void queryClient.invalidateQueries({ queryKey: FEE_HISTORY_QUERY_KEY });
  }

  const blockedReason = (section: SectionKey) =>
    editing && editing !== section
      ? `Save or cancel the ${SECTION_NAMES[editing]} first`
      : undefined;

  let body;
  if (feeQuery.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="frames"
        count={3}
        label="Loading the fee structure"
      />
    );
  } else if (feeQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="fee structure"
        reason={getApiErrorMessage(
          feeQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void feeQuery.refetch()}
      />
    );
  } else if (!fee) {
    body = (
      <Notice tone="rule">
        The server returned no fee record. Wallets and withdrawals need one; ask
        engineering to restore it before changing fees.
      </Notice>
    );
  } else {
    body = (
      <>
        <SummaryFrames totals={summaryTotals(fee)} />
        {saved ? <Notice tone="confirmation">{saved}</Notice> : null}
        <CashbackFeeSection
          fee={fee}
          canEdit={mayEdit}
          editing={editing === "cashback"}
          editBlockedReason={blockedReason("cashback")}
          onEdit={() => open("cashback")}
          onCancel={() => setEditing(null)}
          onSaved={onSaved}
        />
        <WithdrawalFeeSection
          fee={fee}
          canEdit={mayEdit}
          editing={editing === "withdrawal"}
          editBlockedReason={blockedReason("withdrawal")}
          onEdit={() => open("withdrawal")}
          onCancel={() => setEditing(null)}
          onSaved={onSaved}
        />
        {fee.processingDays ? (
          <ProcessingTimeSection
            fee={fee}
            processingDays={fee.processingDays}
            canEdit={mayEdit}
            editing={editing === "processing"}
            editBlockedReason={blockedReason("processing")}
            onEdit={() => open("processing")}
            onCancel={() => setEditing(null)}
            onSaved={onSaved}
          />
        ) : null}
        <FeeChangeHistory />
      </>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Fee structure"
        icon="receipt"
        subtitle="One set of fees for every brand and withdrawal. A saved change applies at once."
      />
      {!mayEdit ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Only a head-office Super Admin can change fees
        </p>
      ) : null}
      {body}
    </PageContainer>
  );
}
