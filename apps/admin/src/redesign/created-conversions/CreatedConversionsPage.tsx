"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { DataConversion, ResponseConversion } from "@/types/api";

import { formatMoney } from "../format";
import PageHeader from "../PageHeader";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import MemberCell from "../ui/MemberCell";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { useAddressView } from "../ui/useAddressView";
import {
  createdMemberUserId,
  createdNote,
  createdShopName,
  createdStatusPill,
} from "./createdModel";
import {
  createdPagePatch,
  createdSizePatch,
  createdViewCorrection,
  parseCreatedPageSize,
} from "./createdAddress";
import PageContainer from "../ui/PageContainer";

/**
 * Created conversions (redesign tab 21, #4206). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=created-conversions on `/conversion?tab=created`.
 *
 * Boards: 1A list, 1B nothing yet, 1C loading, 1D could not load. Read only —
 * adding by hand stays switched off. No summary frames.
 */

/**
 * Below 768px a conversion is a card (#5707 S12): headed by its ID, with when,
 * the shop, the member and the amount, and its status beside the heading. The
 * note sits under More details. It is read only, so there is no action. No h2
 * sits between the page's h1 and the list, so the cards are h2.
 */
const CREATED_STACKED: DataTableStacked<DataConversion> = {
  title: (row) => `Created conversion ${row.conversion_id}`,
  status: "status",
  facts: ["when", "shop", "member", "amount"],
  headingLevel: 2,
};

export default function CreatedConversionsPage() {
  // Page, Show and an open id are in the address (#5707 S13). `tab=created`
  // is the router's key: every write patches the current href, so the tab
  // stays. This list has no filter and no record panel. Page and Show rewrite
  // this entry. A well-formed open id stays until the list answers, then
  // leaves when that conversion is not in the rows.
  const address = useAddressView();
  const { replace, dropRecord } = address;
  const pageSize = parseCreatedPageSize(address.params);
  const page = address.page;

  useEffect(() => {
    const patch = createdViewCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  const query = useQuery<ResponseConversion>({
    queryKey: ["conversion", "created", { page, limit: pageSize }] as const,
    queryFn: () => apiClient.getCreatedConversions({ page, limit: pageSize }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const rows = query.data?.data ?? [];
  const total = query.data?.pagination?.total ?? 0;
  // The last answer is not this read's. A bad `open` is stripped by
  // `useAddressView`. A well-formed id the settled list does not have is
  // dropped here, and not while the previous page is still on screen.
  const settled = query.isSuccess && !query.isPlaceholderData;
  const openRow =
    rows.find((row) => String(row.conversion_id) === address.openId) ?? null;
  const missingOpen =
    settled && address.openId !== null && openRow === null
      ? address.openId
      : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  const columns: readonly DataTableColumn<DataConversion>[] = [
    {
      key: "when",
      header: "When",
      width: "minmax(110px, 0.7fr)",
      cell: (row) => (
        <DateTimeCell value={row.datetime_conversion} variant="stack" />
      ),
    },
    {
      key: "shop",
      header: "Shop",
      width: "minmax(140px, 1.3fr)",
      pin: "start",
      cell: (row) => (
        <TextCell
          strong
          id={{
            value: String(row.offer_id),
            copyLabel: `Copy shop ID ${row.offer_id}`,
          }}
        >
          {createdShopName(row)}
        </TextCell>
      ),
    },
    {
      key: "member",
      header: "Member",
      // A user ID and its copy button never wrap (MemberCell's 204px).
      width: "minmax(204px, 1fr)",
      // D3: the route sends no username (the conversion as stored), so the
      // kit cell shows the user ID alone with "Copy user ID".
      cell: (row) => {
        const userId = createdMemberUserId(row);
        return userId ? (
          <MemberCell name={null} id={userId} />
        ) : (
          <TextCell>—</TextCell>
        );
      },
    },
    {
      key: "amount",
      header: "Amount",
      width: "minmax(120px, 0.8fr)",
      type: "money",
      cell: (row) => (
        <TextCell strong>
          {formatMoney(row.payout, row.currency || "THB")}
        </TextCell>
      ),
    },
    {
      key: "note",
      header: "Note",
      width: "minmax(140px, 1.2fr)",
      cell: (row) => <TextCell>{createdNote(row)}</TextCell>,
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(100px, 0.7fr)",
      cell: (row) => {
        const pill = createdStatusPill(row.conversion_status);
        return pill.kind === "named" ? (
          <StatusPill status={pill.status} />
        ) : (
          <StatusPill label={pill.label} tone={pill.tone} />
        );
      },
    },
  ];

  let body;
  if (query.isPending && !query.data) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading created conversions"
      />
    );
  } else if (query.isError) {
    body = (
      <StateBlock
        variant="error"
        what="created conversions"
        reason={getApiErrorMessage(query.error, "the server did not answer.")}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (total === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="Nothing created yet"
        text="Hand-added conversions and older quest rewards will show here. Adding by hand is switched off."
      />
    );
  } else {
    body = (
      <DataTable
        title="Created conversions"
        columns={columns}
        rows={rows}
        rowKey={(row) => String(row.conversion_id)}
        density="list"
        stacked={CREATED_STACKED}
        pager={{
          page,
          pageSize: pageSize,
          total,
          onPageChange: (next) => replace(createdPagePatch(next)),
          onPageSizeChange: (size: number) => replace(createdSizePatch(size)),
        }}
      />
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        timeZoneNote="viewer"
        title="Created conversions"
        icon="plus"
        subtitle="Look up a conversion an admin added by hand, or an old quest reward paid as a conversion, and see why it was added. Read only — adding by hand is switched off."
      />
      {body}
    </PageContainer>
  );
}
