"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { getTrackingLinks } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import MemberCell from "../ui/MemberCell";
import StateBlock from "../ui/StateBlock";
import { useAddressView } from "../ui/useAddressView";
import TrackingLinkPanel from "./TrackingLinkPanel";
import {
  parseTrackingPageSize,
  trackingLinksSizeCorrection,
  trackingPagePatch,
  trackingSizePatch,
} from "./trackingLinksAddress";
import {
  buildTrackingLinkListRow,
  type TrackingLinkListRow,
} from "./trackingLinksModel";

/**
 * Page 40 · User tracking links (#4228).
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=tracking-links on `/brands?tab=deeplink`.
 *
 * Boards: 1A list, 1B one link opened, 1C no match, 1D loading, 1E could not load.
 * Read-only for every role — no edit or decision control.
 */
export default function TrackingLinksPage() {
  // Viewer still loads; no write controls exist on this page.
  usePermissions();

  // A user id, an email or a source stays in this component. Page, Show and
  // the open link are in the address (#5707 S13). `tab=deeplink` is the
  // router's key: every write patches the current href, so the board stays.
  const address = useAddressView();
  const { replace, openRecord, closeRecord, dropRecord } = address;
  const pageSize = parseTrackingPageSize(address.params);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const timeout = setTimeout(() => {
      setDebounced(search.trim());
    }, 300);
    return () => clearTimeout(timeout);
  }, [search]);

  // A search moves the list back to page 1 on this render, before the address
  // write, so page 2 of the new search is never requested. The first render
  // matches, so a deep link's page stays.
  const [appliedSearch, setAppliedSearch] = useState(debounced);
  const searchMoved = appliedSearch !== debounced;
  if (searchMoved) setAppliedSearch(debounced);
  const page = searchMoved ? 1 : address.page;

  useEffect(() => {
    const patch = trackingLinksSizeCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  // The first run is the address the page opened on. A later search only
  // drops the page. The typed words are not written.
  const searchSeen = useRef<string | null>(null);
  useEffect(() => {
    if (searchSeen.current === debounced) return;
    const first = searchSeen.current === null;
    searchSeen.current = debounced;
    if (first) return;
    replace({ page: null });
  }, [debounced, replace]);

  const listQ = useQuery({
    queryKey: [
      "admin",
      "tracking-links",
      "redesign",
      page,
      pageSize,
      debounced,
    ],
    queryFn: () =>
      getTrackingLinks({ page, limit: pageSize, search: debounced }),
    // A new page, size or search keeps the table and its pager drawn while it
    // loads, so focus stays on Show, Next or the search (#5812 review r2 L2).
    placeholderData: keepPreviousData,
    retry: false,
  });
  // The last answer is not this read's: never say "No match" or "No tracking
  // links yet" from it.
  const settled = listQ.isSuccess && !listQ.isPlaceholderData;

  const rows = useMemo(
    () => (listQ.data?.data ?? []).map(buildTrackingLinkListRow),
    [listQ.data?.data],
  );
  const total = listQ.data?.total ?? 0;
  const openRow = rows.find((row) => row.id === address.openId) ?? null;
  // Look the id up only in rows the server already sent. A bad `open` is
  // stripped by `useAddressView`; a well-formed id the settled list does not
  // have is dropped here, and not while the last page is still on screen.
  const missingOpen =
    settled && address.openId !== null && openRow === null
      ? address.openId
      : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  const columns: readonly DataTableColumn<TrackingLinkListRow>[] = [
    {
      key: "member",
      header: "Member",
      width: "minmax(0, 1.4fr)",
      // D3 (#3667): a member is the username, never the email. The route
      // sends no username, so the kit cell's user ID alone with "Copy user
      // ID"; the email stays a contact field in the panel.
      cell: (row) => <MemberCell name={null} id={row.userId} />,
    },
    {
      key: "shop",
      header: "Shop",
      width: "minmax(0, 1.2fr)",
      cell: (row) => row.shop,
    },
    {
      key: "partner",
      header: "Partner",
      width: "minmax(100px, 0.8fr)",
      cell: (row) => row.partner,
    },
    {
      key: "clicks",
      header: "Clicks",
      width: "80px",
      cell: (row) => String(row.clicks),
    },
    {
      key: "made",
      header: "Made",
      width: "minmax(140px, 1fr)",
      cell: (row) => (
        <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
          {row.madeLine}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      width: "88px",
      cell: (row) => (
        <Button
          type="button"
          variant="text"
          size="sm"
          onClick={() => openRecord(row.id)}
        >
          View
        </Button>
      ),
    },
  ];

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="User tracking links"
        icon="link"
        tile="accent"
        subtitle="Check that a member opened a shop through GoGoCash so an order can be traced to them."
        sample
      />

      <FilterBar
        searchLabel="Find a tracking link"
        searchPlaceholder="User ID, email or source"
        searchValue={search}
        onSearchChange={setSearch}
      />

      {listQ.isLoading || (listQ.isPlaceholderData && rows.length === 0) ? (
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading user tracking links"
        />
      ) : null}

      {listQ.isError ? (
        <StateBlock
          variant="error"
          what="user tracking links"
          reason={getApiErrorMessage(listQ.error, "Could not load")}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {settled && rows.length === 0 ? (
        <StateBlock
          variant="empty"
          title={debounced ? "No match" : "No tracking links yet"}
          text={
            debounced
              ? "No tracking links match this search. Try another User ID, email or source."
              : "When members open shops through GoGoCash, their links show up here."
          }
          onClearFilters={
            debounced
              ? () => {
                  setSearch("");
                  setDebounced("");
                }
              : undefined
          }
        />
      ) : null}

      {listQ.isSuccess && rows.length > 0 ? (
        <DataTable
          title="User tracking links"
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          density="list"
          minWidth={960}
          selectedKey={address.openId}
          stacked={{
            title: (row) => `${row.shop} link by ${row.userId}`,
            // A member makes more than one link to a shop: when tells them apart.
            tieBreak: (row) => `made ${row.madeLine}`,
            // The shop cell says only what the title says.
            titleColumn: "shop",
            facts: ["member", "partner", "clicks", "made"],
            action: "actions",
            // The page's h1 is the only heading above the list.
            headingLevel: 2,
          }}
          pager={{
            page,
            pageSize: pageSize,
            total,
            onPageChange: (next) => replace(trackingPagePatch(next)),
            onPageSizeChange: (size: number) =>
              replace(trackingSizePatch(size)),
          }}
        />
      ) : null}

      <DetailPanelDock>
        <TrackingLinkPanel
          open={address.openId !== null}
          row={openRow}
          onClose={closeRecord}
        />
      </DetailPanelDock>
    </div>
  );
}
