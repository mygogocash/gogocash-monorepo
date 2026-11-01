"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";

import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { parseMarketFilter } from "@/lib/marketFilter";
import {
  getOfferDisplayName,
  resolveAdminOfferLogoPath,
} from "@/lib/offerDisplay";
import { pathImage } from "@/utils/helper";
import type { Offer } from "@/types/api";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanelDock from "../ui/DetailPanelDock";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import SortableList from "../ui/SortableList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import UnsavedBar from "../ui/UnsavedBar";
import { fetchLandingRails, saveLandingRails } from "./landingRailsApi";
import LandingRailsEditor from "./LandingRailsEditor";
import {
  draftsEqual,
  emptyRailDraft,
  memberFacingTitle,
  railFromServer,
  railStatusLabel,
  toListRows,
  toSavePayload,
  type RailDraft,
} from "./landingRailsModel";

const QUERY_KEY = ["admin", "landing-rails"] as const;

type SortRow = ReturnType<typeof toListRows>[number];

/**
 * Tab 32 · Landing rails (#4219). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=landing-rails
 * on `/brands?tab=landing-rails`.
 *
 * Boards: 1A list, 1B edit panel, 1C remove confirm, 1D unsaved bar,
 * 1E saved, 1F empty. One brand order; save dual-writes desktop + mobile.
 */
