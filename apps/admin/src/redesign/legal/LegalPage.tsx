"use client";

import type { AdminV2LegalDocumentsResponse } from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getLegalLibrary } from "@/lib/api/adminV2SettingsInboxStoreApi";
import {
  archiveLegalDocument,
  cancelScheduledLegalRevision,
  publishLegalDraft,
  updateLegalDraft,
} from "@/lib/api/legalApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import IdCopy from "../ui/IdCopy";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import LegalDocumentPanel, {
  draftFromRevision,
  type WriteDraft,
} from "./LegalDocumentPanel";
import {
  LEGAL_REASON_MAX,
  buildListRows,
  findDocument,
  findRevision,
  revisionsForSlug,
  type LegalListRow,
} from "./legalModel";
import PageContainer from "../ui/PageContainer";

const LEGAL_LIBRARY_KEY = ["admin", "legal-documents"] as const;

const EMPTY_LIBRARY: AdminV2LegalDocumentsResponse = {
  documents: [],
  revisions: [],
};

/**
 * Legal (redesign tab 73, #4265). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=legal
 * on `/legal`.
 *
 * Boards: 1A list, 1B document opened, 1C write a version, 1D publish,
 * 1E cancel schedule, 1F archive, 1G could not save. Publish / cancel /
 * archive are Super Admin only (`legal:publish`). Country comes from the
 * library's `market` field (#4694); #4370 data migration is out of scope.
 */
