"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  clearStuckReservationRows,
  getStuckReservationRows,
} from "@/lib/api/adminV2ConversionsPartnersApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  AdminV2ClearStuckReservationsResponse,
  AdminV2StuckReservationRow,
} from "@gogocash/contracts";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, {
  type SummaryTotal,
  type SummaryType,
} from "../ui/SummaryFrames";
import { useAddressView } from "../ui/useAddressView";
import {
  clearBatchLabel,
  clearConfirmConsequence,
  clearConfirmTitle,
  clearableIds,
  filterByStuckFrame,
  refusalReasonWords,
  sortLongestStuckFirst,
  stuckBlockedReason,
  stuckForWords,
  stuckFrameCounts,
  stuckShopLine,
} from "./stuckLinksModel";
import {
  parseStuckFrame,
  stuckFrameCorrection,
  stuckFramePatch,
  type StuckAddressFrame,
} from "./stuckLinkAddress";
import PageContainer from "../ui/PageContainer";

const QUERY_KEY = ["admin", "stuck-links", "redesign"] as const;

type ConfirmTarget =
  { kind: "batch"; ids: string[] } | { kind: "one"; id: string; shop: string };

/**
 * Page 41 · Stuck tracking links (#4229).
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=stuck-links.
 *
 * Boards: 1A frames + list; 1B confirm; 1C result (cleared + refused);
 * 1D nothing stuck; 1E loading; 1F could not load.
 */
