"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import CategoryIcon, {
  resolveCategoryIconKey,
} from "@/components/policy/CategoryIcon";
import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  newPolicyRequestKey,
  policyAggregateSignature,
} from "@/lib/policyAggregateCommand";
import type { ResCategoryList } from "@/types/category";
import { pathImage } from "@/utils/helper";

import PageHeader from "../PageHeader";
import { formatDateTimeParts } from "../format";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import UnsavedBar from "../ui/UnsavedBar";
import TermsDialog, { type BrandCountState } from "./TermsDialog";
import {
  listCategoryPolicies,
  listTermsBrandCounts,
  listTermsCategories,
  saveCategoryTerms,
  type SaveCategoryTermsInput,
} from "./termsApi";
import {
  buildTermsRows,
  buildTermsSavePlan,
  draftChangeCount,
  draftFromPolicy,
  filterTermsRows,
  firstTooLong,
  languagesLine,
  mergedTranslations,
  savedLanguagesLine,
  termsFrameCounts,
  type CategoryPolicyEntry,
  type TermsDraft,
  type TermsFrame,
  type TermsLocale,
  type TermsRow,
  type TooLongField,
} from "./termsModel";

const TERMS_QUERY_ROOT = ["redesign", "terms"] as const;
const CATEGORIES_KEY = [...TERMS_QUERY_ROOT, "categories"] as const;
const POLICIES_KEY = [...TERMS_QUERY_ROOT, "policies"] as const;
const COUNTS_KEY = [...TERMS_QUERY_ROOT, "brand-counts"] as const;

type Editing = {
  categoryId: string;
  baseline: TermsDraft;
  draft: TermsDraft;
};

type SaveVars = {
  input: Omit<SaveCategoryTermsInput, "requestKey">;
  /** "Thai and English": the languages the terms are in after the save. */
  languages: string;
};

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

function writtenLine(row: TermsRow): string {
  const words = plural(row.words, "word", "words");
  if (!row.updatedAt) return words;
  const { date } = formatDateTimeParts(row.updatedAt);
  return `${words} · updated ${date}`;
}

/**
 * Page 38, Terms by category (#4226), on `/brands?tab=policy` behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=terms. Boards 1A list, 1B edit pop-up,
 * 1C unsaved changes, 1D saved, 1E too long, 1F loading, 1G could not load.
 *
 * Categories are made and retired on Category (page 33); this page writes
 * terms only, through the classic save command (`PUT /policy/aggregate`).
 * Until #4968 lands, a save reaches brands that pick the category from now
 * on; no wording here says it changes what existing brands show.
 */
