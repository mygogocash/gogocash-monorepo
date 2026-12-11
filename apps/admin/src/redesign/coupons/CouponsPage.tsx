"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
import { useAddressView } from "../ui/useAddressView";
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
import {
  couponsClearPatch,
  couponsFramePatch,
  couponsPagePatch,
  couponsSizePatch,
  couponsViewCorrection,
  parseCouponsFrame,
  parseCouponsPageSize,
} from "./couponsAddress";

const STATUS_TONE: Record<CouponStatusWords, StatusTone> = {
  Live: "positive",
  "Starts later": "info",
  Ended: "returned",
  Off: "neutral",
  "Run out": "warning",
};

type EditorMode = { kind: "add" } | { kind: "edit"; id: string };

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

  // The search and the Brand filter (a brand name) stay in this component.
  // The frame, page, Show and the open coupon's id are in the address
  // (#5707 S13): fixed words, numbers and an id.
  const address = useAddressView();
  const { replace, openRecord, closeRecord, dropRecord } = address;
  const frame = parseCouponsFrame(address.params);
  const pageSize = parseCouponsPageSize(address.params);
  const [search, setSearch] = useState("");
  const [brand, setBrand] = useState("");
  // Local filters render before the address applies their page reset.
  // Ignore the old page until the address catches up.
  const filterKey = `${search}\0${brand}`;
  const [pageFilter, setPageFilter] = useState(filterKey);
  const [seenPage, setSeenPage] = useState(address.page);
  if (address.page !== seenPage) {
    setSeenPage(address.page);
    setPageFilter(filterKey);
  }
  const page = pageFilter === filterKey ? address.page : 1;
  const [editor, setEditor] = useState<EditorMode | null>(null);
  const [form, setForm] = useState<CouponRequestForm>(COUPON_FORM_DEFAULTS);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const listQ = useQuery({
    queryKey: ["coupons", "list", search],
    queryFn: () => listCoupons({ search, page: 1, limit: 100 }),
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
  // Only a successful read from this visit can correct the address.
  const listLanded = listQ.isSuccess && listQ.isFetchedAfterMount;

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

  useEffect(() => {
    const patch = couponsViewCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  // A deep link or Back to a page the list no longer fills shows the last
  // page, and the address says so.
  const pastEnd = listLanded && page !== pageSafe;
  useEffect(() => {
    if (pastEnd) replace(couponsPagePatch(pageSafe));
  }, [pastEnd, pageSafe, replace]);

  const openId = address.openId;
  const pageRef = useRef<HTMLDivElement>(null);
  const viewButtons = useRef(new Map<string, HTMLButtonElement>());
  const lastOpened = useRef<string | null>(null);
  useEffect(() => {
    if (openId !== null) lastOpened.current = openId;
  }, [openId]);

  // An address-driven open can leave DetailPanel without an opener.
  function returnFocus(): HTMLElement | null {
    const id = lastOpened.current;
    const view = id === null ? null : viewButtons.current.get(id);
    return (
      view ?? pageRef.current?.querySelector('input[type="search"]') ?? null
    );
  }

  const listed = openId === null ? null : couponById(openId);
  const [held, setHeld] = useState<{
    coupon: CouponData;
    search: string;
    confirmed: boolean;
  } | null>(null);
  const [seenOpenId, setSeenOpenId] = useState(openId);
  if (seenOpenId !== openId) {
    setSeenOpenId(openId);
    if (openId === null) setHeld(null);
  }
  // A pending read can supply a cached row until this visit confirms the coupon.
  // Only a successful omission for the held row's source search invalidates it.
  const keepConfirmed =
    held !== null &&
    held.confirmed &&
    !listLanded &&
    held.coupon._id === openId;
  if (
    listed !== null &&
    !keepConfirmed &&
    (held?.coupon !== listed ||
      held.search !== search ||
      held.confirmed !== listLanded)
  ) {
    setHeld({ coupon: listed, search, confirmed: listLanded });
  }
  // While this visit's confirmed copy is held, a cached row from a pending
  // read is older than it, so the panel and its Edit use the held copy.
  const viewCoupon = keepConfirmed
    ? held.coupon
    : (listed ??
      (held !== null &&
      held.coupon._id === openId &&
      !(listLanded && held.search === search)
        ? held.coupon
        : null));
  const missingOpen =
    listLanded && openId !== null && viewCoupon === null ? openId : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  const deleteTarget = deleteId ? couponById(deleteId) : null;
  const editCoupon = editor?.kind === "edit" ? couponById(editor.id) : null;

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
      setEditor(null);
      await queryClient.invalidateQueries({ queryKey: ["coupons", "list"] });
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save this coupon"));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => deleteCoupon(id),
    onSuccess: async (_data, id) => {
      setDeleteError(null);
      setDeleteId(null);
      dropRecord(id);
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
    setEditor({ kind: "add" });
    closeRecord();
  }, [closeRecord]);

  const openView = useCallback(
    (coupon: CouponData) => {
      setSaved(null);
      setEditor(null);
      openRecord(coupon._id);
    },
    [openRecord],
  );

  const openEdit = useCallback(
    (coupon: CouponData) => {
      setSaved(null);
      setSaveError(null);
      setForm(couponDataToForm(coupon));
      setEditor({ kind: "edit", id: coupon._id });
      closeRecord();
    },
    [closeRecord],
  );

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
                ref={(node) => {
                  if (node) viewButtons.current.set(row.id, node);
                  else viewButtons.current.delete(row.id);
                }}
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
    <div
      ref={pageRef}
      className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5"
    >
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
            replace(
              couponsFramePatch(frame === key ? null : (key as CouponFrameKey)),
            );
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
          replace(couponsPagePatch(1));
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
                    replace(couponsPagePatch(1));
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
            setBrand("");
            setSearch("");
            replace(couponsClearPatch());
          }}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && pageRows.length > 0 ? (
        <DataTable
          title="Coupons"
          columns={columns}
          rows={pageRows}
          rowKey={(row) => row.id}
          selectedKey={editor?.kind === "edit" ? editor.id : openId}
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
            onPageChange: (next: number) => replace(couponsPagePatch(next)),
            onPageSizeChange: (size: number) => replace(couponsSizePatch(size)),
          }}
        />
      ) : null}

      <DetailPanelDock>
        <CouponNumbersPanel
          open={editor === null && viewCoupon !== null}
          coupon={viewCoupon}
          canManage={mayWrite}
          onClose={closeRecord}
          onEdit={viewCoupon ? () => openEdit(viewCoupon) : undefined}
          returnFocus={returnFocus}
        />
        <CouponEditor
          open={editor !== null}
          mode={editor?.kind === "edit" ? "edit" : "add"}
          form={form}
          onChange={setForm}
          onClose={() => {
            setEditor(null);
            setSaveError(null);
          }}
          onSave={() => saveMutation.mutate()}
          busy={saveMutation.isPending}
          readOnly={!mayWrite}
          error={saveError}
          brandFallback={editCoupon ? buildCouponListRow(editCoupon).brand : ""}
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
