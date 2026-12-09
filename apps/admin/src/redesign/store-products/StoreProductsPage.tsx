"use client";

/**
 * Store › Products redesign (#4259 / tab 68): behind
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-products`.
 *
 * Boards: 1A list, 1B full-page edit, 1C archive ask, 1D no match, 1E could
 * not save (duplicate SKU). Pictures and "price before" stay greyed until
 * the server grows them (#4255).
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { safeMediaSrc } from "@/lib/securityPrimitives";
import type { CatalogShop } from "@/types/catalog";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  archiveStoreProduct,
  createStoreProduct,
  listStoreProducts,
  listStoreShops,
  updateStoreProduct,
} from "./productApi";
import {
  PRODUCT_CAP_NOTICE,
  PRODUCT_FETCH_LIMIT,
  STATUS_FILTER_OPTIONS,
  availableUnits,
  draftFromProduct,
  emptyProductDraft,
  filterProducts,
  formatSatangMoney,
  paginateProducts,
  productNameSub,
  productStatusWord,
  productTieBreak,
  type ProductDraft,
  type ProductSavePayload,
  type ProductStatusFilter,
} from "./productModel";
import StoreProductEditor from "./StoreProductEditor";
import type { AdminV2CatalogProduct } from "./productModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";

const PRODUCTS_QUERY_KEY = ["catalog", "products", "v2"] as const;
const SHOPS_QUERY_KEY = ["catalog", "shops"] as const;

type View =
  { kind: "list" } | { kind: "edit"; productId: string } | { kind: "add" };

/**
 * Products list and full-page editor.
 */
