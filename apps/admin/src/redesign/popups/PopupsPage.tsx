"use client";

/**
 * Modal pop-ups redesign (#4243 / tab 54): choose the picture members see when
 * they open the app, where a tap takes them, and on which days it shows —
 * behind `NEXT_PUBLIC_ADMIN_DESIGN_MIX=popups`.
 */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  COMPILED_COUNTRIES,
  MAX_APP_OPEN_POPUPS,
  type AppOpenPopupInput,
} from "@gogocash/contracts";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  fetchAdminAppOpenPopups,
  saveAdminAppOpenPopups,
} from "@/lib/appOpenPopupApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { parseMarketFilter } from "@/lib/marketFilter";
import { popupTimezoneForAdminMarket } from "@/lib/appOpenPopupUiStatus";
import { safeMediaSrc } from "@/lib/securityPrimitives";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import CountryPicker, { type CountryOption } from "../ui/CountryPicker";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import PhonePreview from "../ui/PhonePreview";
import SortableList from "../ui/SortableList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import UnsavedBar from "../ui/UnsavedBar";
import PopupEditor from "./PopupEditor";
import {
  countPopupChanges,
  defaultPopupDraft,
  popupRows,
  popupSnapshot,
  popupsWithoutPlatform,
  serverPopupToDraft,
  type PopupDraft,
} from "./popupModel";
import PageContainer from "../ui/PageContainer";

const MARKET_COUNTRIES: readonly CountryOption[] = COMPILED_COUNTRIES.map(
  (country) => ({ code: country.iso2, name: country.name }),
);

const QUERY_KEY = ["admin", "app-open-popups"] as const;

function draftsFromSnapshot(
  snapshot: readonly AppOpenPopupInput[],
): PopupDraft[] {
  return snapshot.map((input, index) =>
    serverPopupToDraft({
      id: input.id ?? `restored-${index}`,
      order: index + 1,
      imageDesktop: input.imageDesktop,
      imageMobile: input.imageMobile,
      link: input.link,
      duration: input.duration,
      startDate: input.startDate,
      endForever: input.endForever,
      endDate: input.endDate,
      enabled: input.enabled,
      platforms: input.platforms,
    }),
  );
}

/**
 * Modal pop-ups (Marketing › Modal pop-ups). Boards 1A–1E.
 */
