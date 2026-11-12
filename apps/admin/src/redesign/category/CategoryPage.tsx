"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { pathImage } from "@/utils/helper";
import type { ResCategoryList } from "@/types/category";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DetailPanelDock from "../ui/DetailPanelDock";
import ErrorLine from "../ui/ErrorLine";
import FilterBar from "../ui/FilterBar";
import Notice from "../ui/Notice";
import SortableList from "../ui/SortableList";
import StateBlock from "../ui/StateBlock";
import {
  createCategory,
  listCategories,
  listCategoryBrandCounts,
  saveCategoryOrder,
  updateCategory,
} from "./categoryApi";
import CategoryEditor, {
  emptyCategoryDraft,
  type CategoryDraft,
} from "./CategoryEditor";
import {
  buildCategoryListRow,
  categoryNameAlreadyUsed,
  countMissingBanners,
  orderCategoriesByIds,
  type CategoryListRow,
} from "./categoryModel";

type PanelMode = { kind: "add" } | { kind: "edit"; id: string };

/**
 * Page 33 · Category (#4220). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=category.
 *
 * Boards: 1A list, 1B edit, 1C add name clash, 1D saved, 1E loading,
 * 1F could not load. Country teams read only. Drag order → #4216
 * `PUT /admin/category-order`. Brand counts → #4361 summary. Icon glyph
 * write stays Waiting on the server (no `icon_key` on update-category).
 */