export default function TermsPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  // The server asks for brands:manage and a worldwide admin (requireGlobalWrite).
  const mayWrite = can("brands:manage") && canMutateGlobal !== false;

  const categoriesQ = useQuery({
    queryKey: CATEGORIES_KEY,
    queryFn: listTermsCategories,
    retry: false,
  });
  const policiesQ = useQuery({
    queryKey: POLICIES_KEY,
    queryFn: listCategoryPolicies,
    retry: false,
  });
  const countsQ = useQuery({
    queryKey: COUNTS_KEY,
    queryFn: listTermsBrandCounts,
    retry: false,
  });

  const categories = useMemo(() => categoriesQ.data ?? [], [categoriesQ.data]);
  const policies = useMemo(() => policiesQ.data ?? [], [policiesQ.data]);
  const policyById = useMemo(() => {
    const map = new Map<string, CategoryPolicyEntry>();
    for (const policy of policies) {
      if (policy?.category_id) map.set(String(policy.category_id), policy);
    }
    return map;
  }, [policies]);
  const rows = useMemo(
    () => buildTermsRows(categories, policies),
    [categories, policies],
  );
  const frameCounts = termsFrameCounts(rows);

  const [frame, setFrame] = useState<TermsFrame | null>(null);
  const [search, setSearch] = useState("");
  const visibleRows = filterTermsRows(rows, { frame, search });

  const [editing, setEditing] = useState<Editing | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [locale, setLocale] = useState<TermsLocale>("th");
  const [tooLong, setTooLong] = useState<TooLongField | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pendingEdit, setPendingEdit] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // A retry of the same save keeps its idempotency key; a new save starts fresh.
  const request = useRef<{ signature: string; requestKey: string } | null>(
    null,
  );

  const categoryById = (id: string | null | undefined) =>
    id ? (categories.find((row) => row._id === id) ?? null) : null;
  const editingCategory = categoryById(editing?.categoryId);
  const changes = editing
    ? draftChangeCount(editing.draft, editing.baseline)
    : 0;

  const saveMutation = useMutation({
    mutationFn: async ({ input }: SaveVars) => {
      const signature = await policyAggregateSignature(input);
      const requestKey =
        request.current?.signature === signature
          ? request.current.requestKey
          : newPolicyRequestKey();
      request.current = { signature, requestKey };
      await saveCategoryTerms({ ...input, requestKey });
    },
    onSuccess: (_data, vars) => {
      request.current = null;
      setEditing(null);
      setDialogOpen(false);
      setTooLong(null);
      setSaveError(null);
      setToast({
        title: `Terms saved for ${vars.input.categoryName}`,
        text: `${vars.languages ? `In ${vars.languages}. ` : ""}Brands that picked this category earlier keep their saved copy.`,
      });
      void queryClient.invalidateQueries({ queryKey: TERMS_QUERY_ROOT });
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "The terms could not be saved."));
      setDialogOpen(true);
    },
  });

  function startEdit(id: string) {
    const base = draftFromPolicy(policyById.get(id));
    request.current = null;
    setEditing({ categoryId: id, baseline: base, draft: base });
    setLocale("th");
    setTooLong(null);
    setSaveError(null);
    setDialogOpen(true);
  }

  function onEdit(id: string) {
    setToast(null);
    if (editing && changes > 0) {
      if (editing.categoryId === id) {
        setTooLong(null);
        setDialogOpen(true);
      } else {
        setPendingEdit(id);
      }
      return;
    }
    startEdit(id);
  }

  function closeDialog() {
    setDialogOpen(false);
    setTooLong(null);
    setSaveError(null);
    if (changes === 0) setEditing(null);
  }

  function discard() {
    request.current = null;
    setEditing(null);
    setSaveError(null);
    setTooLong(null);
  }

  function requestSave() {
    if (!editing || !editingCategory || saveMutation.isPending) return;
    // Board 1E: the server's measure, checked before anything is sent.
    const over = firstTooLong(editing.draft);
    if (over) {
      setLocale(over.locale);
      setTooLong(over);
      setDialogOpen(true);
      return;
    }
    const policy = policyById.get(editing.categoryId);
    const plan = buildTermsSavePlan({
      categoryId: editing.categoryId,
      policy,
      baseline: editing.baseline,
      draft: editing.draft,
    });
    if (!plan.ok) {
      setSaveError(plan.message);
      setDialogOpen(true);
      return;
    }
    setSaveError(null);
    saveMutation.mutate({
      input: {
        categoryId: editingCategory._id,
        categoryName: editingCategory.name,
        iconKey: resolveCategoryIconKey(
          editingCategory.icon_key,
          editingCategory.name,
        ),
        policy: plan.payload,
        defaultBanner: editing.draft.bannerFile,
      },
      languages: savedLanguagesLine(
        mergedTranslations(policy?.terms, editing.draft.terms),
      ),
    });
  }

  const brandCount: BrandCountState = countsQ.isPending
    ? { status: "loading" }
    : countsQ.isError
      ? { status: "error" }
      : {
          status: "ready",
          count: editing ? (countsQ.data?.[editing.categoryId] ?? null) : null,
        };

  const columns: DataTableColumn<TermsRow>[] = [
    {
      key: "category",
      header: "Category",
      width: "minmax(0, 1fr)",
      cell: (row) => <CategoryCell category={categoryById(row.id)} row={row} />,
    },
    {
      key: "terms",
      header: "Terms",
      width: "minmax(0, 1fr)",
      cell: (row) =>
        row.written ? (
          <TextCell sub={writtenLine(row)}>Written</TextCell>
        ) : (
          <span className="text-ggc-body text-ggc-warning font-medium">
            Not written yet
          </span>
        ),
    },
    {
      key: "languages",
      header: "Languages",
      width: "200px",
      cell: (row) => (
        <span className="text-ggc-body text-ggc-ink-muted">
          {languagesLine(row.languages)}
        </span>
      ),
    },
  ];
  if (mayWrite) {
    columns.push({
      key: "actions",
      header: "Actions",
      hideHeader: true,
      width: "88px",
      align: "end",
      cell: (row) => (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Edit terms for ${row.name}`}
          disabled={saveMutation.isPending}
          onClick={() => onEdit(row.id)}
        >
          Edit
        </Button>
      ),
    });
  }

  const loading = categoriesQ.isPending || policiesQ.isPending;
  const failed = categoriesQ.isError || policiesQ.isError;
  const failure = categoriesQ.isError ? categoriesQ.error : policiesQ.error;
  const filtered = frame !== null || search.trim() !== "";

  let body;
  if (loading) {
    body = (
      <div aria-busy="true" className="flex flex-col gap-5">
        <StateBlock
          variant="loading"
          shape="frames"
          count={2}
          label="Loading terms"
        />
        <StateBlock
          variant="loading"
          shape="rows"
          count={6}
          label="Loading categories"
        />
      </div>
    );
  } else if (failed) {
    body = (
      <StateBlock
        variant="error"
        what="the terms"
        reason={getApiErrorMessage(
          failure,
          "The server did not answer. Try again in a moment.",
        )}
        onRetry={() => {
          void categoriesQ.refetch();
          void policiesQ.refetch();
        }}
      />
    );
  } else {
    body = (
      <>
        <SummaryFrames
          totals={[]}
          types={[
            {
              key: "written",
              label: "Terms written",
              color: "green",
              value: frameCounts.written.toLocaleString("en-US"),
              unit: frameCounts.written === 1 ? "category" : "categories",
              sub: "Ready for brands to pick",
              title: "Show only categories with terms",
              pressedTitle: "Show every category",
            },
            {
              key: "notWritten",
              label: "Not written yet",
              color: "gold",
              value: frameCounts.notWritten.toLocaleString("en-US"),
              unit: frameCounts.notWritten === 1 ? "category" : "categories",
              sub: "No terms text saved yet",
              title: "Show only categories with no terms yet",
              pressedTitle: "Show every category",
            },
          ]}
          pressedKey={frame}
          onToggle={(key) =>
            setFrame((current) =>
              current === key ? null : (key as TermsFrame),
            )
          }
        />

        <section aria-labelledby="terms-list" className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h2
              id="terms-list"
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Terms by category
            </h2>
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {`${plural(rows.length, "category", "categories")}, the same as Category.`}
            </p>
          </div>
          <FilterBar
            searchLabel="Search categories"
            searchPlaceholder="Category name"
            searchValue={search}
            onSearchChange={setSearch}
            height={36}
          />
          {rows.length === 0 ? (
            <StateBlock
              variant="empty"
              title="No categories yet"
              text="Categories are made on Category; their terms are written here."
            />
          ) : visibleRows.length === 0 ? (
            <StateBlock
              variant="empty"
              title={filtered ? "No categories match" : "No categories to show"}
              text="Check the spelling, or show every category."
              onClearFilters={() => {
                setFrame(null);
                setSearch("");
              }}
            />
          ) : (
            <DataTable
              title="Terms by category"
              columns={columns}
              rows={visibleRows}
              rowKey={(row) => row.id}
              selectedKey={dialogOpen ? (editing?.categoryId ?? null) : null}
              minWidth={720}
              density="compact"
            />
          )}
        </section>
      </>
    );
  }

  const pendingCategory = categoryById(pendingEdit);

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5">
      <PageHeader
        title="Terms by category"
        icon="doc"
        tile="accent"
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        subtitle="The terms and conditions members read on a brand page, written once per category in each language. A brand gets them when its program page picks the category."
      />

      {!mayWrite && !loading && !failed ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          You can read this list. Changing terms needs worldwide Brands access.
        </p>
      ) : null}

      {body}

      {mayWrite && editing && editingCategory && !dialogOpen ? (
        <UnsavedBar
          changes={changes}
          saveWhat={`terms for ${editingCategory.name}`}
          saving={saveMutation.isPending}
          onSave={requestSave}
          onDiscard={discard}
        />
      ) : null}

      {mayWrite && editing && editingCategory && dialogOpen ? (
        <TermsDialog
          categoryName={editingCategory.name}
          draft={editing.draft}
          onDraftChange={(draft) => {
            setSaveError(null);
            setEditing((current) => (current ? { ...current, draft } : null));
          }}
          locale={locale}
          onLocaleChange={setLocale}
          brandCount={brandCount}
          currentBanner={
            editingCategory.banner
              ? pathImage(editingCategory.banner, "banner") || null
              : null
          }
          tooLong={tooLong}
          onBackToText={() => setTooLong(null)}
          changes={changes}
          busy={saveMutation.isPending}
          error={saveError}
          onSave={requestSave}
          onClose={closeDialog}
        />
      ) : null}

      <ConfirmDialog
        open={pendingCategory !== null && editingCategory !== null}
        title="Discard the unsaved terms?"
        consequence={`The changes to ${editingCategory?.name ?? "this category"} are not saved yet. Editing ${pendingCategory?.name ?? "another category"} discards them.`}
        confirmLabel={`Discard and edit ${pendingCategory?.name ?? "it"}`}
        tone="danger"
        onConfirm={() => {
          const next = pendingEdit;
          setPendingEdit(null);
          if (next) startEdit(next);
        }}
        onCancel={() => setPendingEdit(null)}
      />

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}

function CategoryCell({
  category,
  row,
}: {
  category: ResCategoryList | null;
  row: TermsRow;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden="true"
        className="bg-ggc-accent-soft text-ggc-accent-strong rounded-ggc-md flex size-8 shrink-0 items-center justify-center"
      >
        <CategoryIcon
          name={row.name}
          iconKey={category?.icon_key}
          className="size-4"
        />
      </span>
      <span className="text-ggc-body text-ggc-ink min-w-0 font-medium [overflow-wrap:anywhere]">
        {row.name}
      </span>
    </span>
  );
}
