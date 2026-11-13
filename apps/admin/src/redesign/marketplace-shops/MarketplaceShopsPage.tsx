"use client";

/**
 * Partners › Marketplace shops redesign (#4227 / tab 39): behind
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX=marketplace-shops`.
 *
 * Boards: 1A list + frames, 1B Import from Commissions Xtra, 1C Add a shop,
 * 1D The server refuses a save, 1E No shops, 1F Loading, 1G Could not load.
 *
 * Import / Add / Edit are Super Admin only (API `@Roles('superadmin')`).
 */

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type {
  ShopLink,
  ShopLinksQuery,
  ShopMarketplace,
  XtraImportResult,
} from "@/types/shopLinks";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import ShopEditor from "./ShopEditor";
import XtraImportPanel from "./XtraImportPanel";
import {
  MARKETPLACE_FRAME_META,
  MARKETPLACE_SHOPS_QUERY_KEY,
  asMarketplace,
  changedFields,
  countryName,
  draftFrom,
  draftProblem,
  emptyDraft,
  filterShopsByFrame,
  formatShopRate,
  inputFromDraft,
  marketplaceCountryLabel,
  marketplaceFrameCounts,
  programmeLabel,
  shortenShopUrl,
  shopCountries,
  shopStatusLabel,
  shopStatusTone,
  xtraDatesLabel,
  type MarketplaceFrameKey,
  type ShopLinkDraft,
} from "./marketplaceShopsModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";

type EditorState =
  | { kind: "closed" }
  | { kind: "add"; draft: ShopLinkDraft }
  | {
      kind: "edit";
      shop: ShopLink;
      draft: ShopLinkDraft;
      original: ShopLinkDraft;
    };

/**
 * Partners › Marketplace shops — shops inside Shopee and Lazada.
 */
