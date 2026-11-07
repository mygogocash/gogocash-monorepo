"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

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
  savedLanguagesLine,
  termsAfterSave,
  termsFrameCounts,
  termsNameProblem,
  type CategoryPolicyEntry,
  type TermsDraft,
  type TermsFrame,
  type TermsLocale,
  type TermsRow,
  type TooLongField,
} from "./termsModel";
import PageContainer from "../ui/PageContainer";

const TERMS_QUERY_ROOT = ["redesign", "terms"] as const;
const CATEGORIES_KEY = [...TERMS_QUERY_ROOT, "categories"] as const;
const POLICIES_KEY = [...TERMS_QUERY_ROOT, "policies"] as const;
const COUNTS_KEY = [...TERMS_QUERY_ROOT, "brand-counts"] as const;

/** Today's Policy Management tab: Retire, Delete content, templates, ja/ko/zh. */
const CLASSIC_TERMS_HREF = "/brands?tab=policy&classic=1";

const LINK_CLASS =
  "text-ggc-accent focus-visible:outline-ggc-focus rounded-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2";

type Editing = {
  categoryId: string;
  /** The category as Edit read it. */
  category: ResCategoryList;
  /** The server's copy when Edit was pressed. */
  baseline: TermsDraft;
  draft: TermsDraft;
};

type SaveVars = {
  categoryId: string;
  baseline: TermsDraft;
  draft: TermsDraft;
};

type SaveResult = {
  categoryName: string;
  /** "Thai and English": the languages the terms are in after the save. */
  languages: string;
};

/** A save this page stops before any write, with words for the admin. */
class TermsSaveRefused extends Error {}

type FreshCopy = {
  categories: ResCategoryList[];
  policies: CategoryPolicyEntry[];
};

function policyFor(
  policies: readonly CategoryPolicyEntry[],
  id: string,
): CategoryPolicyEntry | undefined {
  return policies.find((policy) => String(policy?.category_id) === id);
}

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
 * Categories are made on Category (page 33); this page writes terms only,
 * through the classic save command (`PUT /policy/aggregate`). Retire, Delete
 * content, templates and Japanese, Korean or Chinese terms stay on the
 * classic tab (`?classic=1`), which the page links to. Until #4968 lands, a
 * save reaches brands that pick the category from now on; no wording here
 * says it changes what existing brands show.
 *
 * The aggregate writes the category's name and icon and every stored
 * language, so Edit and Save both read the server's copy first and a save
 * lays only the boxes this admin changed over it (review round 1).
 */