export default function LegalPage() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal, apiRole } = usePermissions();
  const mayGlobal = canMutateGlobal ?? true;
  const canManage = can("legal:manage") && mayGlobal;
  const canPublish = can("legal:publish") && mayGlobal;
  // Super Admin publish gate also matches apiRole for tests that stub permissions.
  const isSuperAdmin =
    apiRole === "superadmin" || apiRole === "super_admin" || canPublish;

  const libraryQuery = useQuery({
    queryKey: LEGAL_LIBRARY_KEY,
    queryFn: getLegalLibrary,
    retry: false,
  });

  const library = libraryQuery.data ?? EMPTY_LIBRARY;
  const rows = useMemo(() => buildListRows(library), [library]);

  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const [revisionId, setRevisionId] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState<WriteDraft | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);

  const openDocument = openSlug ? findDocument(library, openSlug) : null;
  const history = openSlug ? revisionsForSlug(library.revisions, openSlug) : [];
  const openRevision = revisionId
    ? findRevision(library, revisionId)
    : (history[0] ?? null);

  const columns: readonly DataTableColumn<LegalListRow>[] = [
    {
      key: "document",
      header: "Document",
      width: "minmax(180px, 1.4fr)",
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ggc-body text-ggc-ink font-medium">
            {row.title}
          </span>
          <IdCopy id={row.href} copyLabel={`Copy ${row.href}`} />
        </div>
      ),
    },
    {
      key: "where",
      header: "Where members see it",
      width: "minmax(120px, 0.9fr)",
      cell: (row) => <TextCell>{row.where}</TextCell>,
    },
    {
      key: "version",
      header: "Version",
      width: "minmax(72px, 0.5fr)",
      cell: (row) => <TextCell>{row.version}</TextCell>,
    },
    {
      key: "start",
      header: "Start",
      width: "minmax(120px, 0.8fr)",
      cell: (row) => <DateTimeCell value={row.effectiveAt} />,
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(100px, 0.6fr)",
      cell: (row) => (
        <StatusPill
          label={row.status}
          tone={
            row.status === "Live"
              ? "positive"
              : row.status === "Starts later"
                ? "warning"
                : row.status === "Draft"
                  ? "info"
                  : "neutral"
          }
        />
      ),
    },
    {
      key: "country",
      header: "Country",
      width: "minmax(110px, 0.7fr)",
      cell: (row) => <TextCell>{row.country}</TextCell>,
    },
    {
      key: "open",
      // Named for screen readers only: a header cell with no name reads as
      // an unnamed column (#5705 review round 1, L3).
      header: "Open",
      hideHeader: true,
      width: "88px",
      cell: (row) => (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setOpenSlug(row.slug);
            setRevisionId(row.revisionId);
            setWriting(false);
            setDraft(null);
            setSaveError(null);
          }}
        >
          Open
        </Button>
      ),
    },
  ];

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!openRevision || !draft) throw new Error("No draft selected.");
      return updateLegalDraft(openRevision.slug, openRevision.id, {
        title: draft.title.trim(),
        version: draft.version.trim(),
        effectiveAt: new Date(draft.effectiveAt).toISOString(),
        markdown: draft.markdown,
        navigation: {
          profile: draft.profile,
          footer: draft.footer,
          labelEn: draft.labelEn.trim(),
          labelTh: draft.labelTh.trim(),
          order: draft.order,
        },
        expectedRevision: openRevision.revision,
      });
    },
    onSuccess: async () => {
      setSaveError(null);
      setWriting(false);
      setDraft(null);
      await queryClient.invalidateQueries({ queryKey: LEGAL_LIBRARY_KEY });
    },
    onError: (error) => {
      setSaveError(
        getApiErrorMessage(error, "Could not save the legal revision."),
      );
    },
  });

  const publishMutation = useMutation({
    mutationFn: async () => {
      if (!openRevision) throw new Error("No draft selected.");
      return publishLegalDraft(openRevision.slug, openRevision.id, {
        expectedRevision: openRevision.revision,
        requestKey: `legal-publish-${openRevision.slug}-${openRevision.id}-${openRevision.revision}`,
      });
    },
    onSuccess: async () => {
      setConfirmPublish(false);
      setLifecycleError(null);
      setWriting(false);
      setDraft(null);
      await queryClient.invalidateQueries({ queryKey: LEGAL_LIBRARY_KEY });
    },
    onError: (error) => {
      setLifecycleError(getApiErrorMessage(error, "Could not publish."));
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (reason: string) => {
      if (!openRevision) throw new Error("No scheduled revision selected.");
      return cancelScheduledLegalRevision(
        openRevision.slug,
        openRevision.version,
        {
          expectedRevision: openRevision.revision,
          reason: reason.slice(0, LEGAL_REASON_MAX),
        },
      );
    },
    onSuccess: async () => {
      setConfirmCancel(false);
      setLifecycleError(null);
      await queryClient.invalidateQueries({ queryKey: LEGAL_LIBRARY_KEY });
    },
    onError: (error) => {
      setLifecycleError(
        getApiErrorMessage(error, "Could not cancel the schedule."),
      );
    },
  });

  const archiveMutation = useMutation({
    mutationFn: async (reason: string) => {
      if (!openDocument) throw new Error("No document selected.");
      return archiveLegalDocument(openDocument.slug, {
        expectedRevision: openDocument.revision,
        reason: reason.slice(0, LEGAL_REASON_MAX),
      });
    },
    onSuccess: async () => {
      setConfirmArchive(false);
      setLifecycleError(null);
      setOpenSlug(null);
      setRevisionId(null);
      await queryClient.invalidateQueries({ queryKey: LEGAL_LIBRARY_KEY });
    },
    onError: (error) => {
      setLifecycleError(
        getApiErrorMessage(error, "Could not archive the document."),
      );
    },
  });

  let body;
  if (libraryQuery.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading legal documents"
      />
    );
  } else if (libraryQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="legal documents"
        reason={getApiErrorMessage(
          libraryQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void libraryQuery.refetch()}
      />
    );
  } else if (rows.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No legal documents yet"
        text="Add a document from the classic flow, or wait for Create on this page."
      />
    );
  } else {
    body = (
      <DataTable
        title="Legal documents"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.slug}
        // The 1000px least width it always had, until this page gets its own
        // fit pass (#5707 review round 1, L2).
        minWidth={1000}
        density="list"
        stacked={{
          title: (row) => row.title,
          status: "status",
          facts: ["where", "version", "start", "country"],
          action: "open",
          // The page's h1 is the only heading above the list.
          headingLevel: 2,
        }}
      />
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Legal"
        icon="doc"
        subtitle="Keep the legal documents members read up to date in Thai and English, and publish a new version on the right day."
        actions={
          canManage ? (
            <StateBlock variant="waiting">
              <Button variant="secondary">Add a document</Button>
            </StateBlock>
          ) : undefined
        }
      />

      {canManage && !isSuperAdmin ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          You can draft. Publish, cancel and archive need a Super Admin.
        </p>
      ) : null}

      {body}

      <DetailPanelDock>
        <LegalDocumentPanel
          open={openSlug !== null}
          document={openDocument}
          revision={openRevision}
          history={history}
          writing={writing}
          draft={draft}
          canManage={canManage}
          canPublish={isSuperAdmin}
          saveError={saveError}
          saving={saveMutation.isPending}
          onClose={() => {
            setOpenSlug(null);
            setRevisionId(null);
            setWriting(false);
            setDraft(null);
            setSaveError(null);
          }}
          onStartWrite={() => {
            if (!openRevision) return;
            setDraft(draftFromRevision(openRevision));
            setWriting(true);
            setSaveError(null);
          }}
          onDraftChange={setDraft}
          onSaveDraft={() => void saveMutation.mutate()}
          onAskPublish={() => {
            setLifecycleError(null);
            setConfirmPublish(true);
          }}
          onAskCancel={() => {
            setLifecycleError(null);
            setConfirmCancel(true);
          }}
          onAskArchive={() => {
            setLifecycleError(null);
            setConfirmArchive(true);
          }}
          onSelectRevision={(id) => {
            setRevisionId(id);
            setWriting(false);
            setDraft(null);
            setSaveError(null);
          }}
        />
      </DetailPanelDock>

      <ConfirmDialog
        open={confirmPublish}
        title="Publish this version?"
        consequence={
          openRevision
            ? `It goes live on ${formatDateTimeLine(openRevision.effectiveAt)}. Published versions never change.`
            : "It goes live on the start date. Published versions never change."
        }
        confirmLabel="Publish version"
        busy={publishMutation.isPending}
        error={lifecycleError}
        onConfirm={() => void publishMutation.mutate()}
        onCancel={() => {
          setConfirmPublish(false);
          setLifecycleError(null);
        }}
      />

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this scheduled version?"
        consequence="Members will not see this version on the start date."
        confirmLabel="Cancel schedule"
        tone="danger"
        reason={{ required: true, label: "Reason" }}
        busy={cancelMutation.isPending}
        error={lifecycleError}
        onConfirm={(reason) => void cancelMutation.mutate(reason)}
        onCancel={() => {
          setConfirmCancel(false);
          setLifecycleError(null);
        }}
      />

      <ConfirmDialog
        open={confirmArchive}
        title="Archive this document?"
        consequence="Members stop seeing it in the app. Required documents cannot be archived."
        confirmLabel="Archive document"
        tone="danger"
        reason={{ required: true, label: "Reason" }}
        busy={archiveMutation.isPending}
        error={lifecycleError}
        onConfirm={(reason) => void archiveMutation.mutate(reason)}
        onCancel={() => {
          setConfirmArchive(false);
          setLifecycleError(null);
        }}
      />
    </PageContainer>
  );
}
