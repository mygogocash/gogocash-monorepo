"use client";

/**
 * Flash sale redesign (#4240 / tab 51): behind
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX=flash-sale`.
 *
 * Boards: 1A list + frames, 1B new, 1C edit while live, 1D overlap, 1E saved,
 * 1F none yet.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";

import { useNowMs } from "@/components/flash-sale/useNowMs";
import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { usePermissions } from "@/hooks/usePermissions";
import {
  createAdminFlashSale,
  fetchAdminFlashSales,
  updateAdminFlashSale,
} from "@/lib/flashSaleApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { parseMarketFilter } from "@/lib/marketFilter";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import FlashSaleEditor from "./FlashSaleEditor";
import {
  couponsInCampaign,
  draftFromCampaign,
  emptyFlashSaleDraft,
  filterFlashSalesByFrame,
  flashSaleDraftToInput,
  flashSaleFrameCounts,
  flashSaleFrameFoot,
  FLASH_SALE_FRAME_META,
  flashSaleMarketClock,
  flashSaleStatusPill,
  flashSaleStatusWord,
  flashSaleCardTitle,
  formatFlashSaleWhen,
  sortFlashSaleCampaigns,
  type FlashSaleAdminCampaign,
  type FlashSaleDraft,
  type FlashSaleFrameKey,
} from "./flashSaleModel";
import PageContainer from "../ui/PageContainer";

const QUERY_KEY = ["admin", "flash-sales"] as const;

type EditorState =
  | { kind: "closed" }
  | { kind: "add"; draft: FlashSaleDraft }
  | {
      kind: "edit";
      campaignId: string;
      draft: FlashSaleDraft;
    };

/**
 * Marketing › Flash sale.
 */