export default function TermsPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal, ready } = usePermissions();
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

  const [editing, setEditing] = useState<Editing | null>(null);
  // The count shows only in the pop-up, so it is read once Edit is pressed.
  const countsQ = useQuery({
    queryKey: COUNTS_KEY,
    queryFn: listTermsBrandCounts,
    retry: false,
    enabled: mayWrite && editing !== null,
  });

  const categories = useMemo(() => categoriesQ.data ?? [], [categoriesQ.data]);
  const policies = useMemo(() => policiesQ.data ?? [], [policiesQ.data]);
  const rows = useMemo(
    () => buildTermsRows(categories, policies),
    [categories, policies],
  );
  const frameCounts = termsFrameCounts(rows);

  const [frame, setFrame] = useState<TermsFrame | null>(null);
  const [search, setSearch] = useState("");
  const visibleRows = filterTermsRows(rows, { frame, search });

  // The category whose Edit is reading the server's copy (finding 5, round 2).
  const [openingId, setOpeningId] = useState<string | null>(null);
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
  // Focus targets for a pop-up whose opener has gone (finding 4).
  const barRef = useRef<HTMLDivElement>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const lastEdited = useRef<string | null>(null);
  // The edit as last drawn, for a save that ends after the page moved on.
  const editingRef = useRef<Editing | null>(editing);
  useEffect(() => {
    editingRef.current = editing;
  }, [editing]);

  const categoryById = (id: string | null | undefined) =>
    id ? (categories.find((row) => row._id === id) ?? null) : null;
  // The list's copy; the one Edit read if the category has left the list, so
  // the pop-up and the admin's text stay while the save says why it stopped.
  const editingCategory = editing
    ? (categoryById(editing.categoryId) ?? editing.category)
    : null;
  const changes = editing
    ? draftChangeCount(editing.draft, editing.baseline)
    : 0;

  /** The server's category list and terms now, written into the page's cache. */
  async function readFresh(): Promise<FreshCopy> {
    const [freshCategories, freshPolicies] = await Promise.all([
      listTermsCategories(),
      listCategoryPolicies(),
    ]);
    queryClient.setQueryData(CATEGORIES_KEY, freshCategories);
    queryClient.setQueryData(POLICIES_KEY, freshPolicies);
    return { categories: freshCategories, policies: freshPolicies };
  }

  const saveMutation = useMutation({
    mutationFn: async ({
      categoryId,
      baseline,
      draft,
    }: SaveVars): Promise<SaveResult> => {
      // The save starts from the server's copy, never this tab's.
      const fresh = await readFresh();
      const category = fresh.categories.find((row) => row._id === categoryId);
      if (!category) {
        throw new TermsSaveRefused(
          "This category is no longer active on Category, so its terms cannot be saved here.",
        );
      }
      const nameProblem = termsNameProblem(category.name);
      if (nameProblem) throw new TermsSaveRefused(nameProblem);
      const policy = policyFor(fresh.policies, categoryId);
      const plan = buildTermsSavePlan({ categoryId, policy, baseline, draft });
      if (!plan.ok) throw new TermsSaveRefused(plan.message);
      const input: Omit<SaveCategoryTermsInput, "requestKey"> = {
        categoryId,
        categoryName: category.name,
        iconKey: resolveCategoryIconKey(category.icon_key, category.name),
        policy: plan.payload,
        defaultBanner: draft.bannerFile,
      };
      const signature = await policyAggregateSignature(input);
      const requestKey =
        request.current?.signature === signature
          ? request.current.requestKey
          : newPolicyRequestKey();
      request.current = { signature, requestKey };
      await saveCategoryTerms({ ...input, requestKey });
      return {
        categoryName: category.name,
        languages: savedLanguagesLine(termsAfterSave(policy, baseline, draft)),
      };
    },
    // The save stays running, and Edit off, until the list shows the saved
    // copy; the brand count does not change with terms and is not read again.
    onSuccess: async (result, { categoryId }) => {
      request.current = null;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: CATEGORIES_KEY }),
        queryClient.invalidateQueries({ queryKey: POLICIES_KEY }),
      ]);
      // A save closes only the edit it wrote, never one opened since
      // (review round 2, finding 2).
      if (editingRef.current?.categoryId === categoryId) {
        setEditing(null);
        setDialogOpen(false);
        setTooLong(null);
        setSaveError(null);
      }
      setToast({
        title: `Terms saved for ${result.categoryName}`,
        text: `${result.languages ? `In ${result.languages}. ` : ""}Brands that picked this category earlier keep their saved copy.`,
      });
    },
    onError: (error, { categoryId }) => {
      const message =
        error instanceof TermsSaveRefused
          ? error.message
          : getApiErrorMessage(error, "The terms could not be saved.");
      // Never shown in another category's pop-up.
      if (editingRef.current?.categoryId !== categoryId) {
        setToast({ title: "The terms were not saved", text: message });
        return;
      }
      setSaveError(message);
      setDialogOpen(true);
    },
  });

  async function startEdit(id: string) {
    request.current = null;
    lastEdited.current = id;
    setOpeningId(id);
    // Edit starts from the server's copy. If it cannot be read, the copy on
    // screen is used; the save reads the server again either way.
    let category = categoryById(id);
    let policy = policyFor(policies, id);
    try {
      const fresh = await readFresh();
      category = fresh.categories.find((row) => row._id === id) ?? null;
      policy = policyFor(fresh.policies, id);
    } catch {
      // Keep the copy on screen.
    }
    setOpeningId(null);
    if (!category) {
      setToast({
        title: "This category is no longer active",
        text: "The list now shows the categories on Category.",
      });
      return;
    }
    const base = draftFromPolicy(policy);
    setEditing({ categoryId: id, category, baseline: base, draft: base });
    setLocale("th");
    setTooLong(null);
    setSaveError(null);
    setDialogOpen(true);
  }

  /** The 1C bar's Save when it is back, else the row's Edit. */
  function focusAfterDialog(): HTMLElement | null {
    const barButtons = barRef.current?.querySelectorAll("button");
    if (barButtons && barButtons.length > 0) {
      return barButtons[barButtons.length - 1];
    }
    const id = lastEdited.current;
    return id ? (editButtons.current.get(id) ?? null) : null;
  }

  function onEdit(id: string) {
    if (openingId !== null) return;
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
    void startEdit(id);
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
    setSaveError(null);
    saveMutation.mutate({
      categoryId: editing.categoryId,
      baseline: editing.baseline,
      draft: editing.draft,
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
      // While one Edit reads the server's copy it says so, and no other Edit
      // can start (review round 2, finding 5). The pressed one stays on so it
      // keeps focus (finding 4); onEdit ignores a second press.
      cell: (row) => (
        <Button
          ref={(node: HTMLButtonElement | null) => {
            if (node) editButtons.current.set(row.id, node);
            else editButtons.current.delete(row.id);
          }}
          variant="secondary"
          size="sm"
          aria-label={`Edit terms for ${row.name}`}
          aria-busy={openingId === row.id || undefined}
          disabled={
            saveMutation.isPending ||
            (openingId !== null && openingId !== row.id)
          }
          onClick={() => onEdit(row.id)}
        >
          {openingId === row.id ? "Opening…" : "Edit"}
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
              stacked={{
                title: (row) => row.name,
                // The category cell is its icon and this name.
                titleColumn: "category",
                facts: ["terms", "languages"],
                action: mayWrite ? "actions" : undefined,
              }}
            />
          )}
        </section>
      </>
    );
  }

  const pendingCategory = categoryById(pendingEdit);

  return (
    <PageContainer width="reading" gap="tight">
      <PageHeader
        title="Terms by category"
        icon="doc"
        tile="accent"
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        subtitle="The terms and conditions members read on a brand page, written once per category in each language. A brand gets them when its program page picks the category."
      />

      {ready && !mayWrite && !loading && !failed ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          You can read this list. Changing terms needs worldwide Brands access.
        </p>
      ) : null}

      {mayWrite ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Retire a category, delete its content, start from a template, or
          change Japanese, Korean or Chinese terms on the{" "}
          <Link href={CLASSIC_TERMS_HREF} className={LINK_CLASS}>
            classic Policy tab
          </Link>
          .
        </p>
      ) : null}

      {body}

      {/* `contents`: the bar stays sticky in the page column; the wrapper only
          lets a closing pop-up find the bar's Save. */}
      <div ref={barRef} className="contents">
        {mayWrite && editing && editingCategory && !dialogOpen ? (
          <UnsavedBar
            changes={changes}
            saveWhat={`terms for ${editingCategory.name}`}
            saving={saveMutation.isPending}
            onSave={requestSave}
            onDiscard={discard}
          />
        ) : null}
      </div>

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
          returnFocus={focusAfterDialog}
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
          // The draft goes now, not when the next one opens, so the bar
          // cannot save it in between (review round 2, finding 2).
          discard();
          if (next) void startEdit(next);
        }}
        onCancel={() => setPendingEdit(null)}
      />

      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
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