export default function PopupsPage() {
  const { can, canMutateGlobal } = usePermissions();
  const canEdit = Boolean(can("banner:manage") && (canMutateGlobal ?? true));

  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  const timezone = popupTimezoneForAdminMarket(market);
  const countryName =
    MARKET_COUNTRIES.find((country) => country.code === market)?.name ??
    "Thailand";

  const queryClient = useQueryClient();
  const popupsQuery = useQuery({
    queryKey: [...QUERY_KEY, market],
    queryFn: () => fetchAdminAppOpenPopups(market),
  });

  // Local overlay on the server set (sign-in-options pattern). `null` means
  // show the query result as-is — no effect hydration, so no setState-in-effect.
  const [localDrafts, setLocalDrafts] = useState<PopupDraft[] | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<
    AppOpenPopupInput[] | null
  >(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const serverDrafts = useMemo(
    () => (popupsQuery.data ?? []).map(serverPopupToDraft),
    [popupsQuery.data],
  );
  const drafts = localDrafts ?? serverDrafts;
  const baseline = savedSnapshot ?? popupSnapshot(serverDrafts);
  const changes = countPopupChanges(drafts, baseline);
  const rows = useMemo(
    // eslint-disable-next-line react-hooks/purity -- row status is judged at the current time
    () => popupRows(drafts, new Date(), timezone),
    [drafts, timezone],
  );
  const editingDraft = drafts.find((draft) => draft.key === editingKey) ?? null;
  const editingRow = rows.find((row) => row.key === editingKey) ?? null;
  const atCap = drafts.length >= MAX_APP_OPEN_POPUPS;

  const setMarket = useCallback(
    (code: string) => {
      const next = code || "TH";
      if (next === market) return;
      const params = new URLSearchParams(searchParams.toString());
      if (next === "TH") params.delete("market");
      else params.set("market", next);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname);
      setLocalDrafts(null);
      setSavedSnapshot(null);
      setEditingKey(null);
      setSaveError(null);
    },
    [market, pathname, router, searchParams],
  );

  function writeDrafts(next: PopupDraft[]) {
    setLocalDrafts(next);
    setSaveError(null);
  }

  function updateDraft(next: PopupDraft) {
    writeDrafts(drafts.map((draft) => (draft.key === next.key ? next : draft)));
  }

  function removeDraft(key: string) {
    writeDrafts(drafts.filter((draft) => draft.key !== key));
    setEditingKey(null);
  }

  function addPopup() {
    if (!canEdit || atCap) return;
    const draft = defaultPopupDraft();
    writeDrafts([...drafts, draft]);
    setEditingKey(draft.key);
  }

  async function saveSet() {
    if (!canEdit || saving) return;
    // #5117: the API refuses a pop-up with no platform; say which one first.
    const noPlatform = popupsWithoutPlatform(drafts);
    if (noPlatform.length > 0) {
      setSaveError(
        `Pop-up ${noPlatform.join(", ")}: choose at least one platform it shows on.`,
      );
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await saveAdminAppOpenPopups(popupSnapshot(drafts), market);
      const next = saved.map(serverPopupToDraft);
      const snap = popupSnapshot(next);
      setLocalDrafts(next);
      setSavedSnapshot(snap);
      queryClient.setQueryData([...QUERY_KEY, market], saved);
    } catch (error: unknown) {
      setSaveError(
        getApiErrorMessage(error, "Couldn't save the pop-ups. Try again."),
      );
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    setLocalDrafts(draftsFromSnapshot(baseline));
    setSaveError(null);
    setEditingKey(null);
  }

  let body;
  if (popupsQuery.isPending && popupsQuery.data === undefined) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={3}
        label="Loading modal pop-ups"
      />
    );
  } else if (popupsQuery.isError && popupsQuery.data === undefined) {
    body = (
      <StateBlock
        variant="error"
        what="modal pop-ups"
        reason={getApiErrorMessage(
          popupsQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void popupsQuery.refetch()}
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              size="header"
              disabled={!canEdit || atCap}
              onClick={addPopup}
              aria-describedby={atCap ? "popups-full-reason" : undefined}
            >
              Add a pop-up
            </Button>
            {atCap ? (
              <p
                id="popups-full-reason"
                className="text-ggc-caption text-ggc-ink-muted m-0"
              >
                The set is full ({MAX_APP_OPEN_POPUPS} pop-ups). Remove one to
                add another.
              </p>
            ) : null}
          </div>

          {drafts.length === 0 ? (
            <StateBlock
              variant="empty"
              title="No pop-ups in this market yet"
              text="Add a pop-up to choose the picture members see when they open the app."
              action={
                canEdit ? (
                  <Button variant="primary" size="md" onClick={addPopup}>
                    Add a pop-up
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <SortableList
              label="Modal pop-ups in show order"
              items={rows.map((row) => ({ id: row.key, label: row.label }))}
              disabled={!canEdit}
              onReorder={(ordered) => {
                const byKey = new Map(
                  drafts.map((draft) => [draft.key, draft]),
                );
                writeDrafts(
                  ordered
                    .map((item) => byKey.get(item.id))
                    .filter((draft): draft is PopupDraft => Boolean(draft)),
                );
              }}
              renderItem={(item) => {
                const row = rows.find((candidate) => candidate.key === item.id);
                if (!row) return item.label;
                const safeSrc = safeMediaSrc(
                  row.imageMobile || row.imageDesktop,
                );
                return (
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                    <div className="bg-ggc-subtle rounded-ggc-md relative h-12 w-10 shrink-0 overflow-hidden">
                      {safeSrc ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={safeSrc}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="text-ggc-caption text-ggc-ink-faint flex h-full items-center justify-center px-1 text-center">
                          —
                        </span>
                      )}
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                        {row.label}
                      </p>
                      <p className="text-ggc-caption text-ggc-ink-muted m-0 truncate">
                        Opens {row.opensLabel} · {row.staysLabel}
                      </p>
                      <p className="text-ggc-caption text-ggc-ink-muted m-0">
                        {`Shows on: ${row.platformsLabel}`}
                      </p>
                      <StatusPill
                        label={row.status}
                        tone={row.statusTone}
                        sub={row.scheduleLine || undefined}
                      />
                    </div>
                    {canEdit ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={`Edit ${row.label}`}
                        onClick={() => setEditingKey(row.key)}
                      >
                        Edit
                      </Button>
                    ) : null}
                  </div>
                );
              }}
            />
          )}
        </div>

        <PhonePreview label={`App open preview, ${market}`}>
          <PopupsPhoneArt rows={rows} />
        </PhonePreview>
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Modal pop-ups"
        icon="popups"
        tile="violet"
        subtitle="Choose the picture members see when they open the app, where a tap takes them, and on which days it shows."
        actions={
          <CountryPicker
            countries={MARKET_COUNTRIES}
            value={
              MARKET_COUNTRIES.some((country) => country.code === market)
                ? market
                : "TH"
            }
            allLabel="Thailand"
            onChange={setMarket}
          />
        }
      />

      {canMutateGlobal === false ? (
        <Notice tone="rule">
          Country teams cannot change worldwide app-open popups.
        </Notice>
      ) : null}

      {saveError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {`Could not save: ${saveError}`}
        </p>
      ) : null}

      {body}

      <DetailPanelDock>
        <PopupEditor
          open={editingDraft != null}
          draft={editingDraft}
          title={editingRow?.label ?? "Pop-up"}
          canEdit={canEdit}
          onClose={() => setEditingKey(null)}
          onChange={updateDraft}
          onRemove={() => {
            if (editingKey) removeDraft(editingKey);
          }}
        />
      </DetailPanelDock>

      {canEdit ? (
        <UnsavedBar
          changes={changes}
          saveWhat="pop-ups"
          country={countryName}
          saving={saving}
          onSave={() => void saveSet()}
          onDiscard={discard}
        />
      ) : null}
    </PageContainer>
  );
}

function PopupsPhoneArt({ rows }: { rows: ReturnType<typeof popupRows> }) {
  const first = rows.find((row) => row.outlined) ?? rows[0];
  return (
    <div className="bg-ggc-subtle flex h-full w-full flex-col items-center justify-center gap-3 p-6">
      <p className="text-ggc-caption text-ggc-ink-muted m-0 font-medium">
        App open
      </p>
      {first ? (
        <div
          className={`bg-ggc-surface-raised rounded-ggc-lg h-72 w-48 overflow-hidden ${
            first.outlined
              ? "outline-ggc-accent outline outline-2 outline-offset-[-2px]"
              : "border-ggc-line border"
          }`}
          data-outlined={first.outlined ? "true" : "false"}
        >
          {(() => {
            const safeSrc = safeMediaSrc(
              first.imageMobile || first.imageDesktop,
            );
            return safeSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={safeSrc}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="text-ggc-caption text-ggc-ink-faint flex h-full items-center justify-center px-3 text-center">
                {first.label}
              </span>
            );
          })()}
        </div>
      ) : (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">No pop-up yet</p>
      )}
    </div>
  );
}