export default function MarketplaceShopsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { apiRole, countrySet = "all" } = usePermissions();
  const mayWrite = isSuperadminApiRole(apiRole);
  const countries = shopCountries(countrySet);

  const marketplace = asMarketplace(searchParams.get("marketplace"));
  const fromUrl = searchParams.get("country")?.toUpperCase() ?? "";
  const country = countries.includes(fromUrl) ? fromUrl : "";

  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [frame, setFrame] = useState<MarketplaceFrameKey | null>(null);
  const [editor, setEditor] = useState<EditorState>({ kind: "closed" });
  const [importing, setImporting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const query: ShopLinksQuery = {
    page,
    limit: pageSize,
    ...(marketplace ? { marketplace } : {}),
    ...(country ? { country } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
  };

  const listQ = useQuery({
    queryKey: [...MARKETPLACE_SHOPS_QUERY_KEY, query],
    queryFn: () => apiClient.getShopLinks(query),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const shops = listQ.data?.data ?? [];
  const [nowMs] = useState(() => Date.now());
  const counts = useMemo(
    () => marketplaceFrameCounts(shops, nowMs),
    [shops, nowMs],
  );
  const filtered = useMemo(
    () => filterShopsByFrame(shops, frame, nowMs),
    [shops, frame, nowMs],
  );

  const setMarketplace = useCallback(
    (value: string) => {
      const next = asMarketplace(value);
      const params = new URLSearchParams(searchParams.toString());
      if (next) params.set("marketplace", next);
      else params.delete("marketplace");
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      setPage(1);
      setFrame(null);
    },
    [pathname, router, searchParams],
  );

  // Clear filters: the search, the frame and both selects at once, in one
  // address change (two replaces in a row would each start from the old one).
  const clearFilters = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("marketplace");
    params.delete("country");
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    setSearch("");
    setFrame(null);
    setPage(1);
  }, [pathname, router, searchParams]);

  const setCountry = useCallback(
    (value: string) => {
      const params = new URLSearchParams(searchParams.toString());
      if (value) params.set("country", value);
      else params.delete("country");
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      setPage(1);
      setFrame(null);
    },
    [pathname, router, searchParams],
  );

  const invalidate = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: MARKETPLACE_SHOPS_QUERY_KEY,
    });
  }, [queryClient]);

  const openAdd = useCallback(() => {
    if (!mayWrite) return;
    setSaveError(null);
    setImporting(false);
    setEditor({
      kind: "add",
      draft: emptyDraft(
        (marketplace || "shopee") as ShopMarketplace,
        country || countries[0] || "TH",
      ),
    });
  }, [mayWrite, marketplace, country, countries]);

  const openEdit = useCallback(
    (shop: ShopLink) => {
      if (!mayWrite) return;
      const draft = draftFrom(shop);
      setSaveError(null);
      setImporting(false);
      setEditor({ kind: "edit", shop, draft, original: draft });
    },
    [mayWrite],
  );

  const openImport = useCallback(() => {
    if (!mayWrite) return;
    setSaveError(null);
    setEditor({ kind: "closed" });
    setImporting(true);
  }, [mayWrite]);

  const closeEditor = useCallback(() => {
    setEditor({ kind: "closed" });
    setSaveError(null);
  }, []);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (editor.kind === "closed") throw new Error("No draft open");
      const problem = draftProblem(editor.draft);
      if (problem) throw new Error(problem);
      if (editor.kind === "edit") {
        const patch = changedFields(editor.draft, editor.original);
        if (!Object.keys(patch).length) {
          throw new Error("Nothing changed yet.");
        }
        return apiClient.updateShopLink(editor.shop.id, patch);
      }
      return apiClient.createShopLink(inputFromDraft(editor.draft));
    },
    onSuccess: async (saved) => {
      setSaveError(null);
      setEditor({ kind: "closed" });
      setToast({
        title: "Saved",
        text: saved.shop_name,
      });
      await invalidate();
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save the shop."));
    },
  });

  const onImported = useCallback(
    async (result: XtraImportResult) => {
      setImporting(false);
      setToast({
        title: "Imported",
        text: `Shopee ${countryName(result.country)}: ${result.created} added (off), ${result.updated} updated, ${result.skipped} skipped.`,
      });
      await invalidate();
    },
    [invalidate],
  );

  const frameTypes: SummaryType[] = MARKETPLACE_FRAME_META.map((meta) => {
    const value = counts[meta.key];
    return {
      key: meta.key,
      label: meta.label,
      color: meta.color,
      value: String(value),
      unit: value === 1 ? meta.unitOne : meta.unitMany,
      title: `Show only ${meta.label.toLowerCase()}`,
      pressedTitle: "Show every shop",
    };
  });

  const columns = useMemo<DataTableColumn<ShopLink>[]>(
    () => [
      {
        key: "shop",
        header: "Shop",
        width: "minmax(0, 1.8fr)",
        cell: (row) => (
          <TextCell strong sub={shortenShopUrl(row.shop_url)}>
            {row.shop_name}
          </TextCell>
        ),
      },
      {
        key: "marketplace",
        header: "Marketplace",
        width: "120px",
        cell: (row) => marketplaceCountryLabel(row),
      },
      {
        key: "programme",
        header: "Programme",
        width: "minmax(0, 1.2fr)",
        cell: (row) => programmeLabel(row),
      },
      {
        key: "rate",
        header: "Cashback",
        width: "96px",
        cell: (row) => formatShopRate(row.cashback_rate),
      },
      {
        key: "xtra",
        header: "Extra rate dates",
        width: "160px",
        cell: (row) => xtraDatesLabel(row),
      },
      {
        key: "status",
        header: "Status",
        width: "88px",
        cell: (row) => (
          <StatusPill label={shopStatusLabel(row)} tone={shopStatusTone(row)} />
        ),
      },
      {
        key: "actions",
        header: "Actions",
        hideHeader: true,
        width: "88px",
        align: "end",
        cell: (row) =>
          mayWrite ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              aria-label={`Edit ${row.shop_name}`}
              onClick={() => openEdit(row)}
            >
              Edit
            </Button>
          ) : null,
      },
    ],
    [mayWrite, openEdit],
  );

  let body;
  if (listQ.isPending && !listQ.data) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading marketplace shops"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="marketplace shops"
        reason={getApiErrorMessage(listQ.error, "the server did not answer.")}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else if (
    // The last answer stays on screen while this one loads; an empty one is
    // not this list's, so the filter row stays and waits (#5812 review r3, M1).
    !listQ.isPlaceholderData &&
    (listQ.data?.total ?? 0) === 0 &&
    !search.trim() &&
    !marketplace &&
    !country &&
    !frame
  ) {
    body = (
      <StateBlock
        variant="empty"
        title="No shops"
        text="Import shops from Commissions Xtra, or add one by hand. New shops start off."
        action={
          mayWrite ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={openImport}>
                Import from Commissions Xtra
              </Button>
              <Button variant="primary" onClick={openAdd}>
                Add a shop
              </Button>
            </div>
          ) : undefined
        }
      />
    );
  } else {
    const total = listQ.data?.total ?? filtered.length;
    body = (
      <div className="flex flex-col gap-5">
        <SummaryFrames
          totals={[]}
          types={frameTypes}
          pressedKey={frame}
          onToggle={(key) =>
            setFrame((current) =>
              current === key ? null : (key as MarketplaceFrameKey),
            )
          }
          typeMinWidth={180}
        />

        <FilterBar
          searchLabel="Find a shop"
          searchPlaceholder="Shop name"
          searchValue={search}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          height={36}
          filters={[
            {
              label: "Marketplace",
              value: marketplace,
              options: [
                { value: "", label: "All marketplaces" },
                ...(["shopee", "lazada"] as const).map((code) => ({
                  value: code,
                  label: code === "shopee" ? "Shopee" : "Lazada",
                })),
              ],
              onChange: setMarketplace,
            },
            {
              label: "Country",
              value: country,
              options: [
                { value: "", label: "All countries" },
                ...countries.map((code) => ({
                  value: code,
                  label: countryName(code),
                })),
              ],
              onChange: setCountry,
            },
          ]}
        />

        {filtered.length === 0 && listQ.isPlaceholderData ? (
          <StateBlock
            variant="loading"
            shape="rows"
            count={4}
            label="Loading marketplace shops"
          />
        ) : filtered.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No shops match"
            text="Nothing matches these filters. Clear a frame or search to see every shop."
            onClearFilters={clearFilters}
          />
        ) : (
          <DataTable
            title="Marketplace shops"
            columns={columns}
            rows={filtered}
            rowKey={(row) => row.id}
            minWidth={980}
            stacked={{
              title: (row) => row.shop_name,
              // One shop name on Shopee and Lazada: the marketplace and country.
              tieBreak: (row) => marketplaceCountryLabel(row),
              status: "status",
              facts: ["marketplace", "programme", "rate", "xtra"],
              action: "actions",
              // The page's h1 is the only heading above the list.
              headingLevel: 2,
            }}
            pager={
              // Kept after a bigger size makes one page, so a smaller one can
              // still be picked (#5812 review L1).
              total > Math.min(pageSize, DEFAULT_PAGE_SIZE)
                ? {
                    page,
                    pageSize: pageSize,
                    total,
                    onPageChange: setPage,
                    onPageSizeChange: (size: number) => {
                      setPageSize(size);
                      setPage(1);
                    },
                  }
                : undefined
            }
          />
        )}
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Marketplace shops"
        icon="shop"
        tile="accent"
        subtitle="Run the shops inside Shopee and Lazada: their link, cashback rate and extra-rate dates from Commissions Xtra."
        sample
        actions={
          mayWrite ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="header"
                onClick={openImport}
                disabled={editor.kind !== "closed" || importing}
              >
                Import from Commissions Xtra
              </Button>
              <Button
                variant="primary"
                size="header"
                onClick={openAdd}
                disabled={editor.kind !== "closed" || importing}
              >
                Add a shop
              </Button>
            </div>
          ) : undefined
        }
      />
      {body}

      <DetailPanelDock>
        <ShopEditor
          open={editor.kind !== "closed"}
          mode={editor.kind === "edit" ? "edit" : "add"}
          shopTitle={editor.kind === "edit" ? editor.shop.shop_name : undefined}
          draft={
            editor.kind === "closed"
              ? emptyDraft("shopee", countries[0] || "TH")
              : editor.draft
          }
          countries={countries}
          canEdit={mayWrite}
          saving={saveMutation.isPending}
          saveError={saveError}
          onChange={(draft) => {
            setSaveError(null);
            setEditor((current) =>
              current.kind === "closed" ? current : { ...current, draft },
            );
          }}
          onSave={() => saveMutation.mutate()}
          onClose={closeEditor}
        />
        <XtraImportPanel
          open={importing && mayWrite}
          countries={countries}
          defaultCountry={country || countries[0] || "TH"}
          onImported={(result) => void onImported(result)}
          onClose={() => setImporting(false)}
        />
      </DetailPanelDock>

      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}