export default function StoreProductsPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayWrite = can("catalog:manage") && (canMutateGlobal ?? true);

  const [view, setView] = useState<View>({ kind: "list" });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ProductStatusFilter>("");
  const [shop, setShop] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);

  const [draft, setDraft] = useState<ProductDraft>(emptyProductDraft());
  const [baseline, setBaseline] = useState<ProductDraft>(emptyProductDraft());
  const [saveError, setSaveError] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const shopsQ = useQuery({
    queryKey: SHOPS_QUERY_KEY,
    queryFn: listStoreShops,
    retry: false,
  });
  const shops = shopsQ.data ?? [];

  const listQ = useQuery({
    queryKey: [...PRODUCTS_QUERY_KEY, shop],
    queryFn: () => listStoreProducts(shop ? { shop_slug: shop } : {}),
    retry: false,
  });

  const products = listQ.data ?? [];
  const atFetchCap = products.length >= PRODUCT_FETCH_LIMIT;

  const filtered = useMemo(
    () => filterProducts(products, { search, status, shop: "" }),
    [products, search, status],
  );
  const paged = useMemo(
    () => paginateProducts(filtered, page, pageSize),
    [filtered, page, pageSize],
  );
  const filtersActive = Boolean(search.trim() || status || shop);

  const invalidate = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: PRODUCTS_QUERY_KEY });
  }, [queryClient]);

  const saveMutation = useMutation({
    mutationFn: async (payload: ProductSavePayload) => {
      if (draft.id) return updateStoreProduct(draft.id, payload);
      return createStoreProduct(payload);
    },
    onSuccess: async () => {
      setSaveError(null);
      setView({ kind: "list" });
      await invalidate();
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save"));
    },
  });

  const archiveMutation = useMutation({
    mutationFn: async (id: string) => archiveStoreProduct(id),
    onSuccess: async () => {
      setArchiveError(null);
      setArchiveOpen(false);
      setView({ kind: "list" });
      await invalidate();
    },
    onError: (error) => {
      setArchiveError(
        getApiErrorMessage(error, "Could not archive this product"),
      );
    },
  });

  const openAdd = useCallback(() => {
    const first = shops[0];
    const next = emptyProductDraft(
      first
        ? { brandId: first._id, shopSlug: first.shop_slug ?? "" }
        : undefined,
    );
    setDraft(next);
    setBaseline(next);
    setSaveError(null);
    setView({ kind: "add" });
  }, [shops]);

  const openEdit = useCallback((product: AdminV2CatalogProduct) => {
    const next = draftFromProduct(product);
    setDraft(next);
    setBaseline(next);
    setSaveError(null);
    setArchiveOpen(false);
    setArchiveError(null);
    setView({ kind: "edit", productId: product._id });
  }, []);

  const shopFilterOptions = useMemo(() => {
    const fromShops = shops
      .map((row) => row.shop_slug)
      .filter((slug): slug is string => Boolean(slug));
    const fromProducts = products
      .map((row) => row.shop_slug)
      .filter((slug): slug is string => Boolean(slug));
    const slugs = [...new Set([...fromShops, ...fromProducts])].sort();
    return [
      { value: "", label: "All shops" },
      ...slugs.map((slug) => ({ value: slug, label: slug })),
    ];
  }, [products, shops]);

  const columns = useMemo<DataTableColumn<AdminV2CatalogProduct>[]>(
    () => [
      {
        key: "picture",
        header: "Picture",
        width: "72px",
        cell: (row) => {
          const safeSrc = safeMediaSrc(row.images?.[0]);
          return safeSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={safeSrc}
              alt=""
              className="border-ggc-line bg-ggc-subtle rounded-ggc-lg size-12 border object-cover"
            />
          ) : (
            <span className="bg-ggc-subtle rounded-ggc-lg block size-12" />
          );
        },
      },
      {
        key: "name",
        header: "Name",
        width: "minmax(0, 1.6fr)",
        cell: (row) => (
          <TextCell strong sub={productNameSub(row)}>
            {row.title}
          </TextCell>
        ),
      },
      {
        key: "shop",
        header: "Shop",
        width: "120px",
        cell: (row) => row.shop_slug || "—",
      },
      {
        key: "price",
        header: "Price",
        width: "120px",
        type: "money",
        cell: (row) => formatSatangMoney(row.price_amount, row.currency),
      },
      {
        key: "available",
        header: "Available",
        width: "120px",
        cell: (row) => {
          const units = availableUnits(row);
          return (
            <TextCell sub={units === 0 ? "Sold out" : undefined}>
              <span className={units === 0 ? "text-ggc-danger" : undefined}>
                {units}
              </span>
            </TextCell>
          );
        },
      },
      {
        key: "status",
        header: "Status",
        width: "110px",
        cell: (row) => <StatusPill status={productStatusWord(row.status)} />,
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
              aria-label={`Edit ${row.title}`}
              onClick={() => openEdit(row)}
            >
              Edit
            </Button>
          ) : null,
      },
    ],
    [mayWrite, openEdit],
  );

  if (view.kind !== "list") {
    const editing = products.find(
      (row) => view.kind === "edit" && row._id === view.productId,
    );
    return (
      <StoreProductEditor
        draft={draft}
        baseline={baseline}
        shops={shops as CatalogShop[]}
        canEdit={mayWrite}
        saving={saveMutation.isPending}
        saveError={saveError}
        onChange={setDraft}
        onSave={(payload) => saveMutation.mutate(payload)}
        onDiscard={() => {
          setDraft(baseline);
          setSaveError(null);
        }}
        onBack={() => {
          setView({ kind: "list" });
          setSaveError(null);
        }}
        canArchive={Boolean(editing && editing.status !== "archived")}
        onAskArchive={() => {
          setArchiveError(null);
          setArchiveOpen(true);
        }}
        archiveOpen={archiveOpen}
        archiveBusy={archiveMutation.isPending}
        archiveError={archiveError}
        onCancelArchive={() => {
          setArchiveOpen(false);
          setArchiveError(null);
        }}
        onConfirmArchive={() => {
          if (draft.id) archiveMutation.mutate(draft.id);
        }}
      />
    );
  }

  let body;
  if (listQ.isLoading) {
    body = (
      <StateBlock variant="loading" shape="rows" label="Loading products" />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="products"
        reason={getApiErrorMessage(
          listQ.error,
          "The catalog products request failed",
        )}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <FilterBar
          searchLabel="Search products"
          searchPlaceholder="Name or SKU"
          searchValue={search}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          filters={[
            {
              label: "Shop",
              value: shop,
              options: shopFilterOptions,
              onChange: (value) => {
                setShop(value);
                setPage(1);
              },
            },
            {
              label: "Status",
              value: status,
              options: STATUS_FILTER_OPTIONS.map((option) => ({
                value: option.value,
                label: option.label,
              })),
              onChange: (value) => {
                setStatus(value as ProductStatusFilter);
                setPage(1);
              },
            },
          ]}
        />

        {atFetchCap ? (
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {PRODUCT_CAP_NOTICE}
          </p>
        ) : null}

        {paged.total === 0 ? (
          <StateBlock
            variant="empty"
            title="No products match"
            text="Nothing matches these filters. Clear them to see every product, or add a product."
            onClearFilters={
              filtersActive
                ? () => {
                    setSearch("");
                    setStatus("");
                    setShop("");
                    setPage(1);
                  }
                : undefined
            }
            action={
              !filtersActive && mayWrite ? (
                <Button variant="primary" onClick={openAdd}>
                  Add a product
                </Button>
              ) : undefined
            }
          />
        ) : (
          <DataTable
            title="Products"
            columns={columns}
            rows={paged.rows}
            rowKey={(row) => row._id}
            minWidth={960}
            stacked={{
              title: (row) => `Product ${row.title}`,
              // Titles repeat; the SKU, else the slug, is the product's own.
              tieBreak: productTieBreak,
              // The page has no h2: the cards sit straight under its h1.
              headingLevel: 2,
              status: "status",
              facts: ["shop", "price", "available"],
              action: "actions",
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
      </div>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Products"
        icon="box"
        tile="accent"
        subtitle="Add and look after what the GoGoCash store sells: name, pictures, price, sizes and whether members can buy it."
        sample
        actions={
          mayWrite ? (
            <Button
              variant="primary"
              size="header"
              onClick={openAdd}
              aria-label="Add a product"
            >
              Add a product
            </Button>
          ) : null
        }
      />
      {body}
    </PageContainer>
  );
}
