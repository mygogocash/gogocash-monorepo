"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { pathImage } from "@/utils/helper";
import type { ResCategoryList } from "@/types/category";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import { createCategory, listCategories, updateCategory } from "./categoryApi";
import CategoryEditor, {
  emptyCategoryDraft,
  type CategoryDraft,
} from "./CategoryEditor";
import {
  buildCategoryListRow,
  categoryNameAlreadyUsed,
  countMissingBanners,
  type CategoryListRow,
} from "./categoryModel";

type PanelMode = { kind: "add" } | { kind: "edit"; id: string };

/**
 * Page 33 · Category (#4220). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=category.
 *
 * Boards: 1A list, 1B edit, 1C add name clash, 1D saved, 1E loading,
 * 1F could not load. Country teams read only. Brand count / order / icon_key
 * write wait on the server (#4216).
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

  const listQ = useQuery({
    queryKey: ["categories", "list", search],
    queryFn: () => listCategories(search),
    retry: false,
  });

  const categories = listQ.data ?? [];
  const missingBanners = countMissingBanners(categories);
  const rows = useMemo(
    () => categories.map((row) => buildCategoryListRow(row)),
    [categories],
  );

  const nameClash = categoryNameAlreadyUsed(
    draft.name,
    categories,
    panel?.kind === "edit" ? panel.id : undefined,
  );

  const categoryById = useCallback(
    (id: string) => categories.find((row) => row._id === id) ?? null,
    [categories],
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

  const saveMutation = useMutation({
    mutationFn: async () => {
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
      setSaved(name || "Category");
      setPanel(null);
      await queryClient.invalidateQueries({ queryKey: ["categories", "list"] });
    },
    onError: (error) => {
      const message = getApiErrorMessage(error, "Could not save this category");
      setSaveError(message);
    },
  });

  const columns = useMemo<DataTableColumn<CategoryListRow>[]>(
    () => [
      {
        key: "category",
        header: "Category",
        width: "minmax(0, 1.4fr)",
        cell: (row) => (
          <span className="flex min-w-0 items-center gap-3">
            {row.iconSrc ? (
              <img
                src={pathImage(row.iconSrc)}
                alt=""
                className="border-ggc-line bg-ggc-subtle rounded-ggc-lg size-10 border object-cover"
              />
            ) : (
              <span className="border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted rounded-ggc-lg flex size-10 items-center justify-center border">
                {row.name.slice(0, 1)}
              </span>
            )}
            <TextCell strong>{row.name}</TextCell>
          </span>
        ),
      },
      {
        key: "banner",
        header: "Banner",
        width: "minmax(0, 1.2fr)",
        cell: (row) =>
          row.hasBanner && row.bannerSrc ? (
            <img
              src={pathImage(row.bannerSrc, "banner")}
              alt=""
              className="border-ggc-line bg-ggc-subtle rounded-ggc-md h-10 w-24 border object-cover"
            />
          ) : (
            <span className="text-ggc-warning text-ggc-body">
              No banner yet
            </span>
          ),
      },
      {
        key: "actions",
        header: "Actions",
        hideHeader: true,
        width: "96px",
        align: "end",
        cell: (row) => {
          const category = categoryById(row.id);
          if (!category || !mayWrite) return null;
          return (
            <Button
              type="button"
              variant="text"
              size="sm"
              aria-label={`Edit ${row.name}`}
              onClick={() => openEdit(category)}
            >
              Edit
            </Button>
          );
        },
      },
    ],
    [categoryById, mayWrite, openEdit],
  );

  const subtitle =
    categories.length === 0
      ? "Keep the categories members browse by tidy."
      : `${categories.length.toLocaleString()} ${
          categories.length === 1 ? "category" : "categories"
        }${
          missingBanners > 0
            ? ` · ${missingBanners.toLocaleString()} lack a banner`
            : ""
        }`;

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Category"
        icon="tag"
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

      {saved ? <Notice tone="confirmation">Saved {saved}.</Notice> : null}

      <FilterBar
        searchLabel="Search categories"
        searchPlaceholder="Category name"
        searchValue={search}
        onSearchChange={setSearch}
        height={36}
      />

      {listQ.isLoading ? (
        <StateBlock variant="loading" shape="rows" label="Loading categories" />
      ) : null}

      {listQ.isError ? (
        <StateBlock
          variant="error"
          what="categories"
          reason={getApiErrorMessage(
            listQ.error,
            "The categories request failed",
          )}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && categories.length === 0 ? (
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

      {!listQ.isLoading && !listQ.isError && rows.length > 0 ? (
        <DataTable
          title="Categories"
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          selectedKey={panel?.kind === "edit" ? panel.id : null}
          density="list"
          minWidth={720}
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
          onSave={() => saveMutation.mutate()}
          busy={saveMutation.isPending}
          readOnly={!mayWrite}
          error={saveError}
          nameClash={nameClash}
        />
      </DetailPanelDock>
    </div>
  );
}
