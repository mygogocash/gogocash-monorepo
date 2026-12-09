"use client";

import { MAX_FLOATING_WIDGETS } from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";

import {
  emptyFloatingWidgetFormItem,
  floatingWidgetFormItemToInput,
  floatingWidgetToFormItem,
  type FloatingWidgetFormItem,
} from "@/components/floating-widget/floatingWidgetForm";
import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { usePermissions } from "@/hooks/usePermissions";
import { popupTimezoneForAdminMarket } from "@/lib/appOpenPopupUiStatus";
import {
  featureReportedOff,
  useFeatureStatus,
} from "@/lib/api/featureStatusApi";
import {
  fetchAdminFloatingWidgets,
  saveAdminFloatingWidgets,
  uploadFloatingWidgetMedia,
} from "@/lib/floatingWidgetApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { parseMarketFilter } from "@/lib/marketFilter";
import { safeMediaSrc } from "@/lib/securityPrimitives";
import type { AdminFeatureKey } from "@/types/adminModules";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanelDock from "../ui/DetailPanelDock";
import FormField from "../ui/FormField";
import PhonePreview from "../ui/PhonePreview";
import SortableList from "../ui/SortableList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import UnsavedBar from "../ui/UnsavedBar";
import FloatingWidgetPanel from "./FloatingWidgetPanel";
import {
  cornerLabel,
  motionLabel,
  opensLabel,
  widgetStatusForItem,
  withOrderPriorities,
} from "./widgetModel";

const FLOATING_WIDGET_FEATURE = "floating_widget" as AdminFeatureKey;

type SortRow = FloatingWidgetFormItem & { id: string; label: string };

/** `yyyy-mm-ddThh:mm` → guide `dd/mm/yyyy · hh:mm`. */
function wallTimeLabel(wall: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(wall.trim());
  if (!match) return wall;
  const [, year, month, day, hour, minute] = match;
  return `${day}/${month}/${year} · ${hour}:${minute}`;
}

function toSortRows(items: FloatingWidgetFormItem[]): SortRow[] {
  return items.map((item) => ({
    ...item,
    id: item.key,
    label: item.label.trim() || "Untitled bubble",
  }));
}

