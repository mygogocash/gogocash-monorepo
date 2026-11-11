"use client";

/**
 * Top brands redesign (#4218 / tab 31): choose which brands members see first
 * on the app home in one country — behind
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX=top-brands`.
 *
 * One order for phone and computer (board decision); Save writes the same
 * order to both lists.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { COMPILED_COUNTRIES } from "@gogocash/contracts";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isActiveGoGoCashOffer } from "@/lib/isActiveGoGoCashOffer";
import type { Offer } from "@/types/api";
import { pathImage } from "@/utils/helper";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import CountryPicker, { type CountryOption } from "../ui/CountryPicker";
import DetailPanelDock from "../ui/DetailPanelDock";
import ErrorLine from "../ui/ErrorLine";
import PhonePreview from "../ui/PhonePreview";
import SortableList from "../ui/SortableList";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import UnsavedBar from "../ui/UnsavedBar";
import TopBrandsAddPanel from "./TopBrandsAddPanel";
import {
  MAX_TOP_BRANDS,
  TOP_BRANDS_QUERY_KEY,
  draftRows,
  ordersEqual,
  toSaveEntries,
  type TopBrandPickerRow,
} from "./topBrandsModel";
import PageContainer from "../ui/PageContainer";

const MARKET_COUNTRIES: readonly CountryOption[] = COMPILED_COUNTRIES.map(
  (country) => ({ code: country.iso2, name: country.name }),
);

type DevicePreview = "phone" | "computer";

/**
 * Brands › Top brands. Boards 1A–1F.
 */
