"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { checkShopSlug } from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { CatalogShop } from "@/types/catalog";

import BrandLogo from "../brands/BrandLogo";
import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  listStoreBrands,
  listStoreProducts,
  listStoreShops,
  productsForShop,
  updateStoreShop,
} from "./shopApi";
import {
  brandOptions,
  draftFromShop,
  draftToPayload,
  emptyDraft,
  hideConsequence,
  hidePayload,
  membersSeeIt,
  shopsOnly,
  shopStatusWord,
  type ShopDraft,
} from "./shopModel";
import StoreShopsPanel from "./StoreShopsPanel";

type PanelMode = { kind: "make" } | { kind: "edit"; id: string };

/**
 * Store shops redesign (tab 67, #4258). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-shops.
 *
 * Boards: 1A list, 1B make, 1C edit, 1D hide confirm, 1E could not save.
 * Link-name check and shops-only list land with #4255.
 */
export default function StoreShopsPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayWrite = can("catalog:manage") && (canMutateGlobal ?? true);

  const listQ = useQuery({
    queryKey: ["catalog", "shops"],
    queryFn: listStoreShops,
    retry: false,
  });

  const brandsQ = useQuery({
    queryKey: ["catalog", "brands"],
    queryFn: listStoreBrands,
    retry: false,
  });

  const productsQ = useQuery({
    queryKey: ["catalog", "products"],
    queryFn: listStoreProducts,
    retry: false,
  });

  const allRows = listQ.data ?? [];
  const shops = useMemo(() => shopsOnly(allRows), [allRows]);
  const makeBrandOptions = useMemo(
    () => brandOptions(brandsQ.data ?? allRows),
    [brandsQ.data, allRows],
  );

  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [draft, setDraft] = useState<ShopDraft>(emptyDraft);
  const [hideId, setHideId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [hideError, setHideError] = useState<string | null>(null);

  const hideTarget = useMemo(
    () => shops.find((row) => row._id === hideId) ?? null,
    [hideId, shops],
  );

  const hideProductTitles = useMemo(() => {
    if (!hideTarget) return [] as string[];
    return productsForShop(productsQ.data ?? [], hideTarget).map(
      (product) => product.title,
    );
  }, [hideTarget, productsQ.data]);

  const linkSlug = panel === null ? "" : draft.link_name.trim();
  const linkBrandId = panel === null ? "" : draft.brand_id;
  const linkCheckQ = useQuery({
    queryKey: ["catalog", "shops", "slug-check", linkSlug, linkBrandId],
    queryFn: () =>
      checkShopSlug({
        slug: linkSlug,
        ...(linkBrandId ? { brand_id: linkBrandId } : {}),
      }),
    enabled: Boolean(linkSlug),
    retry: false,
    staleTime: 5_000,
  });
  const linkNameCheckMessage = useMemo(() => {
    if (!linkSlug || linkCheckQ.isError) return null;
    const answer = linkCheckQ.data;
    if (!answer) return null;
    if (answer.available) return `“${answer.slug}” is free`;
    if (answer.reason === "empty") {
      return "Enter a link name with letters or numbers";
    }
    return `“${answer.slug}” is already taken`;
  }, [linkSlug, linkCheckQ.data, linkCheckQ.isError]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!draft.brand_id.trim()) {
        throw new Error("Select a brand to make a shop.");
      }
      return updateStoreShop(draft.brand_id, draftToPayload(draft));
    },
    onSuccess: async () => {
      setSaveError(null);
      setPanel(null);
      await queryClient.invalidateQueries({ queryKey: ["catalog", "shops"] });
      await queryClient.invalidateQueries({ queryKey: ["catalog", "brands"] });
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save"));
    },
  });

  const hideMutation = useMutation({
    mutationFn: async (id: string) => updateStoreShop(id, hidePayload()),
    onSuccess: async () => {
      setHideError(null);
      setHideId(null);
      await queryClient.invalidateQueries({ queryKey: ["catalog", "shops"] });
    },
    onError: (error) => {
      setHideError(getApiErrorMessage(error, "Could not hide this shop"));
    },
  });

  const openMake = useCallback(() => {
    setSaveError(null);
    setDraft(emptyDraft());
    setPanel({ kind: "make" });
  }, []);

  const openEdit = useCallback((shop: CatalogShop) => {
    setSaveError(null);
    setDraft(draftFromShop(shop));
    setPanel({ kind: "edit", id: shop._id });
  }, []);

  const askHide = useCallback((id: string) => {
    setHideError(null);
    setHideId(id);
  }, []);

  const columns = useMemo<DataTableColumn<CatalogShop>[]>(
    () => [
      {
        key: "brand",
        header: "Brand",
        width: "minmax(0, 1.8fr)",
        cell: (row) => (
          <span className="flex min-w-0 items-start gap-2.5">
            <BrandLogo name={row.brand_name} logo={row.logo ?? ""} />
            <TextCell strong sub={row.shop_slug || undefined}>
              {row.brand_name}
            </TextCell>
          </span>
        ),
      },
      {
        key: "shown",
        header: "Members see it",
        width: "120px",
        cell: (row) => {
          const visibility = membersSeeIt(row.shop_visible);
          return <StatusPill label={visibility.label} tone={visibility.tone} />;
        },
      },
      {
        key: "help",
        header: "Help email",
        width: "minmax(0, 1.2fr)",
        cell: (row) => row.support_email?.trim() || "—",
      },
      {
        key: "status",
        header: "Status",
        width: "120px",
        cell: (row) => <StatusPill status={shopStatusWord(row.shop_status)} />,
      },
      {
        key: "actions",
        header: "Actions",
        hideHeader: true,
        width: "148px",
        align: "end",
        cell: (row) =>
          mayWrite ? (
            <div className="flex flex-wrap justify-end gap-1">
              <Button
                type="button"
                variant="text"
                size="sm"
                aria-label={`Edit ${row.brand_name}`}
                onClick={() => openEdit(row)}
              >
                Edit
              </Button>
              {row.shop_visible !== false ? (
                <Button
                  type="button"
                  variant="textDanger"
                  size="sm"
                  aria-label={`Hide ${row.brand_name}`}
                  onClick={() => askHide(row._id)}
                >
                  Hide
                </Button>
              ) : null}
            </div>
          ) : null,
      },
    ],
    [askHide, mayWrite, openEdit],
  );

  const countryReadOnlyNote =
    !canMutateGlobal && can("catalog:view")
      ? "Country teams cannot change worldwide store shops. You can still read the list."
      : null;

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Shops"
        icon="store"
        tile="accent"
        subtitle="Choose which brands have a shop in the GoGoCash store and whether members can see it. GoGoCash sends every order."
        sample
        actions={
          mayWrite ? (
            <Button
              variant="primary"
              size="header"
              onClick={openMake}
              aria-label="Make a shop"
            >
              Make a shop
            </Button>
          ) : null
        }
      />

      {countryReadOnlyNote ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {countryReadOnlyNote}
        </p>
      ) : null}

      {listQ.isLoading ? (
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading store shops"
        />
      ) : null}

      {listQ.isError ? (
        <StateBlock
          variant="error"
          what="store shops"
          reason={getApiErrorMessage(
            listQ.error,
            "The catalog shops request failed",
          )}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && shops.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No shops yet"
          text="Make a shop to put a brand in the GoGoCash store."
          action={
            mayWrite ? (
              <Button variant="primary" onClick={openMake}>
                Make a shop
              </Button>
            ) : null
          }
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && shops.length > 0 ? (
        <DataTable
          title="Shops"
          columns={columns}
          rows={shops}
          rowKey={(row) => row._id}
          selectedKey={panel?.kind === "edit" ? panel.id : null}
          density="list"
          minWidth={880}
          stacked={{
            title: (row) => `Shop ${row.brand_name}`,
            // Brand names repeat; every listed shop has its own slug.
            tieBreak: (row) => row.shop_slug?.trim() || row.brand_slug,
            // The page has no h2: the cards sit straight under its h1.
            headingLevel: 2,
            status: "status",
            facts: ["shown", "help"],
            action: "actions",
          }}
        />
      ) : null}

      <DetailPanelDock>
        <StoreShopsPanel
          open={panel !== null}
          mode={panel?.kind === "edit" ? "edit" : "make"}
          draft={draft}
          brandOptions={makeBrandOptions}
          onChange={setDraft}
          onClose={() => {
            setPanel(null);
            setSaveError(null);
          }}
          onSave={() => saveMutation.mutate()}
          busy={saveMutation.isPending}
          readOnly={!mayWrite}
          error={saveError}
          linkNameCheckWaiting={false}
          linkNameCheckMessage={linkNameCheckMessage}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={hideId !== null}
        title={
          hideTarget ? `Hide ${hideTarget.brand_name}?` : "Hide this shop?"
        }
        consequence={hideConsequence(
          hideTarget?.brand_name ?? "this shop",
          hideProductTitles,
        )}
        confirmLabel={
          hideTarget ? `Hide ${hideTarget.brand_name}` : "Hide shop"
        }
        tone="danger"
        busy={hideMutation.isPending}
        error={hideError}
        onCancel={() => {
          setHideId(null);
          setHideError(null);
        }}
        onConfirm={() => {
          if (hideId) hideMutation.mutate(hideId);
        }}
      />
    </div>
  );
}
