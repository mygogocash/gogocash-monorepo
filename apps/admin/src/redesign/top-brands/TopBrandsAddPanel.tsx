"use client";

/**
 * Add a brand side panel (#4218 1B). Matches with logo; Added / greyed disabled.
 */

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { fetchOffersList, offersListQueryKey } from "@/lib/query/offersQueries";
import { pathImage } from "@/utils/helper";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import { pickerRows, type TopBrandPickerRow } from "./topBrandsModel";

export type TopBrandsAddPanelProps = {
  open: boolean;
  market: string;
  listedIds: ReadonlySet<string>;
  atCap: boolean;
  canEdit: boolean;
  onClose: () => void;
  onAdd: (row: TopBrandPickerRow) => void;
};

export default function TopBrandsAddPanel({
  open,
  market,
  listedIds,
  atCap,
  canEdit,
  onClose,
  onAdd,
}: TopBrandsAddPanelProps) {
  const [query, setQuery] = useState("");
  const pickerQuery = useMemo(
    () => ({
      search: query.trim(),
      page: 1,
      limit: 24,
      country: "",
      market,
    }),
    [market, query],
  );
  const offersQ = useQuery({
    queryKey: offersListQueryKey(pickerQuery),
    queryFn: () => fetchOffersList(pickerQuery),
    enabled: open && query.trim().length > 0,
    placeholderData: keepPreviousData,
  });

  const rows = useMemo(
    () => pickerRows(offersQ.data?.data ?? [], listedIds),
    [listedIds, offersQ.data?.data],
  );

  if (!open) return null;

  return (
    <DetailPanel
      open={open}
      density="roomy"
      title="Add a brand"
      onClose={() => {
        setQuery("");
        onClose();
      }}
      closeLabel="Close add a brand"
      footer={
        <Button type="button" variant="secondary" size="md" onClick={onClose}>
          Done
        </Button>
      }
    >
      <DetailPanelSection title="Find a brand">
        {atCap ? (
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            The list is full (30 brands). Remove one to add another.
          </p>
        ) : null}
        <FormField
          label="Brand name"
          value={query}
          placeholder="Shopee, Lazada…"
          disabled={!canEdit || atCap}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query.trim() ? (
          <ul
            aria-label="Brand matches"
            className="border-ggc-line m-0 flex list-none flex-col gap-1 border p-0"
          >
            {rows.length === 0 ? (
              <li className="text-ggc-caption text-ggc-ink-muted px-3 py-2">
                No brands match that search.
              </li>
            ) : (
              rows.map((row) => {
                const blocked = row.added || row.disabled || atCap || !canEdit;
                return (
                  <li key={row.id} className="m-0">
                    <button
                      type="button"
                      disabled={blocked}
                      aria-label={
                        row.added
                          ? `${row.label}, Added`
                          : row.disabled
                            ? `${row.label}, switched off`
                            : `Add ${row.label}`
                      }
                      className={`font-ggc text-ggc-body flex w-full items-center gap-3 px-3 py-2 text-left ${
                        row.disabled
                          ? "text-ggc-ink-faint bg-ggc-subtle cursor-not-allowed opacity-60"
                          : "text-ggc-ink hover:bg-ggc-subtle"
                      } disabled:cursor-not-allowed`}
                      onClick={() => {
                        if (blocked) return;
                        onAdd(row);
                      }}
                    >
                      <span className="bg-ggc-subtle rounded-ggc-md relative size-9 shrink-0 overflow-hidden">
                        {row.logo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={pathImage(row.logo)}
                            alt=""
                            className="h-full w-full object-contain"
                          />
                        ) : null}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {row.label}
                      </span>
                      {row.added ? (
                        <span className="text-ggc-caption text-ggc-ink-muted">
                          Added
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        ) : null}
      </DetailPanelSection>
    </DetailPanel>
  );
}
