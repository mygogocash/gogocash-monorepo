"use client";

/**
 * Store › Inventory redesign (tab 69, #4260). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-inventory.
 *
 * Boards: 1A Inventory; 1B Stock changed, not saved; 1C Nothing sold out;
 * 1D Could not save (stale stock). Running low at ≤3 is page-side.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getCatalogProducts,
  saveCatalogProductStock,
} from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import Toast, { type ToastMessage } from "../ui/Toast";
import UnsavedBar from "../ui/UnsavedBar";
import {
  applyCurrentStock,
  availableCount,
  countStockChanges,
  draftFromRows,
  filterStockRows,
  INVENTORY_FETCH_LIMIT,
  inStockForRow,
  isRunningLow,
  isSoldOut,
  paginateStockRows,
  rowIsDirty,
  stockConflictFromError,
  stockRowsFromProducts,
  stockSavesFromDraft,
  type StockDraft,
  type StockFilter,
  type StockRow,
} from "./inventoryModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";

const QUERY_KEY = ["catalog", "inventory", "products"] as const;

function ProductCell({ row }: { row: StockRow }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      {row.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- remote catalog thumbs
        <img
          src={row.imageUrl}
          alt=""
          className="border-ggc-line rounded-ggc-md h-9 w-9 shrink-0 border object-cover"
        />
      ) : (
        <span
          aria-hidden="true"
          className="bg-ggc-subtle border-ggc-line rounded-ggc-md h-9 w-9 shrink-0 border"
        />
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-ggc-body text-ggc-ink truncate font-medium">
          {row.productTitle}
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          {row.sizeLabel ? (
            <StatusPill label={row.sizeLabel} tone="neutral" slim />
          ) : null}
          <span className="font-ggc-mono text-ggc-caption text-ggc-ink-muted">
            {row.sku}
          </span>
        </span>
      </div>
    </div>
  );
}

function AvailableCell({ inStock, held }: { inStock: number; held: number }) {
  const available = availableCount(inStock, held);
  if (isSoldOut(inStock, held)) {
    return (
      <span className="flex flex-col items-start gap-0.5">
        <span className="text-ggc-body text-ggc-warning tabular-nums">
          {available.toLocaleString("en-US")}
        </span>
        <StatusPill label="Sold out" tone="warning" slim />
      </span>
    );
  }
  if (isRunningLow(inStock, held)) {
    return (
      <span className="flex flex-col items-start gap-0.5">
        <span className="text-ggc-body text-ggc-ink tabular-nums">
          {available.toLocaleString("en-US")}
        </span>
        <StatusPill label="Running low" tone="warning" slim />
      </span>
    );
  }
  return (
    <span className="text-ggc-body text-ggc-ink tabular-nums">
      {available.toLocaleString("en-US")}
    </span>
  );
}

export default function InventoryPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayWrite = can("catalog:manage") && (canMutateGlobal ?? true);

  const listQ = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => getCatalogProducts({ limit: INVENTORY_FETCH_LIMIT }),
    retry: false,
  });

  const [localProducts, setLocalProducts] = useState<typeof listQ.data | null>(
    null,
  );
  const products = localProducts ?? listQ.data ?? [];

  const baselineRows = useMemo(
    () => stockRowsFromProducts(products),
    [products],
  );

  const [draft, setDraft] = useState<StockDraft | null>(null);
  const activeDraft = draft ?? draftFromRows(baselineRows);

  const [search, setSearch] = useState("");
  const [stockFilter, setStockFilter] = useState<StockFilter>("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const filtered = useMemo(
    () =>
      filterStockRows(baselineRows, {
        search,
        filter: stockFilter,
        draft: activeDraft,
      }),
    [activeDraft, baselineRows, search, stockFilter],
  );

  const paged = useMemo(
    () => paginateStockRows(filtered, page, pageSize),
    [filtered, page, pageSize],
  );

  const changes = countStockChanges(baselineRows, activeDraft);
  const atFetchCap = (listQ.data?.length ?? 0) >= INVENTORY_FETCH_LIMIT;

  const setInStock = useCallback(
    (row: StockRow, value: string) => {
      const parsed = value.trim() === "" ? 0 : Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) return;
      const next = Math.floor(parsed);
      setDraft((prev) => {
        const base = prev ?? draftFromRows(baselineRows);
        return { ...base, [row.key]: next };
      });
      setSaveError(null);
    },
    [baselineRows],
  );

  const discard = useCallback(() => {
    setDraft(null);
    setSaveError(null);
  }, []);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const saves = stockSavesFromDraft(products, baselineRows, activeDraft);
      let working = products;
      for (const save of saves) {
        try {
          const updated = await saveCatalogProductStock(
            save.productId,
            save.body,
          );
          working = working.map((row) =>
            row._id === updated._id ? updated : row,
          );
        } catch (error) {
          const conflict = stockConflictFromError(error);
          if (conflict) {
            working = applyCurrentStock(
              working,
              save.productId,
              conflict.current,
            );
            setLocalProducts(working);
            setDraft(draftFromRows(stockRowsFromProducts(working)));
            setSaveError(conflict.message);
            throw error;
          }
          throw error;
        }
      }
      return working;
    },
    onSuccess: async (working) => {
      setSaveError(null);
      setLocalProducts(working);
      setDraft(null);
      setToast({ title: "Stock saved" });
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setLocalProducts(null);
    },
    onError: (error) => {
      if (stockConflictFromError(error)) return;
      setSaveError(getApiErrorMessage(error, "Could not save"));
    },
  });

  const columns = useMemo<DataTableColumn<StockRow>[]>(
    () => [
      {
        key: "product",
        header: "Product",
        width: "minmax(220px, 1fr)",
        cell: (row) => <ProductCell row={row} />,
      },
      {
        key: "in_stock",
        header: "In stock",
        width: "120px",
        cell: (row) => {
          const value = inStockForRow(row, activeDraft);
          const dirty = rowIsDirty(row, activeDraft);
          if (!mayWrite) {
            return (
              <span className="text-ggc-body text-ggc-ink tabular-nums">
                {value.toLocaleString("en-US")}
              </span>
            );
          }
          return (
            <FormField
              label={`In stock for ${row.productTitle}${row.sizeLabel ? ` · ${row.sizeLabel}` : ""}`}
              hideLabel
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={String(value)}
              onChange={(event) => setInStock(row, event.target.value)}
              state={dirty ? "valid" : "default"}
            />
          );
        },
      },
      {
        key: "held",
        header: "Held for orders",
        width: "120px",
        cell: (row) => (
          <span className="text-ggc-body text-ggc-ink-muted tabular-nums">
            {row.held.toLocaleString("en-US")}
          </span>
        ),
      },
      {
        key: "available",
        header: "Available",
        width: "120px",
        cell: (row) => (
          <AvailableCell
            inStock={inStockForRow(row, activeDraft)}
            held={row.held}
          />
        ),
      },
    ],
    [activeDraft, mayWrite, setInStock],
  );

  let body;
  if (listQ.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading inventory"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="inventory"
        reason={getApiErrorMessage(listQ.error, "the server did not answer.")}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else {
    const filtersActive = Boolean(search.trim() || stockFilter);
    body = (
      <div className="flex flex-col gap-4">
        {atFetchCap ? (
          <Notice tone="rule">
            Showing the latest {INVENTORY_FETCH_LIMIT} products. Narrow the
            search if a size is missing.
          </Notice>
        ) : null}

        {saveError ? <Notice tone="rule">{saveError}</Notice> : null}

        <FilterBar
          searchLabel="Search inventory"
          searchPlaceholder="Product, size or SKU"
          searchValue={search}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          height={36}
          filters={[
            {
              label: "Stock",
              value: stockFilter,
              options: [
                { value: "", label: "All" },
                { value: "sold_out", label: "Sold out" },
              ],
              onChange: (value) => {
                setStockFilter(value as StockFilter);
                setPage(1);
              },
            },
          ]}
        />

        {paged.total === 0 ? (
          <StateBlock
            variant="empty"
            title={
              stockFilter === "sold_out"
                ? "Nothing sold out"
                : search.trim()
                  ? "No sizes match this search"
                  : "No products in inventory"
            }
            text={
              stockFilter === "sold_out"
                ? "Every size still has stock available. Clear the filter to see the full list."
                : search.trim()
                  ? "Clear the search, or try another product name or SKU."
                  : "Add a product in Store › Products, then come back to set stock."
            }
            onClearFilters={
              filtersActive
                ? () => {
                    setSearch("");
                    setStockFilter("");
                    setPage(1);
                  }
                : undefined
            }
          />
        ) : (
          <DataTable
            title="Inventory"
            columns={columns}
            rows={paged.rows}
            rowKey={(row) => row.key}
            minWidth={880}
            stacked={{
              // The SKU tells two products with one name, or two sizes, apart.
              title: (row) =>
                `${row.productTitle}${row.sizeLabel ? ` · ${row.sizeLabel}` : ""} (${row.sku})`,
              // The page has no h2: the cards sit straight under its h1.
              headingLevel: 2,
              facts: ["in_stock", "held", "available"],
            }}
            pager={{
              page: paged.page,
              pageSize: pageSize,
              total: paged.total,
              onPageChange: setPage,
              onPageSizeChange: (size: number) => {
                setPageSize(size);
                setPage(1);
              },
            }}
          />
        )}

        {mayWrite ? (
          <UnsavedBar
            changes={changes}
            saveWhat="stock"
            onSave={() => {
              saveMutation.mutate();
            }}
            onDiscard={discard}
            saving={saveMutation.isPending}
          />
        ) : null}
      </div>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Inventory"
        icon="inventory"
        tile="accent"
        subtitle="Know how many of each product and size the store has, and add stock before it sells out."
        sample
      />
      {body}
      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}
