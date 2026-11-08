"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";

import { usePermissions } from "@/hooks/usePermissions";
import { catalogApi } from "@/lib/api/catalogApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { CatalogProduct, CommerceOrder } from "@/types/catalog";

import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import IdCopy from "../ui/IdCopy";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import { productTieBreak } from "../store-products/productModel";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import {
  formatCatalogMoney,
  isStoreOpen,
  liveBannerCount,
  orderNextStep,
  orderStatusWords,
  ordersToDo,
  paidSalesMinor,
  shownShopCount,
  soldOutProducts,
} from "./storeOverviewModel";
import PageContainer from "../ui/PageContainer";

/**
 * Store overview (redesign tab 65, #4256). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-overview on `/catalog`.
 *
 * Boards: 1A overview, 1B store not open, 1C nothing to do, 1D country team,
 * 1E could not load. Member names on orders stay greyed until #4255.
 */

const FIRST_STEPS = [
  { href: "/catalog/banners", label: "Add a store banner" },
  { href: "/catalog/shops", label: "Show a shop" },
  { href: "/catalog/products", label: "Publish a product" },
] as const;

export default function StoreOverviewPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayWriteOrders = can("orders:manage") && (canMutateGlobal ?? true);
  const countryReadOnly = canMutateGlobal === false;

  const bannersQ = useQuery({
    queryKey: ["catalog", "banners"],
    queryFn: catalogApi.banners,
    retry: false,
  });
  const shopsQ = useQuery({
    queryKey: ["catalog", "shops"],
    queryFn: catalogApi.shops,
    retry: false,
  });
  const productsQ = useQuery({
    queryKey: ["catalog", "products"],
    queryFn: catalogApi.products,
    retry: false,
  });
  const ordersQ = useQuery({
    queryKey: ["catalog", "orders"],
    queryFn: catalogApi.orders,
    retry: false,
  });

  const queries = [bannersQ, shopsQ, productsQ, ordersQ];
  const loadError = queries.find((query) => query.isError)?.error;
  const loading =
    queries.some((query) => query.isPending) &&
    queries.every((query) => query.data === undefined);

  const banners = bannersQ.data ?? [];
  const shops = shopsQ.data ?? [];
  const products = productsQ.data ?? [];
  const orders = ordersQ.data ?? [];

  const open = isStoreOpen(shops, products);
  const liveBanners = liveBannerCount(banners);
  const shownShops = shownShopCount(shops);
  const soldOut = soldOutProducts(products);
  const todo = ordersToDo(orders);
  const salesMinor = paidSalesMinor(orders);
  const currency = orders[0]?.currency || "THB";

  const statusMutation = useMutation({
    mutationFn: ({
      orderId,
      nextStatus,
    }: {
      orderId: string;
      nextStatus: "processing" | "fulfilled";
    }) => catalogApi.updateOrderStatus(orderId, { status: nextStatus }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["catalog", "orders"] });
    },
  });

  const totals: SummaryTotal[] = [
    {
      label: "Banners live",
      value: String(liveBanners),
      unit: liveBanners === 1 ? "banner" : "banners",
    },
    {
      label: "Shops shown",
      value: String(shownShops),
      unit: shownShops === 1 ? "shop" : "shops",
    },
    {
      label: "Products",
      value: String(products.length),
      unit: products.length === 1 ? "product" : "products",
      foot: soldOut.length > 0 ? `${soldOut.length} sold out` : "None sold out",
    },
    {
      label: "Paid sales",
      value: formatCatalogMoney(salesMinor, currency),
      unit: "",
    },
  ];

  const orderColumns: DataTableColumn<CommerceOrder>[] = [
    {
      key: "order",
      header: "Order",
      width: "minmax(120px, 0.9fr)",
      cell: (row) => (
        <TextCell
          strong
          id={{ value: row._id, copyLabel: `Copy order ID ${row._id}` }}
        >
          {row.order_number}
        </TextCell>
      ),
    },
    {
      key: "member",
      header: "Member",
      width: "minmax(160px, 1.1fr)",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-1">
          <StateBlock variant="waiting">
            <span className="text-ggc-body text-ggc-ink font-bold">
              Member name
            </span>
          </StateBlock>
          {/* D3: no username yet, so the kit cell's ID line, "Copy user ID". */}
          <MemberCell name={null} id={row.user_id} />
        </span>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      width: "minmax(110px, 0.7fr)",
      type: "money",
      cell: (row) => (
        <TextCell strong>
          {formatCatalogMoney(row.total_amount, row.currency)}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(100px, 0.7fr)",
      cell: (row) => (
        <StatusPill
          label={orderStatusWords(row.status)}
          tone={
            row.status === "paid"
              ? "info"
              : row.status === "processing"
                ? "warning"
                : "neutral"
          }
        />
      ),
    },
  ];
  if (mayWriteOrders) {
    orderColumns.push({
      key: "action",
      header: "Action",
      width: "140px",
      cell: (row) => {
        const step = orderNextStep(row);
        if (!step) return <TextCell>—</TextCell>;
        return (
          <Button
            variant="secondary"
            size="sm"
            disabled={statusMutation.isPending}
            onClick={() =>
              statusMutation.mutate({
                orderId: row._id,
                nextStatus: step.nextStatus,
              })
            }
          >
            {step.label}
          </Button>
        );
      },
    });
  }

  const soldOutColumns: readonly DataTableColumn<CatalogProduct>[] = [
    {
      key: "product",
      header: "Product",
      width: "minmax(160px, 1.4fr)",
      cell: (row) => <TextCell strong>{row.title}</TextCell>,
    },
    {
      key: "sku",
      header: "SKU",
      width: "minmax(100px, 0.8fr)",
      cell: (row) => (
        <IdCopy
          id={row.default_sku}
          copyLabel={`Copy SKU ${row.default_sku}`}
        />
      ),
    },
    {
      key: "stock",
      header: "Available",
      width: "minmax(80px, 0.5fr)",
      cell: () => <TextCell>0</TextCell>,
    },
    {
      key: "open",
      // Named for screen readers only: a header cell with no name reads as
      // an unnamed column (#5705 review round 1, L3).
      header: "Open stock",
      hideHeader: true,
      width: "120px",
      cell: () => (
        <ButtonLink variant="secondary" size="sm" href="/catalog/inventory">
          Open stock
        </ButtonLink>
      ),
    },
  ];

  let body;
  if (loading && !bannersQ.data && !shopsQ.data) {
    body = (
      <StateBlock
        variant="loading"
        shape="frames"
        count={4}
        label="Loading the store overview"
      />
    );
  } else if (loadError) {
    body = (
      <StateBlock
        variant="error"
        what="the store overview"
        reason={getApiErrorMessage(loadError, "the server did not answer.")}
        onRetry={() => {
          void bannersQ.refetch();
          void shopsQ.refetch();
          void productsQ.refetch();
          void ordersQ.refetch();
        }}
      />
    );
  } else {
    body = (
      <>
        {countryReadOnly ? (
          <Notice tone="rule">
            Country teams can read the store overview. Packing and sending stay
            with head office.
          </Notice>
        ) : null}

        {!open ? (
          <Notice tone="rule">
            The store is not open. Show one shop and publish one product before
            members can buy.
          </Notice>
        ) : null}

        <SummaryFrames totals={totals} />

        {!open ? (
          <div className="flex flex-col gap-2">
            <p className="text-ggc-body text-ggc-ink m-0 font-medium">
              First steps
            </p>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {FIRST_STEPS.map((step) => (
                <li key={step.href}>
                  <Link
                    href={step.href}
                    className="text-ggc-body text-ggc-accent-strong font-medium underline-offset-2 hover:underline"
                  >
                    {step.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {todo.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No orders to do"
            text="Paid and packing orders will show here when members buy."
          />
        ) : (
          <>
            {/* The cards below 768px sit one level under this heading, so a
                second list's cards do not sit beside the first list's. */}
            <h2 className="sr-only">Orders to do</h2>
            <DataTable
              title="Orders to do"
              columns={orderColumns}
              rows={todo}
              rowKey={(row) => row._id}
              // Both tables keep the 1000px least width they always had,
              // until this page gets its own fit pass (#5707 review round 1,
              // L2).
              minWidth={1000}
              density="list"
              stacked={{
                title: (row) => `Order ${row.order_number}`,
                status: "status",
                facts: ["member", "amount"],
                // The column is only there for an admin who may move orders.
                action: mayWriteOrders ? "action" : undefined,
              }}
            />
          </>
        )}

        {soldOut.length === 0 ? (
          <StateBlock
            variant="empty"
            title="Nothing sold out"
            text="Products that hit zero available stock will show here."
          />
        ) : (
          <>
            <h2 className="sr-only">Sold out</h2>
            <DataTable
              title="Sold out"
              columns={soldOutColumns}
              rows={soldOut}
              rowKey={(row) => row._id}
              minWidth={1000}
              density="list"
              stacked={{
                title: (row) => `Sold out ${row.title}`,
                tieBreak: productTieBreak,
                // The Product cell is the title alone.
                titleColumn: "product",
                facts: ["sku", "stock"],
                action: "open",
              }}
            />
          </>
        )}

        {statusMutation.isError ? (
          <Notice tone="rule">
            {getApiErrorMessage(
              statusMutation.error,
              "Could not update that order.",
            )}
          </Notice>
        ) : null}
      </>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Store overview"
        icon="chart"
        subtitle="See the GoGoCash store at a glance and know what needs you today: orders to pack or send, and products that sold out."
      />
      {body}
    </PageContainer>
  );
}
