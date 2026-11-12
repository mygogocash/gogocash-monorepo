"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getStoreOrders,
  setStoreOrderStatus,
} from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import type { AdminV2CommerceOrder } from "@gogocash/contracts";

import { formatDateTimeLine } from "../format";
import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { useAddressView } from "../ui/useAddressView";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import StoreOrdersPanel from "./StoreOrdersPanel";
import {
  filterStoreOrders,
  formatOrderMoney,
  itemCountLabel,
  listNextAction,
  memberDisplayName,
  ORDER_STATUS_FILTERS,
  orderListStatusTone,
  orderListStatusWord,
  pageSlice,
  paymentFailedLine,
  type OrderNextAction,
  type OrderStatusFilter,
} from "./orderModel";
import {
  parseStoreOrderPageSize,
  parseStoreOrderStatus,
  storeOrderPagePatch,
  storeOrderSizePatch,
  storeOrderStatusPatch,
  storeOrdersViewCorrection,
} from "./storeOrdersAddress";

const ORDERS_QUERY_KEY = ["catalog", "store-orders"] as const;

type PendingAction = {
  orderId: string;
  action: OrderNextAction;
};

/**
 * Store orders redesign (tab 70, #4261). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-orders.
 *
 * Boards: 1A list, 1B order opened, 1C mark as refunded, 1D empty, 1E fail.
 * Status, page, Show and the open order are in the address (#5707 S13).
 * A search stays in the page. Mark as refunded records status + restocks;
 * Stripe money return stays manual with the confirm tick. History greys
 * until #4255 on live API.
 */
