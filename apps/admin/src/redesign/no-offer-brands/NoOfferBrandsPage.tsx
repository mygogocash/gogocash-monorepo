"use client";

/**
 * Page 30 · No-offer brands (#4217). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=no-offer-brands on `/brands/parents` and
 * `/brands/parent/[id]`.
 *
 * Boards: 1A list, 1B Link a program, 1C None left, 1D Loading, 1E Could not
 * load. Link a program is Super Admin only; Find (#3890) is live; searching
 * the partner catalogue stays greyed.
 */

import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import Notice from "../ui/Notice";
import RangeToggle from "../ui/RangeToggle";
import StateBlock from "../ui/StateBlock";
import LinkProgramStep from "./LinkProgramStep";
import { listNoOfferBrands } from "./noOfferApi";
import {
  NO_OFFER_FILTERS,
  buildNoOfferRow,
  isSuperAdminRole,
  listSubtitle,
  type NoOfferFilter,
  type NoOfferListRow,
} from "./noOfferModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

const QUERY_KEY = ["brands", "no-offer"] as const;

export type NoOfferBrandsPageProps = {
  /** When opened from `/brands/parent/[id]`, open Link a program for that id. */
  initialLinkBrandId?: string;
};

export default function NoOfferBrandsPage({
  initialLinkBrandId,
}: NoOfferBrandsPageProps = {}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { apiRole } = usePermissions();
  const canLink = isSuperAdminRole(apiRole);

  const [filter, setFilter] = useState<NoOfferFilter>("No program yet");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [linkBrandId, setLinkBrandId] = useState<string | null>(
    initialLinkBrandId ?? null,
  );
  const [linkedNotice, setLinkedNotice] = useState<string | null>(null);

  const listQ = useQuery({
    queryKey: [...QUERY_KEY, { filter, search, page, limit: pageSize }],
    queryFn: () =>
      listNoOfferBrands({
        page,
        limit: pageSize,
        search,
        filter,
      }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const rows = useMemo(
    () => (listQ.data?.data ?? []).map(buildNoOfferRow),
    [listQ.data],
  );
  const total = listQ.data?.total ?? 0;
  const linkBrand = useMemo(
    () => listQ.data?.data.find((b) => b._id === linkBrandId) ?? null,
    [listQ.data, linkBrandId],
  );

  const columns = useMemo<DataTableColumn<NoOfferListRow>[]>(
    () => [
      {
        key: "brand",
        header: "Brand",
        width: "minmax(0, 1.6fr)",
        cell: (row) => (
          <span className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              className="border-ggc-line bg-ggc-subtle text-ggc-body text-ggc-ink rounded-ggc-lg flex size-9 shrink-0 items-center justify-center border font-medium"
            >
              {row.letter}
            </span>
            <TextCell strong sub={row.country}>
              {row.name}
            </TextCell>
          </span>
        ),
      },
      {
        key: "shop",
        header: "Shop page",
        width: "minmax(0, 1.2fr)",
        cell: (row) => <TextCell>{row.shopAddress}</TextCell>,
      },
      {
        key: "actions",
        header: "Actions",
        hideHeader: true,
        width: "140px",
        align: "end",
        cell: (row) =>
          canLink ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              aria-label={`Link a program for ${row.name}`}
              onClick={() => {
                setLinkedNotice(null);
                setLinkBrandId(row.id);
              }}
            >
              Link a program
            </Button>
          ) : null,
      },
    ],
    [canLink],
  );

  function onFilterChange(next: NoOfferFilter) {
    setFilter(next);
    setPage(1);
  }

  function onSearchChange(value: string) {
    setSearch(value);
    setPage(1);
  }

  let body;
  if (
    (listQ.isPending && !listQ.data) ||
    // The last list's answer stays on screen while this one loads; its
    // emptiness is not this list's (#5812 review r3, M1).
    (listQ.isPlaceholderData && total === 0)
  ) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading no-offer brands"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="no-offer brands"
        reason={getApiErrorMessage(listQ.error, "the server did not answer.")}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else if (total === 0) {
    body = (
      <StateBlock
        variant="empty"
        title={
          search.trim()
            ? "No brands match this search"
            : filter === "No program yet"
              ? "None left"
              : "No brands yet"
        }
        text={
          search.trim()
            ? "Clear the search, or switch to All brands."
            : filter === "No program yet"
              ? "Every brand already has a partner program. New Create brand drafts without a program will show up here."
              : "Create a brand first, then come back to link a program."
        }
        onClearFilters={
          search.trim()
            ? () => {
                setSearch("");
                setPage(1);
              }
            : undefined
        }
      />
    );
  } else {
    body = (
      <DataTable
        title={filter}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        density="list"
        selectedKey={linkBrandId}
        stacked={{
          title: (row) => row.name,
          facts: ["shop", "brand"],
          action: "actions",
          // The page's h1 is the only heading above the list.
          headingLevel: 2,
        }}
        pager={{
          page,
          pageSize: pageSize,
          total,
          onPageChange: setPage,
          onPageSizeChange: (size: number) => {
            setPageSize(size);
            setPage(1);
          },
        }}
      />
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="No-offer brands"
        icon="warning"
        tile="accent"
        subtitle={
          listQ.isPending && !listQ.data
            ? "Find brands made without a partner program and link one to make them live."
            : listSubtitle(total, filter)
        }
        actions={
          <ButtonLink
            href="/brands/bulk-attach-tracking"
            variant="secondary"
            size="header"
            aria-label="Link many from an Impact file"
          >
            Link many from an Impact file
          </ButtonLink>
        }
      />

      {!canLink ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          You can read this list. Linking a program needs a Super Admin.
        </p>
      ) : null}

      {linkedNotice ? (
        <Notice tone="confirmation">{linkedNotice}</Notice>
      ) : null}

      <RangeToggle
        options={[...NO_OFFER_FILTERS]}
        value={filter}
        onChange={onFilterChange}
        label="Brand filter"
      />

      <FilterBar
        searchLabel="Search brands"
        searchPlaceholder="Brand name"
        searchValue={search}
        onSearchChange={onSearchChange}
        height={36}
      />

      {body}

      <DetailPanelDock>
        <LinkProgramStep
          open={Boolean(linkBrandId)}
          brandId={linkBrandId ?? "pending"}
          brandName={linkBrand?.brand_name ?? "Brand"}
          defaultCountry={linkBrand?.default_country}
          canLink={canLink}
          onClose={() => {
            setLinkBrandId(null);
            if (initialLinkBrandId) {
              router.replace("/brands/parents");
            }
          }}
          onLinked={async (offerId) => {
            const name = linkBrand?.brand_name ?? "Brand";
            setLinkBrandId(null);
            setLinkedNotice(
              offerId
                ? `Linked ${name}. It moved to Brands.`
                : `Linked ${name}. Open Brands to finish the offer.`,
            );
            await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
            if (initialLinkBrandId) {
              router.replace("/brands/parents");
            }
            if (offerId) {
              // Stay on the list; operator can open Brands from the notice.
            }
          }}
        />
      </DetailPanelDock>
    </div>
  );
}
