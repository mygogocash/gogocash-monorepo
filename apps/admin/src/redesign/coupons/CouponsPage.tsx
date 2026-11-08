"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { COUPON_FORM_DEFAULTS, couponDataToForm } from "@/lib/couponForm";
import { buildCouponSubmitPayload } from "@/lib/couponSubmitPayload";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { CouponData, CouponRequestForm } from "@/types/coupon";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import type { StatusTone } from "../ui/statusTones";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import { deleteCoupon, listCoupons, saveCoupon } from "./couponApi";
import CouponEditor from "./CouponEditor";
import CouponNumbersPanel from "./CouponNumbersPanel";
import {
  buildCouponListRow,
  canDeleteCoupon,
  countCouponFrames,
  couponBrandFilterOptions,
  filterCouponsByFrame,
  type CouponFrameKey,
  type CouponListRow,
  type CouponStatusWords,
} from "./couponsModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

const STATUS_TONE: Record<CouponStatusWords, StatusTone> = {
  Live: "positive",
  "Starts later": "info",
  Ended: "returned",
  Off: "neutral",
  "Run out": "warning",
};

type PanelMode =
  { kind: "view"; id: string } | { kind: "add" } | { kind: "edit"; id: string };

/**
 * Page 48 · Coupons (#4237). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=coupons.
 *
 * Boards: 1A list + frames, 1B numbers, 1C add, 1D delete, 1E empty,
 * 1F loading, 1G could not load.
 */