export default function StoreOrdersPage() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canManage = can("orders:manage");
  const canRefund = can("payments:refund");

  // An order number or a member stays in this component. Status, page, Show
  // and the open order are in the address (#5707 S13).
  const address = useAddressView();
  const { replace, openRecord, closeRecord, dropRecord } = address;
  const statusFilter = parseStoreOrderStatus(address.params);
  const pageSize = parseStoreOrderPageSize(address.params);
  const [search, setSearch] = useState("");
  // The address page was chosen under one search. The render after a new
  // search still has the old address page, so it reads page 1 (a flag set
  // during that render never reaches the committed one). The old page stays
  // ignored until the address page changes. A deep link's page stays.
  const [pageSearch, setPageSearch] = useState(search);
  const [seenPage, setSeenPage] = useState(address.page);
  if (address.page !== seenPage) {
    setSeenPage(address.page);
    setPageSearch(search);
  }
  const page = pageSearch === search ? address.page : 1;
  const [statusError, setStatusError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  useEffect(() => {
    const patch = storeOrdersViewCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  // The first run is the address the page opened on. A later search only
  // drops the page. The typed words are not written.
  const searchSeen = useRef<string | null>(null);
  useEffect(() => {
    if (searchSeen.current === search) return;
    const first = searchSeen.current === null;
    searchSeen.current = search;
    if (first) return;
    replace({ page: null });
  }, [search, replace]);

  const listQ = useQuery({
    queryKey: ORDERS_QUERY_KEY,
    queryFn: () => getStoreOrders({ limit: 100 }),
    retry: false,
  });

  const orders = listQ.data ?? [];

  const filtered = useMemo(
    () => filterStoreOrders(orders, { status: statusFilter, search }),
    [orders, search, statusFilter],
  );

  // The address page is not clamped. A page the loaded list does not fill
  // is dropped below, and the open order is kept: the panel follows the
  // whole list, not the page on screen.
  const pageRows = useMemo(
    () => pageSlice(filtered, page, pageSize),
    [filtered, page, pageSize],
  );

  const selected = orders.find((row) => row._id === address.openId) ?? null;
  // A bad `open` is stripped by `useAddressView`. A well-formed id stays
  // until this list answers, then leaves when that order is not in it.
  const missingOpen =
    listQ.isSuccess && address.openId !== null && selected === null
      ? address.openId
      : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  const stalePage = listQ.isSuccess && page > 1 && pageRows.length === 0;
  useEffect(() => {
    if (stalePage) replace({ page: null });
  }, [stalePage, replace]);

  const statusMutation = useMutation({
    mutationFn: async ({
      orderId,
      action,
    }: PendingAction): Promise<AdminV2CommerceOrder> =>
      setStoreOrderStatus(orderId, { status: action.status }),
    onSuccess: async (updated) => {
      setStatusError(null);
      setConfirmError(null);
      setPending(null);
      openRecord(updated._id);
      await queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
    },
    onError: (error) => {
      const message = getApiErrorMessage(error, "Could not change status");
      if (
        pending?.action.status === "refunded" ||
        pending?.action.status === "cancelled"
      ) {
        setConfirmError(message);
      } else {
        setStatusError(message);
        setPending(null);
      }
    },
  });

  const runAction = useCallback(
    (orderId: string, action: OrderNextAction) => {
      setStatusError(null);
      setConfirmError(null);
      if (action.status === "refunded" || action.status === "cancelled") {
        setPending({ orderId, action });
        return;
      }
      openRecord(orderId);
      statusMutation.mutate({ orderId, action });
    },
    [openRecord, statusMutation],
  );

  const columns = useMemo<DataTableColumn<AdminV2CommerceOrder>[]>(
    () => [
      {
        key: "order",
        header: "Order",
        width: "minmax(0, 1.4fr)",
        cell: (row) => (
          <TextCell strong sub={itemCountLabel(row.items.length)}>
            {row.order_number}
          </TextCell>
        ),
      },
      {
        key: "member",
        header: "Member",
        width: "minmax(0, 1.2fr)",
        // D3: the username over the ID with its Copy; the ID alone with
        // "Copy user ID" when there is none.
        cell: (row) => (
          <MemberCell name={memberDisplayName(row)} id={row.user_id} />
        ),
      },
      {
        key: "total",
        header: "Total",
        width: "140px",
        type: "money",
        cell: (row) => formatOrderMoney(row.total_amount, row.currency),
      },
      {
        key: "status",
        header: "Status",
        width: "180px",
        cell: (row) => {
          const word = orderListStatusWord(row.status);
          const failed = paymentFailedLine(row);
          return (
            <StatusPill
              label={word}
              tone={orderListStatusTone(word)}
              sub={
                failed ? (
                  <span className="text-ggc-danger">{failed}</span>
                ) : undefined
              }
            />
          );
        },
      },
      {
        key: "made",
        header: "Made",
        width: "150px",
        cell: (row) => formatDateTimeLine(row.createdAt),
      },
      {
        key: "actions",
        header: "Actions",
        hideHeader: true,
        width: "220px",
        align: "end",
        cell: (row) => {
          const next = listNextAction(row);
          const showNext =
            next && canManage && !(next.needsRefundPermission && !canRefund);
          return (
            <div className="flex flex-wrap justify-end gap-1">
              <Button
                type="button"
                variant="text"
                size="sm"
                aria-label={`Open ${row.order_number}`}
                onClick={() => {
                  setStatusError(null);
                  openRecord(row._id);
                }}
              >
                Open
              </Button>
              {showNext && next ? (
                <Button
                  type="button"
                  variant={
                    next.tone === "danger" ? "dangerOutline" : "secondary"
                  }
                  size="sm"
                  aria-label={`${next.label} ${row.order_number}`}
                  onClick={() => runAction(row._id, next)}
                >
                  {next.label}
                </Button>
              ) : null}
            </div>
          );
        },
      },
    ],
    [canManage, canRefund, openRecord, runAction],
  );

  const pendingOrder =
    orders.find((row) => row._id === pending?.orderId) ?? null;
  const refundConfirm = pending?.action.status === "refunded";

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        timeZoneNote="viewer"
        title="Store orders"
        icon="receipt"
        tile="accent"
        subtitle="Move each store order from paid to sent, and refund when needed."
        sample
      />

      <FilterBar
        searchLabel="Search orders"
        searchPlaceholder="Order number or member"
        searchValue={search}
        onSearchChange={setSearch}
        filters={[
          {
            label: "Status",
            value: statusFilter,
            options: ORDER_STATUS_FILTERS.map((option) => ({
              value: option.value,
              label: option.label,
            })),
            onChange: (value) => {
              replace(storeOrderStatusPatch(value as OrderStatusFilter));
            },
          },
        ]}
      />

      {statusError ? (
        <Notice tone="rule">Could not change status. {statusError}</Notice>
      ) : null}

      {listQ.isLoading ? (
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading store orders"
        />
      ) : null}

      {listQ.isError ? (
        <StateBlock
          variant="error"
          what="store orders"
          reason={getApiErrorMessage(
            listQ.error,
            "The store orders request failed",
          )}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && orders.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No orders yet"
          text="Orders show here when a member pays in the GoGoCash store."
        />
      ) : null}

      {!listQ.isLoading &&
      !listQ.isError &&
      orders.length > 0 &&
      filtered.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No orders match these filters"
          text="Try another status, or clear the search."
          onClearFilters={() => {
            setSearch("");
            replace({ status: null, page: null });
          }}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && pageRows.length > 0 ? (
        <>
          <DataTable
            title="Store orders"
            columns={columns}
            rows={pageRows}
            rowKey={(row) => row._id}
            selectedKey={address.openId}
            density="list"
            minWidth={1080}
            stacked={{
              title: (row) => `Order ${row.order_number}`,
              // The page has no h2: the cards sit straight under its h1.
              headingLevel: 2,
              status: "status",
              facts: ["member", "total", "made"],
              action: "actions",
            }}
            pager={
              filtered.length > Math.min(pageSize, DEFAULT_PAGE_SIZE)
                ? {
                    page,
                    pageSize,
                    total: filtered.length,
                    onPageChange: (next) => replace(storeOrderPagePatch(next)),
                    onPageSizeChange: (size: number) =>
                      replace(storeOrderSizePatch(size)),
                  }
                : undefined
            }
          />
        </>
      ) : null}

      <DetailPanelDock>
        <StoreOrdersPanel
          open={selected !== null}
          order={selected}
          onClose={() => {
            closeRecord();
            setStatusError(null);
          }}
          canManage={canManage}
          canRefund={canRefund}
          busy={statusMutation.isPending && !pending}
          error={statusError}
          onAction={(action) => {
            if (!selected) return;
            runAction(selected._id, action);
          }}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={pending !== null}
        title={
          refundConfirm
            ? pendingOrder
              ? `Mark ${pendingOrder.order_number} as refunded?`
              : "Mark as refunded?"
            : pendingOrder
              ? `Cancel ${pendingOrder.order_number}?`
              : "Cancel order?"
        }
        consequence={
          refundConfirm
            ? "This records the refund and puts stock back. Return the money in Stripe yourself — GoGoCash does not send it."
            : "The member cannot pay this order anymore."
        }
        confirmLabel={
          refundConfirm
            ? pendingOrder
              ? `Mark ${pendingOrder.order_number} as refunded`
              : "Mark as refunded"
            : pendingOrder
              ? `Cancel ${pendingOrder.order_number}`
              : "Cancel order"
        }
        tone="danger"
        check={refundConfirm ? "I returned the money in Stripe" : undefined}
        busy={statusMutation.isPending}
        error={confirmError}
        onCancel={() => {
          setPending(null);
          setConfirmError(null);
        }}
        onConfirm={() => {
          if (pending) statusMutation.mutate(pending);
        }}
      />
    </div>
  );
}