export default function LandingRailsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const mayWrite = can("brands:manage");
  const { options: marketOptions } = useLiveMarketFilterOptions();

  const marketSelectOptions = marketOptions
    .filter((row) => row.value)
    .map((row) => ({ value: row.value, label: row.label }));
  const market =
    parseMarketFilter(searchParams.get("market")) ??
    marketSelectOptions[0]?.value ??
    "TH";
  const marketName =
    marketSelectOptions.find((row) => row.value === market)?.label ?? market;

  const listQ = useQuery({
    queryKey: [...QUERY_KEY, market],
    queryFn: () => fetchLandingRails(market),
    retry: false,
  });

  const [drafts, setDrafts] = useState<RailDraft[]>([]);
  const [baseline, setBaseline] = useState<RailDraft[]>([]);
  const [extraOffers, setExtraOffers] = useState<Map<string, Offer>>(
    () => new Map(),
  );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [removeKey, setRemoveKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [hydratedKey, setHydratedKey] = useState("");

  const dataKey = listQ.data ? `${market}:${listQ.dataUpdatedAt}` : "";
  if (listQ.data && dataKey !== hydratedKey) {
    const next = listQ.data.rails.map(railFromServer);
    setHydratedKey(dataKey);
    setDrafts(next);
    setBaseline(next);
    setExtraOffers(new Map());
    setSelectedKey(null);
    setRemoveKey(null);
    setSaveError(null);
  }

  const maxRails = listQ.data?.maxRails ?? 12;
  const maxBrands = listQ.data?.maxBrands ?? 30;
  const dirtyCount = draftsEqual(drafts, baseline) ? 0 : 1;
  const selected = drafts.find((row) => row.key === selectedKey) ?? null;
  const removeTarget = drafts.find((row) => row.key === removeKey) ?? null;
  const atCap = drafts.length >= maxRails;
  const rows = useMemo(() => toListRows(drafts), [drafts]);

  const offerById = useMemo(() => {
    const map = new Map<string, Offer>();
    for (const offer of listQ.data?.items ?? []) map.set(offer._id, offer);
    for (const [id, offer] of extraOffers) {
      if (!map.has(id)) map.set(id, offer);
    }
    return map;
  }, [listQ.data?.items, extraOffers]);

  const setMarket = useCallback(
    (code: string) => {
      const next = code || market;
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", "landing-rails");
      params.set("market", next);
      router.replace(`?${params.toString()}`);
    },
    [market, router, searchParams],
  );

  const registerOffers = useCallback((offers: readonly Offer[]) => {
    setExtraOffers((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const offer of offers) {
        if (!next.has(offer._id)) {
          next.set(offer._id, offer);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const saveMutation = useMutation({
    mutationFn: () => saveLandingRails(toSavePayload(drafts), market),
    onSuccess: async () => {
      setSaveError(null);
      setSavedNotice(marketName);
      setSelectedKey(null);
      await queryClient.invalidateQueries({ queryKey: [...QUERY_KEY, market] });
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save landing rails"));
    },
  });

  const addRail = () => {
    if (!mayWrite || atCap) return;
    setSavedNotice(null);
    const item = emptyRailDraft(drafts.length);
    setDrafts((prev) => [...prev, item]);
    setSelectedKey(item.key);
  };

  const updateDraft = (next: RailDraft) => {
    setSavedNotice(null);
    setDrafts((prev) => prev.map((row) => (row.key === next.key ? next : row)));
  };

  const confirmRemove = () => {
    if (!removeKey) return;
    setSavedNotice(null);
    setDrafts((prev) => prev.filter((row) => row.key !== removeKey));
    if (selectedKey === removeKey) setSelectedKey(null);
    setRemoveKey(null);
  };

  const discard = () => {
    setDrafts(baseline);
    setSelectedKey(null);
    setSaveError(null);
    setSavedNotice(null);
  };

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Landing rails"
        icon="layers"
        tile="accent"
        subtitle="Run the rows of brands on the app home page for one country: what each row is called, which brands are in it, and the row order."
        sample
        actions={
          mayWrite ? (
            <Button
              variant="primary"
              size="header"
              disabled={atCap}
              title={
                atCap
                  ? `A market can have at most ${maxRails} rails.`
                  : undefined
              }
              aria-label="Add a rail"
              onClick={addRail}
            >
              Add a rail
            </Button>
          ) : null
        }
      />

      {!mayWrite ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          You have read-only access. Ask an admin with Brands Management
          permission to change landing rails.
        </p>
      ) : null}

      {savedNotice ? (
        <Notice tone="confirmation">
          {`Saved landing rails for ${savedNotice}.`}
        </Notice>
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
          {`The set is full (${maxRails}). Remove a rail before adding another.`}
        </p>
      ) : null}

      {listQ.isLoading ? (
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading landing rails"
        />
      ) : null}

      {listQ.isError ? (
        <StateBlock
          variant="error"
          what="landing rails"
          reason={getApiErrorMessage(
            listQ.error,
            "The landing rails request failed",
          )}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError ? (
        <div className="flex flex-col gap-3">
          {drafts.length === 0 ? (
            <StateBlock
              variant="empty"
              title="No rails yet"
              text="Add a rail for this country to curate the homepage rows."
              action={
                mayWrite ? (
                  <Button variant="primary" onClick={addRail}>
                    Add a rail
                  </Button>
                ) : null
              }
            />
          ) : (
            <SortableList
              label={`Landing rails in ${marketName}, in order`}
              items={rows}
              disabled={!mayWrite}
              onReorder={(nextRows) => {
                setSavedNotice(null);
                const byKey = new Map(drafts.map((row) => [row.key, row]));
                setDrafts(
                  nextRows
                    .map((row) => byKey.get(row.key))
                    .filter((row): row is RailDraft => Boolean(row)),
                );
              }}
              renderItem={(row) => {
                const item = row as SortRow;
                const previewIds = item.brandIds.slice(0, 5);
                return (
                  <div className="flex min-w-0 flex-auto flex-wrap items-center gap-3">
                    <div className="flex min-w-0 flex-auto flex-col gap-0.5">
                      <span className="text-ggc-body text-ggc-ink font-bold">
                        {item.label}
                      </span>
                      <span className="text-ggc-caption text-ggc-ink-faint">
                        {item.seeAll}
                      </span>
                    </div>
                    <div
                      className="flex items-center gap-1"
                      aria-label={`${item.brandCount} brands`}
                    >
                      {previewIds.map((offerId) => {
                        const offer = offerById.get(offerId);
                        const logoPath = offer
                          ? resolveAdminOfferLogoPath(offer)
                          : "";
                        return logoPath ? (
                          <img
                            key={offerId}
                            src={pathImage(logoPath)}
                            alt=""
                            title={offer ? getOfferDisplayName(offer) : offerId}
                            className="border-ggc-line rounded-ggc-md size-8 border object-cover"
                          />
                        ) : (
                          <span
                            key={offerId}
                            className="bg-ggc-subtle border-ggc-line rounded-ggc-md size-8 border"
                            title={offerId}
                          />
                        );
                      })}
                      <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
                        {item.brandCount === 1
                          ? "1 brand"
                          : `${item.brandCount} brands`}
                      </span>
                    </div>
                    <StatusPill
                      label={railStatusLabel(item.enabled)}
                      tone={item.enabled ? "positive" : "neutral"}
                    />
                    {mayWrite ? (
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        aria-label={`Edit ${item.label}`}
                        onClick={() => {
                          setSavedNotice(null);
                          setSelectedKey(item.key);
                        }}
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
      ) : null}

      <UnsavedBar
        changes={dirtyCount}
        saveWhat="rails"
        country={marketName}
        saving={saveMutation.isPending}
        onSave={() => saveMutation.mutate()}
        onDiscard={discard}
      />

      <DetailPanelDock>
        <LandingRailsEditor
          open={selected !== null}
          draft={selected}
          market={market}
          maxBrands={maxBrands}
          offerById={offerById}
          onRegisterOffers={registerOffers}
          onChange={updateDraft}
          onClose={() => setSelectedKey(null)}
          onRemove={() => {
            if (selected) setRemoveKey(selected.key);
          }}
          readOnly={!mayWrite}
          busy={saveMutation.isPending}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={removeKey !== null}
        title={
          removeTarget
            ? `Remove ${memberFacingTitle(removeTarget)}?`
            : "Remove this rail?"
        }
        consequence="The rail leaves this country's homepage when you save. Its brands stay in the app."
        confirmLabel={
          removeTarget
            ? `Remove ${memberFacingTitle(removeTarget)}`
            : "Remove rail"
        }
        tone="danger"
        onCancel={() => setRemoveKey(null)}
        onConfirm={() => confirmRemove()}
      />
    </div>
  );
}