export default function TopBrandsPage() {
  const { can } = usePermissions();
  const canEdit = Boolean(can("brands:manage"));
  const queryClient = useQueryClient();

  const [market, setMarket] = useState("TH");
  const [device, setDevice] = useState<DevicePreview>("phone");
  const [draftOrder, setDraftOrder] = useState<string[] | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const countryName =
    MARKET_COUNTRIES.find((country) => country.code === market)?.name ??
    "Thailand";

  const topQuery = useQuery({
    queryKey: [...TOP_BRANDS_QUERY_KEY, market],
    queryFn: () => apiClient.getTopBrands(market === "TH" ? undefined : market),
    retry: false,
  });

  const serverOrder = useMemo(() => {
    const data = topQuery.data;
    if (!data) return [] as string[];
    return (
      data.orderMobile ??
      data.orderDesktop ??
      data.order ??
      (data.brandsMobile ?? data.brandsDesktop ?? data.brands ?? []).map(
        (entry) => entry.offerId,
      )
    );
  }, [topQuery.data]);

  const maxBrands = topQuery.data?.maxBrands ?? MAX_TOP_BRANDS;
  const order = draftOrder ?? serverOrder;

  const offerById = useMemo(() => {
    const map = new Map<string, Offer>();
    for (const offer of topQuery.data?.items ?? []) {
      map.set(offer._id, offer);
    }
    return map;
  }, [topQuery.data?.items]);

  const rows = useMemo(() => draftRows(order, offerById), [offerById, order]);
  const listedIds = useMemo(() => new Set(order), [order]);
  const atCap = order.length >= maxBrands;
  // Count differing positions / length for UnsavedBar.
  const changeCount = useMemo(() => {
    if (ordersEqual(order, serverOrder)) return 0;
    let n = Math.abs(order.length - serverOrder.length);
    const len = Math.min(order.length, serverOrder.length);
    for (let i = 0; i < len; i++) {
      if (order[i] !== serverOrder[i]) n += 1;
    }
    return Math.max(n, 1);
  }, [order, serverOrder]);

  const readKey = [...TOP_BRANDS_QUERY_KEY, market];
  const saveMutation = useMutation({
    mutationFn: async () => {
      // A failed re-read still holds the pre-save order. Refuse the write
      // until that read succeeds, so Save cannot put the stale order back.
      if (queryClient.getQueryState(readKey)?.status === "error") {
        throw new Error("Reload top brands before saving.");
      }
      const entries = toSaveEntries(order, offerById);
      return apiClient.saveTopBrands(
        { brandsDesktop: entries, brandsMobile: entries },
        market === "TH" ? undefined : market,
      );
    },
    onSuccess: async () => {
      setSaveError(null);
      setToast(null);
      try {
        await queryClient.invalidateQueries({ queryKey: readKey });
      } catch {
        // The read line shows the failed refetch. Do not claim Saved.
      }
      if (queryClient.getQueryState(readKey)?.status === "error") return;
      setDraftOrder(null);
      setToast({
        title: "Saved",
        text: `Top brands for ${countryName}`,
      });
    },
    onError: (error) => {
      setSaveError(
        getApiErrorMessage(error, "Couldn't save the top brands. Try again."),
      );
    },
  });

  const changeMarket = useCallback((code: string) => {
    const next = code || "TH";
    setMarket(next);
    setDraftOrder(null);
    setSaveError(null);
    setAddOpen(false);
  }, []);

  function writeOrder(next: string[]) {
    setDraftOrder(next);
    setSaveError(null);
  }

  function removeBrand(id: string) {
    writeOrder(order.filter((offerId) => offerId !== id));
  }

  function addBrand(row: TopBrandPickerRow) {
    if (!canEdit || atCap || row.added || row.disabled) return;
    writeOrder([...order, row.id]);
    // Keep panel open so the operator can add several; mark appears as Added.
    queryClient.setQueryData(
      [...TOP_BRANDS_QUERY_KEY, market],
      (prev: typeof topQuery.data) => {
        if (!prev) return prev;
        const already = prev.items.some((item) => item._id === row.id);
        if (already) return prev;
        // Minimal Offer stub so the list can render logo + name immediately.
        return {
          ...prev,
          items: [
            ...prev.items,
            {
              _id: row.id,
              offer_name: row.label,
              offer_name_display: row.label,
              logo_desktop: row.logo,
              logo_mobile: row.logo,
              disabled: false,
              status: "approved",
            } as Offer,
          ],
        };
      },
    );
  }

  function discard() {
    setDraftOrder(null);
    setSaveError(null);
  }

  const hasData = topQuery.data != null;
  const waiting = !hasData && (topQuery.isPending || topQuery.isLoading);
  let body = null;
  if (waiting) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading top brands"
      />
    );
  } else if (hasData && order.length === 0 && draftOrder === null) {
    body = (
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">
          <StateBlock
            variant="empty"
            title="None yet in this country"
            text="Add a brand to choose what members see first on the app home."
            action={
              canEdit ? (
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => setAddOpen(true)}
                >
                  Add a brand
                </Button>
              ) : undefined
            }
          />
        </div>
        <PhonePreview label={`Home preview, ${market}`}>
          <TopBrandsPhoneArt rows={[]} device={device} />
        </PhonePreview>
      </div>
    );
  } else if (hasData) {
    body = (
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-ggc-body text-ggc-ink-muted m-0 tabular-nums">
              {order.length} of {maxBrands}
            </p>
            <div
              role="group"
              aria-label="Preview device"
              className="flex gap-1"
            >
              <Button
                variant={device === "phone" ? "primary" : "secondary"}
                size="sm"
                aria-pressed={device === "phone"}
                onClick={() => setDevice("phone")}
              >
                Phone
              </Button>
              <Button
                variant={device === "computer" ? "primary" : "secondary"}
                size="sm"
                aria-pressed={device === "computer"}
                onClick={() => setDevice("computer")}
              >
                Computer
              </Button>
            </div>
            {canEdit ? (
              <Button
                variant="primary"
                size="header"
                disabled={atCap}
                aria-describedby={atCap ? "top-brands-full" : undefined}
                onClick={() => setAddOpen(true)}
              >
                Add a brand
              </Button>
            ) : null}
            {atCap ? (
              <p
                id="top-brands-full"
                className="text-ggc-caption text-ggc-ink-muted m-0"
              >
                The list is full ({maxBrands} brands). Remove one to add
                another.
              </p>
            ) : null}
          </div>

          {rows.length === 0 ? (
            <StateBlock
              variant="empty"
              title="None yet in this country"
              text="Add a brand to choose what members see first on the app home."
            />
          ) : (
            <SortableList
              label="Top brands in show order"
              items={rows.map((row) => ({ id: row.id, label: row.label }))}
              disabled={!canEdit}
              onReorder={(ordered) => {
                writeOrder(ordered.map((item) => item.id));
              }}
              renderItem={(item) => {
                const row = rows.find((candidate) => candidate.id === item.id);
                if (!row) return item.label;
                const active = (() => {
                  const offer = offerById.get(row.id);
                  return offer ? isActiveGoGoCashOffer(offer) : true;
                })();
                return (
                  <div
                    className={`flex min-w-0 flex-1 items-center gap-3 ${
                      active ? "" : "opacity-60"
                    }`}
                  >
                    <span className="bg-ggc-subtle rounded-ggc-md relative size-10 shrink-0 overflow-hidden">
                      {row.logo ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={pathImage(row.logo)}
                          alt=""
                          className="h-full w-full object-contain"
                        />
                      ) : null}
                    </span>
                    <span className="text-ggc-body text-ggc-ink min-w-0 flex-1 truncate font-medium">
                      {row.label}
                    </span>
                    {canEdit ? (
                      <Button
                        variant="textDanger"
                        size="sm"
                        aria-label={`Remove ${row.label}`}
                        onClick={() => removeBrand(row.id)}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </div>
                );
              }}
            />
          )}
        </div>

        <PhonePreview label={`Home preview, ${market}`}>
          <TopBrandsPhoneArt rows={rows} device={device} />
        </PhonePreview>
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Top brands"
        icon="star"
        tile="gold"
        subtitle="Choose which brands members see first on the app home page in one country, and in what order."
        actions={
          <CountryPicker
            countries={MARKET_COUNTRIES}
            value={
              MARKET_COUNTRIES.some((country) => country.code === market)
                ? market
                : "TH"
            }
            allLabel="Thailand"
            onChange={changeMarket}
          />
        }
      />

      {saveError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {saveError}
        </p>
      ) : null}

      {/* Stays mounted for the page's life. A failed read is passed through
          even when cached data is still on screen, and the list stays under it. */}
      <ErrorLine
        error={topQuery.isError ? topQuery.error : null}
        op="read"
        about="Could not load top brands."
        onRetry={() => void topQuery.refetch()}
        onReload={() => void topQuery.refetch()}
        listHref="/brands?tab=top-brands"
      />
      {body}

      <DetailPanelDock>
        <TopBrandsAddPanel
          open={addOpen}
          market={market === "TH" ? "" : market}
          listedIds={listedIds}
          atCap={atCap}
          canEdit={canEdit}
          onClose={() => setAddOpen(false)}
          onAdd={addBrand}
        />
      </DetailPanelDock>

      {canEdit && !topQuery.isError ? (
        <UnsavedBar
          changes={changeCount}
          saveWhat="top brands"
          country={countryName}
          saving={saveMutation.isPending}
          onSave={() => {
            if (topQuery.isError) return;
            void saveMutation.mutate();
          }}
          onDiscard={discard}
        />
      ) : null}

      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}

function TopBrandsPhoneArt({
  rows,
  device,
}: {
  rows: ReturnType<typeof draftRows>;
  device: DevicePreview;
}) {
  return (
    <div className="bg-ggc-subtle flex h-full w-full flex-col gap-3 p-4">
      <p className="text-ggc-caption text-ggc-ink-muted m-0 font-medium">
        {device === "phone" ? "Phone home" : "Computer home"}
      </p>
      {rows.length === 0 ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">No brands yet</p>
      ) : (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {rows.map((row) => (
            <div
              key={row.id}
              className="bg-ggc-surface border-ggc-line rounded-ggc-lg flex w-24 shrink-0 flex-col items-center gap-1 border p-2"
            >
              <span className="bg-ggc-subtle rounded-ggc-md relative size-12 overflow-hidden">
                {row.logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={pathImage(row.logo)}
                    alt=""
                    className="h-full w-full object-contain"
                  />
                ) : null}
              </span>
              <span className="text-ggc-caption text-ggc-ink truncate text-center">
                {row.label}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