export default function CategoryPage() {
  const queryClient = useQueryClient();
  const { canMutateGlobal } = usePermissions();
  const mayWrite = canMutateGlobal ?? true;

  const [search, setSearch] = useState("");
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [draft, setDraft] = useState<CategoryDraft>(emptyCategoryDraft());
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [orderNotice, setOrderNotice] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [draftOrder, setDraftOrder] = useState<string[] | null>(null);

  const listKey = ["categories", "list", search] as const;
  const listQ = useQuery({
    queryKey: listKey,
    queryFn: () => listCategories(search),
    retry: false,
  });

  const countsQ = useQuery({
    queryKey: ["categories", "brand-counts"],
    queryFn: () => listCategoryBrandCounts(),
    retry: false,
  });

  const categories = listQ.data ?? [];
  const brandCounts = countsQ.isSuccess ? (countsQ.data ?? {}) : null;
  const searching = search.trim().length > 0;

  const orderedCategories = useMemo(() => {
    if (!draftOrder) return categories;
    return orderCategoriesByIds(categories, draftOrder);
  }, [categories, draftOrder]);

  const missingBanners = countMissingBanners(orderedCategories);
  const rows = useMemo(
    () =>
      orderedCategories.map((row) => buildCategoryListRow(row, brandCounts)),
    [orderedCategories, brandCounts],
  );

  const nameClash = categoryNameAlreadyUsed(
    draft.name,
    categories,
    panel?.kind === "edit" ? panel.id : undefined,
  );

  const categoryById = useCallback(
    (id: string) => orderedCategories.find((row) => row._id === id) ?? null,
    [orderedCategories],
  );

  const openAdd = useCallback(() => {
    setSaved(null);
    setSaveError(null);
    setDraft(emptyCategoryDraft());
    setPanel({ kind: "add" });
  }, []);

  const openEdit = useCallback((category: ResCategoryList) => {
    setSaved(null);
    setSaveError(null);
    setDraft({
      id: category._id,
      name: category.name ?? "",
      iconKey: (category.icon_key as CategoryDraft["iconKey"]) || "shopping",
      bannerFile: null,
      bannerSrc: category.banner ? pathImage(category.banner, "banner") : null,
    });
    setPanel({ kind: "edit", id: category._id });
  }, []);

  const listReadFailed = () =>
    queryClient.getQueryState(listKey)?.status === "error";

  const saveMutation = useMutation({
    mutationFn: async () => {
      // A failed re-read still holds the list from before the save. Refuse
      // the write until that read succeeds, so Save cannot put it back.
      if (listReadFailed()) {
        throw new Error("Reload categories before saving.");
      }
      if (panel?.kind === "add") {
        const created = await createCategory(draft.name);
        if (draft.bannerFile) {
          await updateCategory({
            id: created._id,
            banner: draft.bannerFile,
          });
        }
        return created.name;
      }
      if (panel?.kind === "edit") {
        await updateCategory({
          id: panel.id,
          name: draft.name,
          banner: draft.bannerFile,
        });
        return draft.name.trim();
      }
      return "";
    },
    onSuccess: async (name) => {
      setSaveError(null);
      try {
        await queryClient.invalidateQueries({ queryKey: ["categories"] });
      } catch {
        // The read line shows the failed refetch. Do not claim Saved.
      }
      if (listReadFailed()) return;
      setSaved(name || "Category");
      setPanel(null);
    },
    onError: (error) => {
      const message = getApiErrorMessage(error, "Could not save this category");
      setSaveError(message);
    },
  });

  const orderMutation = useMutation({
    mutationFn: (order: string[]) => {
      if (listReadFailed()) {
        throw new Error("Reload categories before saving.");
      }
      return saveCategoryOrder(order);
    },
    onSuccess: async () => {
      setOrderError(null);
      try {
        await queryClient.invalidateQueries({
          queryKey: ["categories", "list"],
        });
      } catch {
        // The read line shows the failed refetch. Do not claim the order saved.
      }
      if (listReadFailed()) return;
      setOrderNotice("Category order saved.");
      setDraftOrder(null);
    },
    onError: (error) => {
      setOrderNotice(null);
      setOrderError(
        getApiErrorMessage(
          error,
          "Could not save the category order. Reload and try again.",
        ),
      );
      setDraftOrder(null);
      void queryClient.invalidateQueries({ queryKey: ["categories", "list"] });
    },
  });

  const canReorder =
    mayWrite &&
    !searching &&
    rows.length > 1 &&
    !orderMutation.isPending &&
    !listQ.isError;

  const onReorder = useCallback(
    (next: CategoryListRow[]) => {
      if (!canReorder) return;
      const order = next.map((row) => row.id);
      setOrderNotice(null);
      setOrderError(null);
      setDraftOrder(order);
      orderMutation.mutate(order);
    },
    [canReorder, orderMutation],
  );

  const subtitle =
    orderedCategories.length === 0
      ? "Keep the categories members browse by tidy."
      : `${orderedCategories.length.toLocaleString()} ${
          orderedCategories.length === 1 ? "category" : "categories"
        }${
          missingBanners > 0
            ? ` · ${missingBanners.toLocaleString()} lack a banner`
            : ""
        }`;

  const hasList = listQ.data !== undefined;
  const waiting = !hasList && listQ.isPending;

  const editBrandCount =
    panel?.kind === "edit"
      ? brandCounts
        ? (brandCounts[panel.id] ?? 0)
        : null
      : null;

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Category"
        icon="grid"
        tile="accent"
        subtitle={subtitle}
        sample
        actions={
          mayWrite ? (
            <Button
              variant="primary"
              size="header"
              onClick={openAdd}
              aria-label="Add a category"
            >
              Add a category
            </Button>
          ) : null
        }
      />

      {!mayWrite ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Country teams cannot change worldwide categories. You can still read
          the list.
        </p>
      ) : null}

      {mayWrite && searching && rows.length > 0 ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Clear search to drag the worldwide browse order.
        </p>
      ) : null}

      {saved ? <Notice tone="confirmation">Saved {saved}.</Notice> : null}
      {orderNotice ? <Notice tone="confirmation">{orderNotice}</Notice> : null}
      {orderError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {orderError}{" "}
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => void listQ.refetch()}
          >
            Reload
          </Button>
        </p>
      ) : null}

      {/* Stays mounted for the page's life. A failed read is passed through
          even when the cached list is still on screen, and the list stays under it. */}
      <ErrorLine
        error={listQ.isError ? listQ.error : null}
        op="read"
        about="Could not load categories."
        onRetry={() => void listQ.refetch()}
        onReload={() => void listQ.refetch()}
        listHref="/category"
      />

      <FilterBar
        searchLabel="Search categories"
        searchPlaceholder="Category name"
        searchValue={search}
        onSearchChange={(value) => {
          setDraftOrder(null);
          setSearch(value);
        }}
        height={36}
      />

      {waiting ? (
        <StateBlock variant="loading" shape="rows" label="Loading categories" />
      ) : null}

      {listQ.isSuccess && categories.length === 0 && searching ? (
        // A search with no match is not an empty list (#5812 review r3, L7).
        <StateBlock
          variant="empty"
          title="No category matches"
          text={`No category is named like "${search.trim()}". Check the spelling, or clear the search to see every category.`}
          onClearFilters={() => {
            setDraftOrder(null);
            setSearch("");
          }}
        />
      ) : null}

      {listQ.isSuccess && categories.length === 0 && !searching ? (
        <StateBlock
          variant="empty"
          title="No categories yet"
          text="Add a category so members can browse brands by topic."
          action={
            mayWrite ? (
              <Button variant="primary" onClick={openAdd}>
                Add a category
              </Button>
            ) : null
          }
        />
      ) : null}

      {hasList && rows.length > 0 ? (
        <SortableList
          label="Categories in browse order"
          items={rows.map((row) => ({ id: row.id, label: row.name }))}
          disabled={!canReorder}
          onReorder={(next) => {
            const byId = new Map(rows.map((row) => [row.id, row]));
            onReorder(
              next
                .map((item) => byId.get(item.id))
                .filter((row): row is CategoryListRow => Boolean(row)),
            );
          }}
          renderItem={(item) => {
            const row = rows.find((candidate) => candidate.id === item.id);
            if (!row) return item.label;
            const category = categoryById(row.id);
            return (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                {row.iconSrc ? (
                  <img
                    src={pathImage(row.iconSrc)}
                    alt=""
                    className="border-ggc-line bg-ggc-subtle rounded-ggc-lg size-10 shrink-0 border object-cover"
                  />
                ) : (
                  <span className="border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted rounded-ggc-lg flex size-10 shrink-0 items-center justify-center border">
                    {row.name.slice(0, 1)}
                  </span>
                )}
                <span className="text-ggc-body text-ggc-ink min-w-0 flex-1 truncate font-medium">
                  {row.name}
                </span>
                {row.hasBanner && row.bannerSrc ? (
                  <img
                    src={pathImage(row.bannerSrc, "banner")}
                    alt=""
                    className="border-ggc-line bg-ggc-subtle rounded-ggc-md h-10 w-24 shrink-0 border object-cover"
                  />
                ) : (
                  <span className="text-ggc-warning text-ggc-body shrink-0">
                    No banner yet
                  </span>
                )}
                {category && mayWrite ? (
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    aria-label={`Edit ${row.name}`}
                    onClick={() => openEdit(category)}
                  >
                    Edit
                  </Button>
                ) : null}
              </div>
            );
          }}
        />
      ) : null}

      <DetailPanelDock>
        <CategoryEditor
          open={panel !== null}
          mode={panel?.kind === "edit" ? "edit" : "add"}
          draft={draft}
          onChange={setDraft}
          onClose={() => {
            setPanel(null);
            setSaveError(null);
          }}
          onSave={() => {
            if (listQ.isError) return;
            saveMutation.mutate();
          }}
          busy={saveMutation.isPending}
          readOnly={!mayWrite}
          error={saveError}
          nameClash={nameClash}
          brandCount={editBrandCount}
        />
      </DetailPanelDock>
    </div>
  );
}