export default function FlashSalePage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayWrite = Boolean(can("banner:manage") && (canMutateGlobal ?? true));
  const { options: marketOptions } = useLiveMarketFilterOptions();

  const marketSelectOptions = marketOptions
    .filter((row) => row.value)
    .map((row) => ({ value: row.value, label: row.label }));
  const market =
    parseMarketFilter(searchParams.get("market")) ??
    marketSelectOptions[0]?.value ??
    "TH";
  const clock = useMemo(() => flashSaleMarketClock(market), [market]);
  const nowMs = useNowMs(30_000);

  const [frame, setFrame] = useState<FlashSaleFrameKey | null>(null);
  const [editor, setEditor] = useState<EditorState>({ kind: "closed" });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const listQ = useQuery({
    queryKey: [...QUERY_KEY, market],
    queryFn: () => fetchAdminFlashSales(market),
    retry: false,
  });

  const campaigns = listQ.data ?? [];
  const sorted = useMemo(
    () => sortFlashSaleCampaigns(campaigns, nowMs),
    [campaigns, nowMs],
  );
  const filtered = useMemo(
    () => filterFlashSalesByFrame(sorted, frame, nowMs),
    [sorted, frame, nowMs],
  );
  const counts = useMemo(
    () => flashSaleFrameCounts(campaigns, nowMs),
    [campaigns, nowMs],
  );

  const setMarket = useCallback(
    (code: string) => {
      const next = code || market;
      const params = new URLSearchParams(searchParams.toString());
      params.set("market", next);
      router.replace(`${pathname}?${params.toString()}`);
      setEditor({ kind: "closed" });
      setFrame(null);
      setSaveError(null);
    },
    [market, pathname, router, searchParams],
  );

  const invalidate = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  }, [queryClient]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (editor.kind === "closed") throw new Error("No draft open");
      const input = flashSaleDraftToInput(editor.draft, market, clock);
      if (!input) throw new Error("Fix the problems before saving.");
      if (editor.kind === "edit") {
        return updateAdminFlashSale(editor.campaignId, input);
      }
      return createAdminFlashSale(input);
    },
    onSuccess: async (saved) => {
      setSaveError(null);
      setEditor({ kind: "closed" });
      setToast({
        title: "Saved",
        text: `${saved.title} · ${market}`,
      });
      await invalidate();
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save"));
    },
  });

  const openAdd = useCallback(() => {
    setSaveError(null);
    setEditor({ kind: "add", draft: emptyFlashSaleDraft() });
  }, []);

  const openEdit = useCallback(
    (campaign: FlashSaleAdminCampaign) => {
      setSaveError(null);
      setEditor({
        kind: "edit",
        campaignId: campaign.id,
        draft: draftFromCampaign(campaign, clock),
      });
    },
    [clock],
  );

  const frameTypes: SummaryType[] = FLASH_SALE_FRAME_META.map((meta) => {
    const value = counts[meta.key];
    return {
      key: meta.key,
      label: meta.label,
      color: meta.color,
      value: String(value),
      unit: value === 1 ? meta.unitOne : meta.unitMany,
      title: `Show only ${meta.label.toLowerCase()}`,
      pressedTitle: "Show every flash sale",
      sub: flashSaleFrameFoot(meta.key, campaigns, clock, nowMs),
    };
  });

  const columns = useMemo<DataTableColumn<FlashSaleAdminCampaign>[]>(
    () => [
      {
        key: "sale",
        header: "Flash sale",
        width: "minmax(0, 1.6fr)",
        cell: (row) => (
          <TextCell strong sub={row.subtitle?.trim() || undefined}>
            {row.title}
          </TextCell>
        ),
      },
      {
        key: "starts",
        header: "Starts",
        width: "150px",
        cell: (row) => formatFlashSaleWhen(row.startsAt, clock),
      },
      {
        key: "ends",
        header: "Ends",
        width: "150px",
        cell: (row) => formatFlashSaleWhen(row.endsAt, clock),
      },
      {
        key: "coupons",
        header: "Coupons in it",
        width: "120px",
        cell: (row) => {
          const count = couponsInCampaign(row);
          return count === 1 ? "1 item" : `${count} items`;
        },
      },
      {
        key: "status",
        header: "Status",
        width: "130px",
        cell: (row) => {
          const word = flashSaleStatusWord(row, nowMs);
          const pill = flashSaleStatusPill(word);
          return "status" in pill ? (
            <StatusPill status={pill.status} />
          ) : (
            <StatusPill label={pill.label} tone={pill.tone} />
          );
        },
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
    [clock, mayWrite, nowMs, openEdit],
  );

  const editingCampaign =
    editor.kind === "edit"
      ? campaigns.find((row) => row.id === editor.campaignId)
      : null;
  const editorStatus =
    editor.kind === "edit" && editingCampaign
      ? flashSaleStatusWord(editingCampaign, nowMs)
      : null;

  let body;
  if (listQ.isLoading) {
    body = (
      <StateBlock
        variant="loading"
        shape="frames"
        label="Loading flash sales"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="flash sales"
        reason={getApiErrorMessage(
          listQ.error,
          "The flash sales request failed",
        )}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else if (campaigns.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="None yet"
        text="Add a flash sale to run a short window of special coupons on the app home strip."
        action={
          mayWrite ? (
            <Button variant="primary" onClick={openAdd}>
              New flash sale
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <SummaryFrames
          totals={[]}
          types={frameTypes}
          pressedKey={frame}
          onToggle={(key) =>
            setFrame((current) =>
              current === key ? null : (key as FlashSaleFrameKey),
            )
          }
          typeMinWidth={180}
        />
        {filtered.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No flash sales match"
            text="Nothing matches this frame. Press it again to see every sale."
            onClearFilters={() => setFrame(null)}
          />
        ) : (
          <DataTable
            title="Flash sales"
            columns={columns}
            rows={filtered}
            rowKey={(row) => row.id}
            minWidth={900}
            stacked={{
              title: (row) => flashSaleCardTitle(row, clock),
              // Only the page's h1 is above this list.
              headingLevel: 2,
              status: "status",
              facts: ["starts", "ends", "coupons"],
              action: "actions",
            }}
          />
        )}
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Flash sale"
        icon="flashSale"
        tile="accent"
        subtitle="Run short windows of special coupons that show as a flash sale strip in the app."
        sample
        actions={
          <div className="flex flex-wrap items-end gap-3">
            {marketSelectOptions.length > 0 ? (
              <FormField
                as="select"
                label="Country"
                value={market}
                options={marketSelectOptions}
                onChange={(event) => setMarket(event.target.value)}
              />
            ) : null}
            {mayWrite ? (
              <Button
                variant="primary"
                size="header"
                onClick={openAdd}
                aria-label="New flash sale"
                disabled={editor.kind !== "closed"}
              >
                New flash sale
              </Button>
            ) : null}
          </div>
        }
      />
      <p className="text-ggc-caption text-ggc-ink-muted m-0">
        Times on this page are in {clock.label}.
      </p>
      {body}

      <DetailPanelDock>
        <FlashSaleEditor
          open={editor.kind !== "closed"}
          mode={editor.kind === "edit" ? "edit" : "add"}
          draft={
            editor.kind === "closed" ? emptyFlashSaleDraft() : editor.draft
          }
          clock={clock}
          market={market}
          statusWord={editorStatus}
          nowMs={nowMs}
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
          onClose={() => {
            setEditor({ kind: "closed" });
            setSaveError(null);
          }}
        />
      </DetailPanelDock>

      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}