export default function CouponsPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal, role, apiRole } = usePermissions();
  const mayWrite = can("coupon:manage") && (canMutateGlobal ?? true);
  const mayDelete = mayWrite && canDeleteCoupon({ role, apiRole });

  const [search, setSearch] = useState("");
  const [brand, setBrand] = useState("");
  const [frame, setFrame] = useState<CouponFrameKey | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [form, setForm] = useState<CouponRequestForm>(COUPON_FORM_DEFAULTS);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const listQ = useQuery({
    queryKey: ["coupons", "list", search],
    queryFn: () => listCoupons({ search, page: 1, limit: 100 }),
    retry: false,
  });

  const coupons = listQ.data?.data ?? [];
  const frameCounts = useMemo(() => countCouponFrames(coupons), [coupons]);
  const brandOptions = useMemo(
    () => couponBrandFilterOptions(coupons),
    [coupons],
  );
  const filtered = useMemo(() => {
    const byFrame = filterCouponsByFrame(coupons, frame);
    if (!brand) return byFrame;
    return byFrame.filter((row) => buildCouponListRow(row).brand === brand);
  }, [brand, coupons, frame]);
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageSafe = Math.min(page, totalPages);
  const pageRows = useMemo(() => {
    const start = (pageSafe - 1) * pageSize;
    return filtered
      .slice(start, start + pageSize)
      .map((row) => buildCouponListRow(row));
  }, [filtered, pageSafe, pageSize]);

  const couponById = useCallback(
    (id: string) => coupons.find((row) => row._id === id) ?? null,
    [coupons],
  );

  const deleteTarget = deleteId ? couponById(deleteId) : null;
  const viewCoupon =
    panel?.kind === "view" || panel?.kind === "edit"
      ? couponById(panel.id)
      : null;

  const saveMutation = useMutation({
    mutationFn: async () => {
      const today = todayDateValue();
      const quantity = form.unlimited_amount_enabled
        ? 0
        : Number(form.available_code_amount || 0);
      return saveCoupon(
        buildCouponSubmitPayload(form, {
          discount: Number(form.discount) || 0,
          quantity,
          today,
        }),
      );
    },
    onSuccess: async () => {
      setSaveError(null);
      setSaved(form.name.trim() || "Coupon");
      setPanel(null);
      await queryClient.invalidateQueries({ queryKey: ["coupons", "list"] });
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save this coupon"));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => deleteCoupon(id),
    onSuccess: async () => {
      setDeleteError(null);
      setDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["coupons", "list"] });
    },
    onError: (error) => {
      setDeleteError(getApiErrorMessage(error, "Could not delete this coupon"));
    },
  });

  const openAdd = useCallback(() => {
    setSaved(null);
    setSaveError(null);
    setForm(COUPON_FORM_DEFAULTS);
    setPanel({ kind: "add" });
  }, []);

  const openView = useCallback((coupon: CouponData) => {
    setSaved(null);
    setPanel({ kind: "view", id: coupon._id });
  }, []);

  const openEdit = useCallback((coupon: CouponData) => {
    setSaved(null);
    setSaveError(null);
    setForm(couponDataToForm(coupon));
    setPanel({ kind: "edit", id: coupon._id });
  }, []);

  const frameTypes = useMemo<SummaryType[]>(
    () => [
      {
        key: "live",
        label: "Live",
        color: "green",
        value: frameCounts.live,
        unit: frameCounts.live === 1 ? "coupon" : "coupons",
        title: "Show only live coupons",
        pressedTitle: "Show all coupons",
      },
      {
        key: "starts-later",
        label: "Starts later",
        color: "blue",
        value: frameCounts["starts-later"],
        unit: frameCounts["starts-later"] === 1 ? "coupon" : "coupons",
        title: "Show only coupons that start later",
        pressedTitle: "Show all coupons",
      },
      {
        key: "ended",
        label: "Ended",
        color: "grey",
        value: frameCounts.ended,
        unit: frameCounts.ended === 1 ? "coupon" : "coupons",
        title: "Show only ended coupons",
        pressedTitle: "Show all coupons",
      },
    ],
    [frameCounts],
  );

  const columns = useMemo<DataTableColumn<CouponListRow>[]>(
    () => [
      {
        key: "coupon",
        header: "Coupon",
        width: "minmax(0, 1.4fr)",
        cell: (row) => (
          <TextCell strong sub={row.code ? `Code ${row.code}` : "No code"}>
            {row.name}
          </TextCell>
        ),
      },
      {
        key: "brand",
        header: "Brand",
        width: "minmax(0, 1fr)",
        cell: (row) => row.brand,
      },
      {
        key: "discount",
        header: "Discount",
        width: "minmax(0, 1.2fr)",
        cell: (row) => (
          <TextCell sub={row.limitsLine}>{row.discountLine}</TextCell>
        ),
      },
      {
        key: "valid",
        header: "Valid",
        width: "minmax(0, 1.2fr)",
        cell: (row) => row.validDates,
      },
      {
        key: "copies",
        header: "Code copies",
        width: "120px",
        cell: () => <StateBlock variant="notYet" label="Code copies" />,
      },
      {
        key: "status",
        header: "Status",
        width: "150px",
        cell: (row) =>
          row.status === "Off" || row.status === "Run out" ? (
            <StatusPill
              label={row.status}
              tone={STATUS_TONE[row.status]}
              sub={row.statusDates ?? undefined}
            />
          ) : (
            <StatusPill
              status={row.status}
              sub={row.statusDates ?? undefined}
            />
          ),
      },
      {
        key: "actions",
        header: "Actions",
        hideHeader: true,
        width: mayDelete ? "168px" : mayWrite ? "140px" : "88px",
        align: "end",
        cell: (row) => {
          const coupon = couponById(row.id);
          if (!coupon) return null;
          return (
            <div className="flex flex-wrap justify-end gap-1">
              <Button
                type="button"
                variant="text"
                size="sm"
                aria-label={`View ${row.name}`}
                onClick={() => openView(coupon)}
              >
                View
              </Button>
              {mayWrite ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  aria-label={`Edit ${row.name}`}
                  onClick={() => openEdit(coupon)}
                >
                  Edit
                </Button>
              ) : null}
              {mayDelete ? (
                <Button
                  type="button"
                  variant="textDanger"
                  size="sm"
                  aria-label={`Delete ${row.name}`}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteId(row.id);
                  }}
                >
                  Delete
                </Button>
              ) : null}
            </div>
          );
        },
      },
    ],
    [couponById, mayDelete, mayWrite, openEdit, openView],
  );

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Coupons"
        icon="ticket"
        tile="accent"
        subtitle="Run brand discount codes members copy before they shop, and see which ones they use."
        sample
        actions={
          mayWrite ? (
            <Button
              variant="primary"
              size="header"
              onClick={openAdd}
              aria-label="Add a coupon"
            >
              Add a coupon
            </Button>
          ) : null
        }
      />

      {saved ? <Notice tone="confirmation">Saved {saved}.</Notice> : null}

      {!listQ.isLoading && !listQ.isError ? (
        <SummaryFrames
          totals={[
            {
              label: "Coupons",
              value: coupons.length,
              unit: coupons.length === 1 ? "coupon" : "coupons",
              sub: `Live ${frameCounts.live} · Starts later ${frameCounts["starts-later"]} · Ended ${frameCounts.ended}`,
            },
          ]}
          types={frameTypes}
          pressedKey={frame}
          onToggle={(key) => {
            setFrame((current) =>
              current === key ? null : (key as CouponFrameKey),
            );
            setPage(1);
          }}
          typeMinWidth={180}
        />
      ) : null}

      <FilterBar
        searchLabel="Search coupons"
        searchPlaceholder="Brand, name or code"
        searchValue={search}
        onSearchChange={(value) => {
          setSearch(value);
          setPage(1);
        }}
        filters={
          brandOptions.length > 0
            ? [
                {
                  label: "Brand",
                  value: brand,
                  options: [
                    { value: "", label: "All brands" },
                    ...brandOptions,
                  ],
                  onChange: (value) => {
                    setBrand(value);
                    setPage(1);
                  },
                },
              ]
            : []
        }
        height={36}
      />

      {listQ.isLoading ? (
        <StateBlock variant="loading" shape="rows" label="Loading coupons" />
      ) : null}

      {listQ.isError ? (
        <StateBlock
          variant="error"
          what="coupons"
          reason={getApiErrorMessage(listQ.error, "The coupons request failed")}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && coupons.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No coupons yet"
          text="Add a coupon so members can copy a brand discount code before they shop."
          action={
            mayWrite ? (
              <Button variant="primary" onClick={openAdd}>
                Add a coupon
              </Button>
            ) : null
          }
        />
      ) : null}

      {!listQ.isLoading &&
      !listQ.isError &&
      coupons.length > 0 &&
      filtered.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No coupons match this filter"
          text="Clear the frame or search to see more coupons."
          onClearFilters={() => {
            setFrame(null);
            setBrand("");
            setSearch("");
            setPage(1);
          }}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && pageRows.length > 0 ? (
        <DataTable
          title="Coupons"
          columns={columns}
          rows={pageRows}
          rowKey={(row) => row.id}
          selectedKey={
            panel?.kind === "view" || panel?.kind === "edit" ? panel.id : null
          }
          density="list"
          minWidth={1100}
          stacked={{
            title: (row) => row.name,
            // Names repeat across brands ("Welcome 10%" for two shops).
            tieBreak: (row) => row.brand,
            status: "status",
            facts: ["brand", "discount", "valid"],
            action: "actions",
            // The page's h1 is the only heading above the list.
            headingLevel: 2,
          }}
          pager={{
            page: pageSafe,
            pageSize: pageSize,
            total,
            onPageChange: setPage,
            onPageSizeChange: (size: number) => {
              setPageSize(size);
              setPage(1);
            },
          }}
        />
      ) : null}

      <DetailPanelDock>
        <CouponNumbersPanel
          open={panel?.kind === "view"}
          coupon={viewCoupon}
          canManage={mayWrite}
          onClose={() => setPanel(null)}
          onEdit={viewCoupon ? () => openEdit(viewCoupon) : undefined}
        />
        <CouponEditor
          open={panel?.kind === "add" || panel?.kind === "edit"}
          mode={panel?.kind === "edit" ? "edit" : "add"}
          form={form}
          onChange={setForm}
          onClose={() => {
            setPanel(null);
            setSaveError(null);
          }}
          onSave={() => saveMutation.mutate()}
          busy={saveMutation.isPending}
          readOnly={!mayWrite}
          error={saveError}
          brandFallback={viewCoupon ? buildCouponListRow(viewCoupon).brand : ""}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={deleteId !== null}
        title={
          deleteTarget ? `Delete ${deleteTarget.name}?` : "Delete this coupon?"
        }
        consequence="Members stop seeing this code. You cannot undo this from the list."
        confirmLabel={
          deleteTarget ? `Delete ${deleteTarget.name}` : "Delete coupon"
        }
        tone="danger"
        busy={deleteMutation.isPending}
        error={deleteError}
        onCancel={() => {
          setDeleteId(null);
          setDeleteError(null);
        }}
        onConfirm={() => {
          if (deleteId) deleteMutation.mutate(deleteId);
        }}
      />
    </div>
  );
}

function todayDateValue(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}
