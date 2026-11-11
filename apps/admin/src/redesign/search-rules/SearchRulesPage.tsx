"use client";

/**
 * Search redesign (#4222 / tab 35): control what members find when they type
 * a word — behind `NEXT_PUBLIC_ADMIN_DESIGN_MIX=search-rules`.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  deleteSearchRule,
  getSearchRules,
  postSearchRule,
  putSearchRule,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { SearchRuleTreatment } from "@/types/adminModules";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanelDock from "../ui/DetailPanelDock";
import ErrorLine from "../ui/ErrorLine";
import FilterBar from "../ui/FilterBar";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import SearchRuleEditor from "./SearchRuleEditor";
import {
  SEARCH_RULES_QUERY_KEY,
  TREATMENT_COLORS,
  TREATMENT_OPTIONS,
  countByTreatment,
  draftFromRule,
  draftToInput,
  emptyDraft,
  filterRules,
  searchRuleRows,
  type SearchRuleDraft,
} from "./searchRulesModel";
import PageContainer from "../ui/PageContainer";

type PanelMode = { kind: "add" } | { kind: "edit"; id: string };

/**
 * Brands › Search. Boards 1A–1F.
 */
export default function SearchRulesPage() {
  const { can } = usePermissions();
  const canEdit = Boolean(can("brands:manage"));
  const queryClient = useQueryClient();

  const rulesQuery = useQuery({
    queryKey: SEARCH_RULES_QUERY_KEY,
    queryFn: getSearchRules,
    retry: false,
  });

  const rules = rulesQuery.data ?? [];
  // A failed re-read still holds the previous rules. Refuse the next write
  // until that read succeeds, so Save cannot put the stale rule back.
  const readFailed = () =>
    queryClient.getQueryState(SEARCH_RULES_QUERY_KEY)?.status === "error";
  const [treatmentFilter, setTreatmentFilter] =
    useState<SearchRuleTreatment | null>(null);
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [draft, setDraft] = useState<SearchRuleDraft>(emptyDraft);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const counts = useMemo(() => countByTreatment(rules), [rules]);
  const filtered = useMemo(
    () => filterRules(rules, { treatment: treatmentFilter, query }),
    [query, rules, treatmentFilter],
  );
  const rows = useMemo(() => searchRuleRows(filtered), [filtered]);
  const removeTarget = rules.find((rule) => rule.id === removeId) ?? null;

  const frameTypes: SummaryType[] = TREATMENT_OPTIONS.map((option) => ({
    key: option.value,
    label: option.label,
    color: TREATMENT_COLORS[option.value],
    value: counts[option.value],
    unit: counts[option.value] === 1 ? "rule" : "rules",
    title: `Show only ${option.label}`,
    pressedTitle: "Show all rules",
  }));

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (readFailed()) {
        throw new Error("Reload search rules before saving.");
      }
      const body = draftToInput(draft);
      if (panel?.kind === "edit") {
        return putSearchRule(panel.id, body);
      }
      return postSearchRule(body);
    },
    onSuccess: async (saved) => {
      setSaveError(null);
      setToast(null);
      try {
        await queryClient.invalidateQueries({
          queryKey: SEARCH_RULES_QUERY_KEY,
        });
      } catch {
        // The read line shows the failed refetch. Do not claim Saved.
      }
      if (readFailed()) return;
      setPanel(null);
      setDraft(emptyDraft());
      setToast({
        title: "Saved",
        text: `${saved.offer_name?.trim() || saved.offer_id} · ${saved.treatment}`,
      });
    },
    onError: (error) => {
      if (readFailed()) return;
      setSaveError(
        getApiErrorMessage(error, "Could not save the search rule."),
      );
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (id: string) => {
      if (readFailed()) {
        throw new Error("Reload search rules before removing.");
      }
      return deleteSearchRule(id);
    },
    onSuccess: async () => {
      try {
        await queryClient.invalidateQueries({
          queryKey: SEARCH_RULES_QUERY_KEY,
        });
      } catch {
        // The read line shows the failed refetch. Keep the confirm open.
      }
      if (readFailed()) return;
      setRemoveId(null);
    },
  });

  function openAdd() {
    if (!canEdit) return;
    setDraft(emptyDraft());
    setSaveError(null);
    setPanel({ kind: "add" });
  }

  function openEdit(id: string) {
    const rule = rules.find((candidate) => candidate.id === id);
    if (!rule) return;
    setDraft(draftFromRule(rule));
    setSaveError(null);
    setPanel({ kind: "edit", id });
  }

  function toggleTreatment(key: string) {
    const next = key as SearchRuleTreatment;
    setTreatmentFilter((prev) => (prev === next ? null : next));
  }

  const hasRules = rulesQuery.data != null;
  const waiting = !hasRules && (rulesQuery.isPending || rulesQuery.isLoading);
  let body = null;
  if (waiting) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading search rules"
      />
    );
  } else if (hasRules && rules.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No rules yet"
        text="Add a rule to choose which brands show first, move up, or stay hidden when members search."
        action={
          canEdit ? (
            <Button variant="primary" size="md" onClick={openAdd}>
              Add a rule
            </Button>
          ) : undefined
        }
      />
    );
  } else if (hasRules) {
    body = (
      <div className="flex flex-col gap-5">
        <SummaryFrames
          totals={[]}
          types={frameTypes}
          pressedKey={treatmentFilter}
          onToggle={toggleTreatment}
          typeMinWidth={180}
        />

        <div className="flex flex-wrap items-center gap-3">
          {canEdit ? (
            <Button variant="primary" size="header" onClick={openAdd}>
              Add a rule
            </Button>
          ) : null}
          <div className="min-w-0 flex-1">
            <FilterBar
              searchLabel="Find a rule"
              searchPlaceholder="Brand, partner or word"
              searchValue={query}
              onSearchChange={setQuery}
              height={36}
            />
          </div>
        </div>

        <ul
          aria-label="Search rules"
          className="m-0 flex list-none flex-col gap-2 p-0"
        >
          {rows.map((row) => (
            <li
              key={row.id}
              className="border-ggc-line bg-ggc-surface rounded-ggc-xl flex flex-wrap items-center gap-3 border px-4 py-3"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                  {row.brandLabel}
                </p>
                <p className="text-ggc-caption text-ggc-ink-muted m-0 truncate">
                  {row.partnerLine}
                </p>
                <p className="text-ggc-caption text-ggc-ink m-0">
                  {row.keywordsLabel}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <StatusPill
                    label={row.treatment}
                    tone={row.treatmentTone}
                    sub={row.weightLabel ?? undefined}
                  />
                  <StatusPill label={row.activeLabel} tone={row.activeTone} />
                </div>
              </div>
              {canEdit ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Edit ${row.brandLabel}`}
                    onClick={() => openEdit(row.id)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="textDanger"
                    size="sm"
                    aria-label={`Remove ${row.brandLabel}`}
                    onClick={() => setRemoveId(row.id)}
                  >
                    Remove
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {rows.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No rules match that filter."
            onClearFilters={() => {
              setQuery("");
              setTreatmentFilter(null);
            }}
          />
        ) : null}
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Search"
        icon="search"
        tile="accent"
        subtitle="Control what members find when they type a word in the app's search: show a brand first, move it up, or hide it."
      />

      {/* Stays mounted for the page's life. A failed read is passed through
          even when cached rules are still on screen, and the list stays under it.
          This page is the list, so there is no parent listHref. */}
      <ErrorLine
        error={rulesQuery.isError ? rulesQuery.error : null}
        op="read"
        about="Could not load search rules."
        onRetry={() => void rulesQuery.refetch()}
        onReload={() => void rulesQuery.refetch()}
      />

      {body}

      <DetailPanelDock>
        <SearchRuleEditor
          open={panel != null}
          mode={panel?.kind === "edit" ? "edit" : "add"}
          draft={draft}
          canEdit={canEdit}
          saving={saveMutation.isPending}
          readBlocked={rulesQuery.isError}
          error={saveError}
          onChange={setDraft}
          onClose={() => {
            setPanel(null);
            setSaveError(null);
          }}
          onSave={() => {
            if (rulesQuery.isError) return;
            void saveMutation.mutate();
          }}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={removeTarget != null}
        title={`Remove ${removeTarget?.offer_name?.trim() || removeTarget?.offer_id || "rule"}?`}
        consequence="Members stop seeing this rule in search until you add it again."
        confirmLabel="Remove rule"
        tone="danger"
        busy={removeMutation.isPending}
        onCancel={() => setRemoveId(null)}
        onConfirm={() => {
          if (rulesQuery.isError || !removeId) return;
          void removeMutation.mutate(removeId);
        }}
      />

      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}
