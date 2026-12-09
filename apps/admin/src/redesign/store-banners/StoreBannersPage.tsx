"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { safeMediaSrc } from "@/lib/securityPrimitives";
import type { CatalogBanner } from "@/types/catalog";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  archiveStoreBanner,
  createStoreBanner,
  listStoreBanners,
  updateStoreBanner,
} from "./bannerApi";
import {
  bannerDateSub,
  bannerStatusWord,
  bannerTieBreak,
  deviceLabel,
  draftFromBanner,
  draftToPayload,
  emptyDraft,
  opensCell,
  placementLabel,
  type BannerDraft,
} from "./bannerModel";
import StoreBannersPanel from "./StoreBannersPanel";

type PanelMode = { kind: "add" } | { kind: "edit"; id: string };

/**
 * Store banners redesign (tab 66, #4257). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-banners.
 *
 * Boards: 1A list, 1B edit panel, 1C archive confirm, 1D country read-only,
 * 1E empty, 1F could not save. Picture upload uses catalog media (#4255).
 */
export default function StoreBannersPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayWrite = can("catalog:manage") && (canMutateGlobal ?? true);

  const listQ = useQuery({
    queryKey: ["catalog", "banners"],
    queryFn: listStoreBanners,
    retry: false,
  });

  const banners = listQ.data ?? [];
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [draft, setDraft] = useState<BannerDraft>(emptyDraft);
  const [archiveId, setArchiveId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const archiveTarget = useMemo(
    () => banners.find((row) => row._id === archiveId) ?? null,
    [archiveId, banners],
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = draftToPayload(draft);
      if (panel?.kind === "edit") {
        return updateStoreBanner(panel.id, payload);
      }
      return createStoreBanner(payload);
    },
    onSuccess: async () => {
      setSaveError(null);
      setPanel(null);
      await queryClient.invalidateQueries({ queryKey: ["catalog", "banners"] });
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save"));
    },
  });

  const archiveMutation = useMutation({
    mutationFn: async (id: string) => archiveStoreBanner(id),
    onSuccess: async () => {
      setArchiveError(null);
      setArchiveId(null);
      await queryClient.invalidateQueries({ queryKey: ["catalog", "banners"] });
    },
    onError: (error) => {
      setArchiveError(
        getApiErrorMessage(error, "Could not archive this banner"),
      );
    },
  });

  const openAdd = useCallback(() => {
    setSaveError(null);
    setDraft(emptyDraft());
    setPanel({ kind: "add" });
  }, []);

  const openEdit = useCallback((banner: CatalogBanner) => {
    setSaveError(null);
    setDraft(draftFromBanner(banner));
    setPanel({ kind: "edit", id: banner._id });
  }, []);

  const askArchive = useCallback((id: string) => {
    setArchiveError(null);
    setArchiveId(id);
  }, []);

  const columns = useMemo<DataTableColumn<CatalogBanner>[]>(
    () => [
      {
        key: "picture",
        header: "Picture",
        width: "72px",
        cell: (row) => {
          const safeSrc = safeMediaSrc(row.image_url);
          return safeSrc ? (
            <img
              src={safeSrc}
              alt=""
              className="border-ggc-line bg-ggc-subtle rounded-ggc-lg size-12 border object-cover"
            />
          ) : (
            <span className="border-ggc-line bg-ggc-subtle rounded-ggc-lg block size-12 border" />
          );
        },
      },
      {
        key: "title",
        header: "Title",
        width: "minmax(0, 1.6fr)",
        cell: (row) => (
          <TextCell strong sub={row.subtitle?.trim() || undefined}>
            {row.title}
          </TextCell>
        ),
      },
      {
        key: "place",
        header: "Place",
        width: "120px",
        cell: (row) => placementLabel(row.placement),
      },
      {
        key: "opens",
        header: "Opens",
        width: "minmax(0, 1.2fr)",
        cell: (row) => {
          const opens = opensCell(row);
          return <TextCell sub={opens.secondary}>{opens.primary}</TextCell>;
        },
      },
      {
        key: "device",
        header: "Device",
        width: "110px",
        cell: (row) => deviceLabel(row.device),
      },
      {
        key: "priority",
        header: "Priority",
        width: "88px",
        cell: (row) => String(row.priority ?? "—"),
      },
      {
        key: "status",
        header: "Status",
        width: "160px",
        cell: (row) => (
          <StatusPill
            status={bannerStatusWord(row.status)}
            sub={bannerDateSub(row)}
          />
        ),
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
                aria-label={`Edit ${row.title}`}
                onClick={() => openEdit(row)}
              >
                Edit
              </Button>
              {row.status !== "archived" ? (
                <Button
                  type="button"
                  variant="textDanger"
                  size="sm"
                  aria-label={`Archive ${row.title}`}
                  onClick={() => askArchive(row._id)}
                >
                  Archive
                </Button>
              ) : null}
            </div>
          ) : null,
      },
    ],
    [askArchive, mayWrite, openEdit],
  );

  const countryReadOnlyNote =
    !canMutateGlobal && can("catalog:view")
      ? "Country teams cannot change worldwide store banners. You can still read the list."
      : null;

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Store banners"
        icon="image"
        tile="accent"
        subtitle="Put banners inside the GoGoCash store, choose where they show and what they open."
        sample
        actions={
          mayWrite ? (
            <Button
              variant="primary"
              size="header"
              onClick={openAdd}
              aria-label="Add a banner"
            >
              Add a banner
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
          label="Loading store banners"
        />
      ) : null}

      {listQ.isError ? (
        <StateBlock
          variant="error"
          what="store banners"
          reason={getApiErrorMessage(
            listQ.error,
            "The catalog banners request failed",
          )}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && banners.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No banners yet"
          text="Add a banner to place a picture in the store."
          action={
            mayWrite ? (
              <Button variant="primary" onClick={openAdd}>
                Add a banner
              </Button>
            ) : null
          }
        />
      ) : null}

      {!listQ.isLoading && !listQ.isError && banners.length > 0 ? (
        <DataTable
          title="Store banners"
          columns={columns}
          rows={banners}
          rowKey={(row) => row._id}
          selectedKey={panel?.kind === "edit" ? panel.id : null}
          density="list"
          minWidth={960}
          stacked={{
            title: (row) => `Banner ${row.title}`,
            // One title runs per place, device and language.
            tieBreak: bannerTieBreak,
            // The page has no h2: the cards sit straight under its h1.
            headingLevel: 2,
            status: "status",
            facts: ["place", "opens", "device", "priority"],
            action: "actions",
          }}
        />
      ) : null}

      <DetailPanelDock>
        <StoreBannersPanel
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
          pictureWaiting={false}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={archiveId !== null}
        title={
          archiveTarget
            ? `Archive ${archiveTarget.title}?`
            : "Archive this banner?"
        }
        consequence="Members stop seeing this banner. You can still find it in the list as Archived."
        confirmLabel={
          archiveTarget ? `Archive ${archiveTarget.title}` : "Archive banner"
        }
        tone="danger"
        busy={archiveMutation.isPending}
        error={archiveError}
        onCancel={() => {
          setArchiveId(null);
          setArchiveError(null);
        }}
        onConfirm={() => {
          if (archiveId) archiveMutation.mutate(archiveId);
        }}
      />
    </div>
  );
}