export default function StuckLinksPage() {
  const queryClient = useQueryClient();
  const { role, can, canMutateGlobal } = usePermissions();
  const mayClear =
    can("adminUsers:manage") && canMutateGlobal && role === "super_admin";

  const address = useAddressView();
  const frame = parseStuckFrame(address.params);
  const { replace } = address;
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [result, setResult] =
    useState<AdminV2ClearStuckReservationsResponse | null>(null);

  const listQ = useQuery({
    queryKey: QUERY_KEY,
    queryFn: getStuckReservationRows,
    retry: false,
  });

  const rows = useMemo(
    () => sortLongestStuckFirst(listQ.data?.rows ?? []),
    [listQ.data?.rows],
  );
  const counts = useMemo(() => stuckFrameCounts(rows), [rows]);
  const visible = useMemo(() => filterByStuckFrame(rows, frame), [rows, frame]);
  const batchIds = useMemo(() => clearableIds(rows), [rows]);

  // A frame that is not exactly clearable or review reads as every link
  // and leaves the address. The page does not own page, size or open.
  useEffect(() => {
    const patch = stuckFrameCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  function showFrame(next: StuckAddressFrame | null) {
    replace(stuckFramePatch(next));
  }

  const clearMutation = useMutation({
    mutationFn: (ids: string[]) =>
      clearStuckReservationRows({ reservation_ids: ids }),
    onSuccess: async (answer) => {
      setConfirm(null);
      setConfirmError(null);
      setResult(answer);
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error) => {
      setConfirmError(getApiErrorMessage(error, "Could not clear"));
    },
  });

  const totals = useMemo<SummaryTotal[]>(
    () => [
      {
        label: "Stuck now",
        value: counts.stuck,
        unit: counts.stuck === 1 ? "link" : "links",
        foot: "Members waiting because minting their tracking link did not finish.",
      },
    ],
    [counts.stuck],
  );

  const frames = useMemo<SummaryType[]>(
    () => [
      {
        key: "clearable",
        label: "Can be cleared",
        color: "green",
        value: counts.clearable,
        unit: counts.clearable === 1 ? "link" : "links",
        title: "Show only links that can be cleared",
        pressedTitle: "Show every stuck link",
      },
      {
        key: "review",
        label: "Need a closer look",
        color: "grey",
        value: counts.review,
        unit: counts.review === 1 ? "link" : "links",
        title: "Show only links that need a closer look",
        pressedTitle: "Show every stuck link",
      },
    ],
    [counts.clearable, counts.review],
  );

  const columns = useMemo(
    () => buildColumns({ mayClear, onClearOne: openOneConfirm }),
    // openOneConfirm is stable via setState; rebuild when mayClear flips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mayClear],
  );

  function openOneConfirm(row: AdminV2StuckReservationRow) {
    setResult(null);
    setConfirmError(null);
    setConfirm({
      kind: "one",
      id: row.reservation_id,
      shop: stuckShopLine(row),
    });
  }

  function openBatchConfirm() {
    if (batchIds.length === 0) return;
    setResult(null);
    setConfirmError(null);
    setConfirm({ kind: "batch", ids: batchIds });
  }

  const confirmIds =
    confirm?.kind === "batch"
      ? confirm.ids
      : confirm?.kind === "one"
        ? [confirm.id]
        : [];

  let body;
  if (listQ.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading stuck tracking links"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="stuck tracking links"
        reason={getApiErrorMessage(listQ.error, "the server did not answer.")}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else if (rows.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="Nothing stuck"
        text="Members are getting links normally."
      />
    );
  } else {
    body = (
      <>
        <SummaryFrames
          totals={totals}
          types={frames}
          typeMinWidth={180}
          pressedKey={frame}
          onToggle={(key) => {
            const next = key as StuckAddressFrame;
            showFrame(frame === next ? null : next);
          }}
        />
        {visible.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No stuck links in this view"
            text="Clear the frame filter to see every stuck link again."
            onClearFilters={() => showFrame(null)}
          />
        ) : (
          <DataTable
            title="Stuck tracking links"
            columns={columns}
            rows={visible}
            rowKey={(row) => row.reservation_id}
            minWidth={880}
            density="list"
            stacked={mayClear ? STACKED_WITH_CLEAR : STACKED}
          />
        )}
      </>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Stuck tracking links"
        icon="clock"
        tile="warning"
        subtitle="Free members who cannot open a shop because making their tracking link got stuck, without ever giving anyone a second link."
        actions={
          mayClear &&
          counts.clearable > 0 &&
          !listQ.isPending &&
          !listQ.isError ? (
            <Button variant="primary" size="header" onClick={openBatchConfirm}>
              {clearBatchLabel(counts.clearable)}
            </Button>
          ) : undefined
        }
      />

      {result ? <ClearResultNotice result={result} /> : null}

      {body}

      <ConfirmDialog
        open={confirm !== null}
        title={clearConfirmTitle(confirmIds.length)}
        consequence={
          confirm?.kind === "one"
            ? `${confirm.shop}. ${clearConfirmConsequence(1)}`
            : clearConfirmConsequence(confirmIds.length)
        }
        confirmLabel={
          confirmIds.length === 1
            ? "Clear and allow retry"
            : clearBatchLabel(confirmIds.length)
        }
        tone="primary"
        busy={clearMutation.isPending}
        error={confirmError}
        onConfirm={() => {
          if (confirmIds.length === 0) return;
          clearMutation.mutate(confirmIds);
        }}
        onCancel={() => {
          if (clearMutation.isPending) return;
          setConfirm(null);
          setConfirmError(null);
        }}
      />
    </PageContainer>
  );
}

function ClearResultNotice({
  result,
}: {
  result: AdminV2ClearStuckReservationsResponse;
}) {
  const tone =
    result.refused.length > 0 || result.cleared === 0 ? "rule" : "confirmation";
  return (
    <Notice tone={tone}>
      <p className="font-ggc text-ggc-body text-ggc-ink font-medium">
        Clear finished
      </p>
      <p className="font-ggc text-ggc-caption text-ggc-ink-muted mt-1">
        Cleared {result.cleared}
        {result.cleared === 1 ? " link" : " links"}
        {result.refused.length === 0
          ? "."
          : `; ${result.refused.length} refused.`}
      </p>
      {result.refused.length > 0 ? (
        <ul className="font-ggc text-ggc-caption text-ggc-ink mt-2 list-disc space-y-1 pl-5">
          {result.refused.map((row) => (
            <li key={`${row.reservation_id}-${row.reason}`}>
              <span className="font-mono">{row.reservation_id}</span>
              {" — "}
              {refusalReasonWords(row.reason)}
            </li>
          ))}
        </ul>
      ) : null}
    </Notice>
  );
}

/**
 * Below 768px a stuck link is a card (#5707 S12): headed by its ID, with the
 * shop and how long it has been stuck, the member and whether it can be
 * cleared, and Clear as its action for an admin who may clear. A viewer's
 * card has no action, as the table has no Action column for a viewer. No h2
 * sits between the page's h1 and the list, so the cards are h2.
 */
const STACKED: DataTableStacked<AdminV2StuckReservationRow> = {
  title: (row) => `Stuck link ${row.reservation_id}`,
  facts: ["shop", "member", "clearable"],
  headingLevel: 2,
};
const STACKED_WITH_CLEAR: DataTableStacked<AdminV2StuckReservationRow> = {
  ...STACKED,
  action: "action",
};

function buildColumns(input: {
  mayClear: boolean;
  onClearOne: (row: AdminV2StuckReservationRow) => void;
}): DataTableColumn<AdminV2StuckReservationRow>[] {
  const columns: DataTableColumn<AdminV2StuckReservationRow>[] = [
    {
      key: "shop",
      header: "Shop",
      width: "minmax(0, 1.4fr)",
      cell: (row) => (
        <TextCell strong sub={stuckForWords(row.stuck_for_hours)}>
          {stuckShopLine(row)}
        </TextCell>
      ),
    },
    {
      key: "member",
      header: "Member",
      width: "220px",
      // D3: the row sends no username, so the kit cell shows the user ID
      // alone with "Copy user ID".
      cell: (row) => <MemberCell name={null} id={row.user_id} />,
    },
    {
      key: "clearable",
      header: "Can it be cleared",
      width: "minmax(0, 1.6fr)",
      cell: (row) => {
        if (row.clearable) {
          return <TextCell>Yes</TextCell>;
        }
        return (
          <TextCell sub={stuckBlockedReason(row) ?? undefined}>No</TextCell>
        );
      },
    },
  ];
  if (input.mayClear) {
    columns.push({
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "140px",
      align: "end",
      cell: (row) => (
        <Button
          variant="primary"
          size="sm"
          disabled={!row.clearable}
          onClick={() => input.onClearOne(row)}
        >
          Clear
        </Button>
      ),
    });
  }
  return columns;
}