function draftsEqual(
  a: readonly FloatingWidgetFormItem[],
  b: readonly FloatingWidgetFormItem[],
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Floating widget redesign (tab 56, #4245). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=floating-widget.
 *
 * Boards: 1A list + phone preview, 1B edit panel, 1C remove confirm,
 * 1D unsaved bar, 1E app-wide switch off.
 */
export default function FloatingWidgetPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayWrite = can("banner:manage") && (canMutateGlobal ?? true);
  const { options: marketOptions } = useLiveMarketFilterOptions();
  const featureStatus = useFeatureStatus();

  const marketSelectOptions = marketOptions
    .filter((row) => row.value)
    .map((row) => ({ value: row.value, label: row.label }));
  const market =
    parseMarketFilter(searchParams.get("market")) ??
    marketSelectOptions[0]?.value ??
    "TH";
  const timezone = popupTimezoneForAdminMarket(market);
  const marketName =
    marketSelectOptions.find((row) => row.value === market)?.label ?? market;

  const listQ = useQuery({
    queryKey: ["admin", "floating-widget", market],
    queryFn: () => fetchAdminFloatingWidgets(market),
    retry: false,
  });

  const [drafts, setDrafts] = useState<FloatingWidgetFormItem[]>([]);
  const [baseline, setBaseline] = useState<FloatingWidgetFormItem[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [removeKey, setRemoveKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [hydratedKey, setHydratedKey] = useState("");
  const [nowMs] = useState(() => Date.now());

  // Hydrate drafts when the market set arrives or timezone changes (render-time
  // adjust, not an effect — avoids cascading setState-in-effect).
  const dataKey = listQ.data
    ? `${market}:${timezone}:${listQ.dataUpdatedAt}`
    : "";
  if (listQ.data && dataKey !== hydratedKey) {
    const next = listQ.data.map((widget) =>
      floatingWidgetToFormItem(widget, timezone),
    );
    setHydratedKey(dataKey);
    setDrafts(next);
    setBaseline(next);
    setSelectedKey(null);
    setSaveError(null);
  }

  const dirtyCount = draftsEqual(drafts, baseline) ? 0 : 1;
  const selected = drafts.find((row) => row.key === selectedKey) ?? null;
  const removeTarget = drafts.find((row) => row.key === removeKey) ?? null;
  const atCap = drafts.length >= MAX_FLOATING_WIDGETS;
  const featureOff = featureReportedOff(
    featureStatus.data,
    FLOATING_WIDGET_FEATURE,
  );

  const setMarket = useCallback(
    (code: string) => {
      const next = code || market;
      const params = new URLSearchParams(searchParams.toString());
      params.set("market", next);
      router.replace(`?${params.toString()}`);
    },
    [market, router, searchParams],
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      const ordered = withOrderPriorities(drafts);
      // Upload any blob: URLs before save (local object URLs from ImageUpload).
      const withUrls = await Promise.all(
        ordered.map(async (item) => {
          const uploadBlobUrl = async (
            url: string,
            filename: string,
            kind: "static" | "animated",
          ): Promise<string> => {
            if (!url.startsWith("blob:")) return url;
            const blob = await fetch(url).then((r) => r.blob());
            const file = new File([blob], filename, {
              type: blob.type || "image/webp",
            });
            return uploadFloatingWidgetMedia(file, kind);
          };
          const [imageStaticUrl, imageAnimatedUrl] = await Promise.all([
            uploadBlobUrl(item.imageStaticUrl, "still.webp", "static"),
            uploadBlobUrl(item.imageAnimatedUrl, "loop.webp", "animated"),
          ]);
          return { ...item, imageStaticUrl, imageAnimatedUrl };
        }),
      );
      const inputs = withUrls.map((item) =>
        floatingWidgetFormItemToInput(item, timezone),
      );
      return saveAdminFloatingWidgets(market, inputs);
    },
    onSuccess: async () => {
      setSaveError(null);
      await queryClient.invalidateQueries({
        queryKey: ["admin", "floating-widget", market],
      });
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save bubbles"));
    },
  });

  const addBubble = () => {
    if (!mayWrite || atCap) return;
    const key = `new-${Date.now()}-${drafts.length}`;
    const item = emptyFloatingWidgetFormItem(key);
    setDrafts((prev) => withOrderPriorities([...prev, item]));
    setSelectedKey(key);
  };

  const updateDraft = (next: FloatingWidgetFormItem) => {
    setDrafts((prev) => prev.map((row) => (row.key === next.key ? next : row)));
  };

  const confirmRemove = () => {
    if (!removeKey) return;
    setDrafts((prev) =>
      withOrderPriorities(prev.filter((row) => row.key !== removeKey)),
    );
    if (selectedKey === removeKey) setSelectedKey(null);
    setRemoveKey(null);
    setRemoveError(null);
  };

  const discard = () => {
    setDrafts(baseline);
    setSelectedKey(null);
    setSaveError(null);
  };

  const showingNow =
    drafts.find(
      (row) => widgetStatusForItem(row, timezone, nowMs) === "Showing",
    ) ?? null;

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Floating widget"
        icon="star"
        tile="violet"
        subtitle="Set the small bubble that floats on the app home page in each country: its picture, where a tap takes members, and when it shows."
        sample
        actions={
          mayWrite ? (
            <Button
              variant="primary"
              size="header"
              disabled={atCap}
              title={
                atCap
                  ? `A market can have at most ${MAX_FLOATING_WIDGETS} bubbles.`
                  : undefined
              }
              aria-label="Add a bubble"
              onClick={addBubble}
            >
              Add a bubble
            </Button>
          ) : null
        }
      />

      {featureOff ? (
        <StateBlock variant="off" switchName={featureOff.label} />
      ) : null}

      <FormField
        as="select"
        label="Country"
        className="max-w-xs"
        options={marketSelectOptions}
        value={market}
        onChange={(event) => setMarket(event.target.value)}
      />

      {atCap && mayWrite ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {`The set is full (${MAX_FLOATING_WIDGETS}). Remove a bubble before adding another.`}
        </p>
      ) : null}

      {listQ.isLoading ? (
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading floating widget"
        />
      ) : null}

      {listQ.isError ? (
        <StateBlock
          variant="error"
          what="floating widget"
          reason={getApiErrorMessage(
            listQ.error,
            "The floating widget request failed",
          )}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError ? (
        <div className="flex flex-wrap items-start gap-6">
          <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-3">
            {drafts.length === 0 ? (
              <StateBlock
                variant="empty"
                title="No bubbles yet"
                text="Add a bubble for this country."
                action={
                  mayWrite ? (
                    <Button variant="primary" onClick={addBubble}>
                      Add a bubble
                    </Button>
                  ) : null
                }
              />
            ) : (
              <SortableList
                label={`Bubbles in ${marketName}, in order`}
                items={toSortRows(drafts)}
                disabled={!mayWrite}
                onReorder={(rows) =>
                  setDrafts(
                    withOrderPriorities(
                      rows.map((row) => {
                        const { id: _id, ...item } = row;
                        return item;
                      }),
                    ),
                  )
                }
                renderItem={(row) => {
                  const item = row as SortRow;
                  const status = widgetStatusForItem(item, timezone, nowMs);
                  const safeStaticSrc = safeMediaSrc(item.imageStaticUrl);
                  return (
                    <div className="flex min-w-0 flex-auto flex-wrap items-center gap-3">
                      {safeStaticSrc ? (
                        <img
                          src={safeStaticSrc}
                          alt=""
                          className="border-ggc-line rounded-ggc-lg size-10 border object-cover"
                        />
                      ) : (
                        <span className="bg-ggc-subtle border-ggc-line rounded-ggc-lg size-10 border" />
                      )}
                      <div className="flex min-w-0 flex-auto flex-col gap-0.5">
                        <span className="text-ggc-body text-ggc-ink font-bold">
                          {item.label.trim() || "Untitled bubble"}
                        </span>
                        <span className="text-ggc-caption text-ggc-ink-faint">
                          {opensLabel(item)}
                          {item.startsAt
                            ? ` · ${wallTimeLabel(item.startsAt)}`
                            : ""}
                          {item.endsAt
                            ? ` – ${wallTimeLabel(item.endsAt)}`
                            : ""}
                        </span>
                      </div>
                      <StatusPill
                        status={status}
                        sub={`Priority ${item.priority}`}
                      />
                      {mayWrite ? (
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          aria-label={`Edit ${item.label.trim() || "bubble"}`}
                          onClick={() => setSelectedKey(item.key)}
                        >
                          Edit
                        </Button>
                      ) : null}
                    </div>
                  );
                }}
              />
            )}
            {saveError ? (
              <p role="alert" className="text-ggc-body text-ggc-danger m-0">
                {saveError}
              </p>
            ) : null}
          </div>

          <PhonePreview label={`Home screen preview, ${marketName}`}>
            <div className="bg-ggc-subtle relative h-full w-full">
              <p className="text-ggc-caption text-ggc-ink-muted absolute top-4 left-4 m-0">
                App home
              </p>
              {(() => {
                const safeShowingSrc = safeMediaSrc(showingNow?.imageStaticUrl);
                return safeShowingSrc ? (
                  <div
                    className={`absolute ${
                      (
                        showingNow?.appearance?.corner ?? "bottom-right"
                      ).includes("top")
                        ? "top-6"
                        : "bottom-6"
                    } ${
                      (
                        showingNow?.appearance?.corner ?? "bottom-right"
                      ).includes("left")
                        ? "left-6"
                        : "right-6"
                    }`}
                  >
                    <img
                      src={safeShowingSrc}
                      alt=""
                      className="shadow-ggc-panel size-16 object-cover"
                      style={{
                        borderRadius:
                          showingNow?.appearance?.shape === "circle"
                            ? "999px"
                            : "12px",
                      }}
                    />
                  </div>
                ) : null;
              })()}
              {showingNow ? (
                <p className="text-ggc-caption text-ggc-ink-muted absolute bottom-4 left-4 m-0 max-w-[200px]">
                  {`${cornerLabel(showingNow.appearance?.corner)} · ${motionLabel(showingNow.motion)}`}
                </p>
              ) : (
                <p className="text-ggc-caption text-ggc-ink-muted absolute bottom-4 left-4 m-0">
                  No bubble showing now
                </p>
              )}
            </div>
          </PhonePreview>
        </div>
      ) : null}

      <UnsavedBar
        changes={dirtyCount}
        saveWhat="bubbles"
        country={marketName}
        saving={saveMutation.isPending}
        onSave={() => saveMutation.mutate()}
        onDiscard={discard}
      />

      <DetailPanelDock>
        <FloatingWidgetPanel
          open={selected !== null}
          draft={selected ?? emptyFloatingWidgetFormItem("none")}
          timezone={timezone}
          nowMs={nowMs}
          onChange={updateDraft}
          onClose={() => setSelectedKey(null)}
          onRemove={() => {
            if (selected) {
              setRemoveError(null);
              setRemoveKey(selected.key);
            }
          }}
          readOnly={!mayWrite}
          busy={saveMutation.isPending}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={removeKey !== null}
        title={
          removeTarget
            ? `Remove ${removeTarget.label.trim() || "this bubble"}?`
            : "Remove this bubble?"
        }
        consequence="It leaves this country's set when you save. Members stop seeing it."
        confirmLabel={
          removeTarget
            ? `Remove ${removeTarget.label.trim() || "bubble"}`
            : "Remove bubble"
        }
        tone="danger"
        error={removeError}
        onCancel={() => {
          setRemoveKey(null);
          setRemoveError(null);
        }}
        onConfirm={confirmRemove}
      />
    </div>
  );
}
