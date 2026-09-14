"use client";
import { ADMIN_DATETIME_VALUE_FORMAT } from "@/lib/adminDateTimeFormat";
import DatePicker from "@/components/form/date-picker";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { AdminQueryError } from "@/components/common/AdminQueryError";
import Button from "@/components/ui/button/Button";
import { Modal } from "@/components/ui/modal";
import { usePermissions } from "@/hooks/usePermissions";
import {
  archiveLegalDocument,
  cancelScheduledLegalRevision,
  cloneLegalDraft,
  createLegalDocument,
  getLegalDocuments,
  publishLegalDraft,
  updateLegalDraft,
  type LegalNavigation,
  type LegalRevision,
} from "@/lib/api/legalApi";
import { formatDateTime } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import LegalMarkdownPreview from "./LegalMarkdownPreview";

const LIBRARY_KEY = ["admin", "legal-documents"] as const;
const MAX_MARKDOWN_LENGTH = 150 * 1024;

function validateMarkdownSnapshot(markdown: string, version: string): void {
  if (new TextEncoder().encode(markdown).length > MAX_MARKDOWN_LENGTH) {
    throw new Error("Bilingual Markdown must be 150 KB or smaller.");
  }
  if (
    !markdown.includes(`**Version:** ${version}`) ||
    !markdown.includes(`**เวอร์ชัน:** ${version}`)
  ) {
    throw new Error(
      "Markdown must include matching English and Thai version metadata.",
    );
  }
}

type EditableDraft = Pick<
  LegalRevision,
  "title" | "version" | "effectiveAt" | "markdown" | "navigation"
>;

type NewLegalDocument = {
  slug: string;
  title: string;
  version: string;
  effectiveAt: string;
  markdown: string;
  navigation: LegalNavigation;
};

const EMPTY_DOCUMENT: NewLegalDocument = {
  slug: "",
  title: "",
  version: "",
  effectiveAt: "",
  markdown: "",
  navigation: {
    profile: false,
    footer: false,
    labelEn: "",
    labelTh: "",
    order: 0,
  },
};

function editable(document: LegalRevision): EditableDraft {
  return {
    title: document.title,
    version: document.version,
    effectiveAt: document.effectiveAt,
    markdown: document.markdown,
    navigation: { ...document.navigation },
  };
}

function localDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function placementFor(document: LegalRevision): string[] {
  if (document.type === "terms_of_service")
    return ["/term-of-use", "/terms-of-service"];
  if (document.type === "privacy_notice") return ["/privacy-notice"];
  return [`/legal/${document.slug}`];
}

function StatusBadge({ status }: { status: LegalRevision["status"] }) {
  return (
    <span className="rounded-md bg-gray-100 px-2 py-1 text-xs font-medium text-gray-700 uppercase dark:bg-gray-800 dark:text-gray-200">
      {status}
    </span>
  );
}

export default function LegalManagement() {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayMutateGlobal = canMutateGlobal ?? true;
  const canManage = can("legal:manage") && mayMutateGlobal;
  const canPublish = can("legal:publish") && mayMutateGlobal;
  const [selectedSlug, setSelectedSlug] = useState("");
  const [selectedRevisionId, setSelectedRevisionId] = useState("");
  const [isEditing, setIsEditing] = useState(false);
  const [draftOverride, setDraftOverride] = useState<EditableDraft | null>(
    null,
  );
  const [actionError, setActionError] = useState("");
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [createRevisionOpen, setCreateRevisionOpen] = useState(false);
  const [createDocumentOpen, setCreateDocumentOpen] = useState(false);
  const [newDocument, setNewDocument] =
    useState<NewLegalDocument>(EMPTY_DOCUMENT);
  const [createDocumentError, setCreateDocumentError] = useState("");
  const [nextVersion, setNextVersion] = useState("");
  const [nextEffectiveAt, setNextEffectiveAt] = useState("");
  const [lifecycleAction, setLifecycleAction] = useState<
    "cancel" | "archive" | null
  >(null);
  const [lifecycleReason, setLifecycleReason] = useState("");

  const libraryQuery = useQuery({
    queryKey: LIBRARY_KEY,
    queryFn: getLegalDocuments,
  });
  const library = useMemo(() => {
    const preferred = new Map<string, LegalRevision>();
    const priority: Record<LegalRevision["status"], number> = {
      draft: 4,
      scheduled: 3,
      published: 2,
      cancelled: 1,
    };
    for (const item of libraryQuery.data ?? []) {
      const current = preferred.get(item.slug);
      if (
        !current ||
        priority[item.status] > priority[current.status] ||
        (priority[item.status] === priority[current.status] &&
          item.revision > current.revision)
      ) {
        preferred.set(item.slug, item);
      }
    }
    return [...preferred.values()];
  }, [libraryQuery.data]);
  const activeSlug = selectedSlug || library[0]?.slug || "";
  const history = (libraryQuery.data ?? []).filter(
    (item) => item.slug === activeSlug,
  );
  const document =
    history.find((item) => item.id === selectedRevisionId) ??
    library.find((item) => item.slug === activeSlug);
  const snapshot = useMemo(
    () => (document ? editable(document) : null),
    [document],
  );
  const draft = draftOverride ?? snapshot;

  const dirty = useMemo(
    () =>
      Boolean(
        draftOverride &&
        snapshot &&
        JSON.stringify(draftOverride) !== JSON.stringify(snapshot),
      ),
    [draftOverride, snapshot],
  );
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
  };
  const createDocumentMutation = useMutation({
    mutationFn: () => {
      const slug = newDocument.slug.trim().toLowerCase();
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        throw new Error(
          "Public slug must contain lowercase letters, numbers, and single hyphens only.",
        );
      }
      if (
        !newDocument.title.trim() ||
        !newDocument.version.trim() ||
        !newDocument.effectiveAt ||
        !newDocument.markdown.trim()
      ) {
        throw new Error(
          "Title, version, effective time, and bilingual Markdown are required.",
        );
      }
      if (
        !newDocument.navigation.labelEn.trim() ||
        !newDocument.navigation.labelTh.trim()
      ) {
        throw new Error("English and Thai navigation labels are required.");
      }
      validateMarkdownSnapshot(
        newDocument.markdown,
        newDocument.version.trim(),
      );
      return createLegalDocument({
        ...newDocument,
        slug,
        type: "general",
        title: newDocument.title.trim(),
        version: newDocument.version.trim(),
        effectiveAt: new Date(newDocument.effectiveAt).toISOString(),
        markdown: newDocument.markdown,
      });
    },
    onSuccess: async (created) => {
      setCreateDocumentOpen(false);
      setCreateDocumentError("");
      setNewDocument(EMPTY_DOCUMENT);
      setSelectedRevisionId(created.id);
      setSelectedSlug(created.slug);
      toast.success("Legal document draft created.");
      await refresh();
    },
    onError: (error) =>
      setCreateDocumentError(
        getApiErrorMessage(error, "Could not create the legal document."),
      ),
  });
  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!document || !draft) throw new Error("No legal draft selected.");
      if (
        !draft.title.trim() ||
        !draft.version.trim() ||
        !draft.markdown.trim()
      ) {
        throw new Error("Title, version, and bilingual Markdown are required.");
      }
      validateMarkdownSnapshot(draft.markdown, draft.version.trim());
      return updateLegalDraft(document.slug, document.id, {
        ...draft,
        effectiveAt: new Date(draft.effectiveAt).toISOString(),
        expectedRevision: document.revision,
      });
    },
    onSuccess: async () => {
      setDraftOverride(null);
      setIsEditing(false);
      setActionError("");
      toast.success("Legal revision saved.");
      await refresh();
    },
    onError: (error) =>
      setActionError(
        getApiErrorMessage(error, "Could not save the legal revision."),
      ),
  });
  const cloneMutation = useMutation({
    mutationFn: () =>
      cloneLegalDraft(activeSlug, {
        version: nextVersion.trim(),
        effectiveAt: new Date(nextEffectiveAt).toISOString(),
      }),
    onSuccess: async () => {
      setCreateRevisionOpen(false);
      toast.success("New draft revision created.");
      await refresh();
    },
    onError: (error) => setActionError(getApiErrorMessage(error)),
  });
  const publishMutation = useMutation({
    mutationFn: async () => {
      if (!document) throw new Error("No legal draft selected.");
      return publishLegalDraft(document.slug, document.id, {
        expectedRevision: document.revision,
        requestKey: `legal-publish-${document.slug}-${document.id}-${document.revision}`,
      });
    },
    onSuccess: async () => {
      setConfirmPublish(false);
      setActionError("");
      toast.success("Legal revision publication accepted.");
      await refresh();
    },
    onError: (error) => {
      setConfirmPublish(false);
      setActionError(getApiErrorMessage(error));
    },
  });
  const cancelScheduleMutation = useMutation({
    mutationFn: () => {
      if (!document) throw new Error("No scheduled legal revision selected.");
      return cancelScheduledLegalRevision(document.slug, document.version, {
        expectedRevision: document.revision,
        reason: lifecycleReason.trim(),
      });
    },
    onSuccess: async () => {
      setLifecycleAction(null);
      setLifecycleReason("");
      await refresh();
    },
    onError: (error) => setActionError(getApiErrorMessage(error)),
  });
  const archiveMutation = useMutation({
    mutationFn: () => {
      if (!document) throw new Error("No legal document selected.");
      return archiveLegalDocument(document.slug, {
        expectedRevision: document.documentRevision,
        reason: lifecycleReason.trim(),
      });
    },
    onSuccess: async () => {
      setLifecycleAction(null);
      setLifecycleReason("");
      await refresh();
    },
    onError: (error) => setActionError(getApiErrorMessage(error)),
  });

  if (libraryQuery.isLoading)
    return <p className="text-sm text-gray-500">Loading legal documents…</p>;
  if (libraryQuery.isError) {
    return (
      <AdminQueryError
        message={getApiErrorMessage(libraryQuery.error)}
        onRetry={() => libraryQuery.refetch()}
      />
    );
  }
  const updateNav = (patch: Partial<LegalNavigation>) => {
    if (!draft) return;
    setDraftOverride({
      ...draft,
      navigation: { ...draft.navigation, ...patch },
    });
  };

  return (
    <div className="grid min-w-0 gap-6 xl:grid-cols-[280px_minmax(0,1fr)]">
      <aside className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
        <h2 className="font-semibold text-gray-900 dark:text-white">
          Document library
        </h2>
        <p className="mt-1 text-xs text-gray-500">
          Fixture data is used only when Admin runs in mock mode.
        </p>
        {canManage ? (
          <Button
            className="mt-4 w-full"
            size="sm"
            onClick={() => {
              setCreateDocumentError("");
              setCreateDocumentOpen(true);
            }}
          >
            Create legal document
          </Button>
        ) : null}
        <div className="mt-4 space-y-2">
          {library.map((item) => (
            <button
              className={`w-full rounded-lg border p-3 text-left text-sm ${activeSlug === item.slug ? "border-brand-500 bg-brand-50 dark:bg-brand-500/10" : "border-gray-200 dark:border-gray-800"}`}
              key={item.slug}
              onClick={() => {
                if (dirty && !window.confirm("Discard unsaved legal changes?"))
                  return;
                setIsEditing(false);
                setDraftOverride(null);
                setSelectedRevisionId("");
                setSelectedSlug(item.slug);
              }}
              type="button"
            >
              <span className="block font-medium">{item.title}</span>
              <span className="mt-1 block text-xs text-gray-500">
                v{item.version}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <section className="min-w-0 space-y-6">
        {!document || !draft ? (
          <div className="rounded-2xl border border-gray-200 bg-white p-6 text-sm text-gray-500 dark:border-gray-800 dark:bg-gray-900">
            No legal documents yet. Create the first general legal document to
            start the library.
          </div>
        ) : (
          <>
            <div className="rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-gray-900">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-xl font-semibold">{document.title}</h2>
                    <StatusBadge status={document.status} />
                  </div>
                  <p className="mt-1 text-sm text-gray-500">
                    Revision {document.revision} · Updated{" "}
                    {formatDateTime(document.updatedAt)} by {document.updatedBy}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {canManage && document.status === "draft" && !isEditing ? (
                    <Button size="sm" onClick={() => setIsEditing(true)}>
                      Edit draft
                    </Button>
                  ) : null}
                  {canManage && document.status !== "draft" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={cloneMutation.isPending}
                      onClick={() => {
                        setNextVersion("");
                        setNextEffectiveAt(localDateTime(document.effectiveAt));
                        setCreateRevisionOpen(true);
                      }}
                    >
                      Create revision
                    </Button>
                  ) : null}
                  {canPublish && document.status === "draft" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={dirty}
                      onClick={() => setConfirmPublish(true)}
                    >
                      Publish revision
                    </Button>
                  ) : null}
                  {canPublish && document.status === "scheduled" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={cancelScheduleMutation.isPending}
                      onClick={() => setLifecycleAction("cancel")}
                    >
                      Cancel schedule
                    </Button>
                  ) : null}
                  {canPublish &&
                  document.type === "general" &&
                  document.status !== "cancelled" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={archiveMutation.isPending}
                      onClick={() => setLifecycleAction("archive")}
                    >
                      Archive document
                    </Button>
                  ) : null}
                </div>
              </div>
              {actionError ? (
                <p
                  aria-label={actionError}
                  className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/30 dark:text-red-300"
                  role="alert"
                >
                  {actionError}
                </p>
              ) : null}
              {dirty ? (
                <p className="mt-3 text-sm font-medium text-amber-700 dark:text-amber-300">
                  Unsaved changes
                </p>
              ) : null}

              <div className="mt-5 grid gap-4 md:grid-cols-2">
                <label className="text-sm font-medium">
                  Title
                  <input
                    className="mt-1 w-full rounded-lg border p-2.5 dark:border-gray-700 dark:bg-gray-950"
                    disabled={!isEditing}
                    value={draft.title}
                    onChange={(e) =>
                      setDraftOverride({ ...draft, title: e.target.value })
                    }
                  />
                </label>
                <label className="text-sm font-medium">
                  Version
                  <input
                    className="mt-1 w-full rounded-lg border p-2.5 dark:border-gray-700 dark:bg-gray-950"
                    disabled={!isEditing}
                    value={draft.version}
                    onChange={(e) =>
                      setDraftOverride({ ...draft, version: e.target.value })
                    }
                  />
                </label>
                <label className="text-sm font-medium">
                  Effective date and time
                  <DatePicker
                    id="legal-draft-effective-at"
                    ariaLabel="Effective date and time"
                    className={
                      "text-head-sm mt-1 h-11 w-full rounded-lg border border-gray-300 px-3 text-gray-800 lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                    }
                    disabled={!isEditing}
                    enableTime
                    dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
                    value={localDateTime(draft.effectiveAt)}
                    onValueChange={(next) =>
                      setDraftOverride({ ...draft, effectiveAt: next })
                    }
                  />
                </label>
                <div className="text-sm">
                  <span className="font-medium">Customer placement</span>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {placementFor(document).map((path) => (
                      <code
                        className="rounded bg-gray-100 px-2 py-1 dark:bg-gray-800"
                        key={path}
                      >
                        {path}
                      </code>
                    ))}
                  </div>
                </div>
              </div>

              <fieldset
                className="mt-5 rounded-xl border border-gray-200 p-4 dark:border-gray-800"
                disabled={!isEditing}
              >
                <legend className="px-1 text-sm font-semibold">
                  Navigation metadata
                </legend>
                <div className="grid gap-4 md:grid-cols-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      checked={draft.navigation.profile}
                      onChange={(e) => updateNav({ profile: e.target.checked })}
                      type="checkbox"
                    />
                    Profile navigation
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      checked={draft.navigation.footer}
                      onChange={(e) => updateNav({ footer: e.target.checked })}
                      type="checkbox"
                    />
                    Footer navigation
                  </label>
                  <label className="text-sm">
                    English label
                    <input
                      className="mt-1 w-full rounded-lg border p-2"
                      value={draft.navigation.labelEn}
                      onChange={(e) => updateNav({ labelEn: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    Thai label
                    <input
                      className="mt-1 w-full rounded-lg border p-2"
                      value={draft.navigation.labelTh}
                      onChange={(e) => updateNav({ labelTh: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    Order
                    <input
                      className="mt-1 w-full rounded-lg border p-2"
                      min={0}
                      type="number"
                      value={draft.navigation.order}
                      onChange={(e) =>
                        updateNav({ order: Number(e.target.value) })
                      }
                    />
                  </label>
                </div>
              </fieldset>

              <div className="mt-5 grid min-w-0 gap-5 lg:grid-cols-2">
                <label className="min-w-0 text-sm font-medium">
                  Bilingual Markdown
                  <textarea
                    aria-label="Bilingual Markdown"
                    className="mt-1 min-h-[520px] w-full resize-y rounded-xl border p-4 font-mono text-sm dark:border-gray-700 dark:bg-gray-950"
                    disabled={!isEditing}
                    maxLength={MAX_MARKDOWN_LENGTH}
                    value={draft.markdown}
                    onChange={(e) =>
                      setDraftOverride({ ...draft, markdown: e.target.value })
                    }
                  />
                  <span className="mt-1 block text-xs text-gray-500">
                    {new TextEncoder()
                      .encode(draft.markdown)
                      .length.toLocaleString()}{" "}
                    / {MAX_MARKDOWN_LENGTH.toLocaleString()} UTF-8 bytes.
                    English and Thai stay in one canonical body with matching
                    version metadata.
                  </span>
                </label>
                <div className="min-w-0">
                  <h3 className="text-sm font-medium">
                    Supported-subset preview
                  </h3>
                  <div className="mt-1 min-h-[520px] overflow-auto rounded-xl border border-gray-200 p-4 dark:border-gray-700">
                    <LegalMarkdownPreview markdown={draft.markdown} />
                  </div>
                </div>
              </div>
              {isEditing ? (
                <div className="mt-5 flex justify-end gap-2">
                  <Button
                    variant="outline"
                    onClick={() => {
                      setDraftOverride(null);
                      setIsEditing(false);
                      setActionError("");
                    }}
                  >
                    Cancel editing
                  </Button>
                  <Button
                    disabled={!dirty || saveMutation.isPending}
                    onClick={() => saveMutation.mutate()}
                  >
                    Save revision
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-gray-900">
              <h2 className="font-semibold">Revision history</h2>
              {history.length ? (
                <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-800">
                  {history.map((item) => (
                    <li
                      className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                      key={item.id}
                    >
                      <span>
                        v{item.version} · revision {item.revision}
                      </span>
                      <span className="flex items-center gap-2">
                        <StatusBadge status={item.status} />
                        {formatDateTime(item.effectiveAt)}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            if (
                              dirty &&
                              !window.confirm("Discard unsaved legal changes?")
                            )
                              return;
                            setIsEditing(false);
                            setDraftOverride(null);
                            setSelectedRevisionId(item.id);
                          }}
                        >
                          View
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-gray-500">
                  No revision history returned.
                </p>
              )}
            </div>
          </>
        )}
      </section>

      <Modal
        isOpen={createDocumentOpen}
        onClose={() => setCreateDocumentOpen(false)}
        showCloseButton={false}
      >
        <div className="max-h-[85vh] overflow-y-auto p-6">
          <h2 className="text-lg font-semibold">Create legal document</h2>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            This creates an unpublished general-document draft. Its public URL
            will be <code>/legal/:slug</code>; publication remains a separate
            superadmin action.
          </p>
          {createDocumentError ? (
            <p
              className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/30 dark:text-red-300"
              role="alert"
            >
              {createDocumentError}
            </p>
          ) : null}
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-medium">
              Public slug
              <input
                aria-label="Public slug"
                className="mt-1 w-full rounded-lg border p-2.5 dark:border-gray-700 dark:bg-gray-950"
                placeholder="cookie-notice"
                value={newDocument.slug}
                onChange={(event) =>
                  setNewDocument({ ...newDocument, slug: event.target.value })
                }
              />
            </label>
            <label className="text-sm font-medium">
              Document title
              <input
                aria-label="Document title"
                className="mt-1 w-full rounded-lg border p-2.5 dark:border-gray-700 dark:bg-gray-950"
                value={newDocument.title}
                onChange={(event) =>
                  setNewDocument({ ...newDocument, title: event.target.value })
                }
              />
            </label>
            <label className="text-sm font-medium">
              Initial version
              <input
                aria-label="Initial version"
                className="mt-1 w-full rounded-lg border p-2.5 dark:border-gray-700 dark:bg-gray-950"
                placeholder="1.0"
                value={newDocument.version}
                onChange={(event) =>
                  setNewDocument({
                    ...newDocument,
                    version: event.target.value,
                  })
                }
              />
            </label>
            <label className="text-sm font-medium">
              Initial effective date and time
              <DatePicker
                id="legal-new-document-effective-at"
                ariaLabel="Initial effective date and time"
                className={
                  "text-head-sm mt-1 h-11 w-full rounded-lg border border-gray-300 px-3 text-gray-800 lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                }
                enableTime
                dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
                value={newDocument.effectiveAt}
                onValueChange={(next) =>
                  setNewDocument({ ...newDocument, effectiveAt: next })
                }
              />
            </label>
            <label className="text-sm font-medium">
              Initial English label
              <input
                aria-label="Initial English label"
                className="mt-1 w-full rounded-lg border p-2.5 dark:border-gray-700 dark:bg-gray-950"
                value={newDocument.navigation.labelEn}
                onChange={(event) =>
                  setNewDocument({
                    ...newDocument,
                    navigation: {
                      ...newDocument.navigation,
                      labelEn: event.target.value,
                    },
                  })
                }
              />
            </label>
            <label className="text-sm font-medium">
              Initial Thai label
              <input
                aria-label="Initial Thai label"
                className="mt-1 w-full rounded-lg border p-2.5 dark:border-gray-700 dark:bg-gray-950"
                value={newDocument.navigation.labelTh}
                onChange={(event) =>
                  setNewDocument({
                    ...newDocument,
                    navigation: {
                      ...newDocument.navigation,
                      labelTh: event.target.value,
                    },
                  })
                }
              />
            </label>
          </div>
          <fieldset className="mt-4 flex flex-wrap gap-4 text-sm">
            <legend className="mb-2 font-medium">Initial navigation</legend>
            <label className="flex items-center gap-2">
              <input
                checked={newDocument.navigation.profile}
                type="checkbox"
                onChange={(event) =>
                  setNewDocument({
                    ...newDocument,
                    navigation: {
                      ...newDocument.navigation,
                      profile: event.target.checked,
                    },
                  })
                }
              />
              Profile navigation
            </label>
            <label className="flex items-center gap-2">
              <input
                checked={newDocument.navigation.footer}
                type="checkbox"
                onChange={(event) =>
                  setNewDocument({
                    ...newDocument,
                    navigation: {
                      ...newDocument.navigation,
                      footer: event.target.checked,
                    },
                  })
                }
              />
              Footer navigation
            </label>
          </fieldset>
          <label className="mt-4 block text-sm font-medium">
            Initial bilingual Markdown
            <textarea
              aria-label="Initial bilingual Markdown"
              className="mt-1 min-h-64 w-full rounded-lg border p-3 font-mono dark:border-gray-700 dark:bg-gray-950"
              maxLength={MAX_MARKDOWN_LENGTH}
              value={newDocument.markdown}
              onChange={(event) =>
                setNewDocument({
                  ...newDocument,
                  markdown: event.target.value,
                })
              }
            />
            <span className="mt-1 block text-xs text-gray-500">
              Include <code>**Version:** {newDocument.version || "1.0"}</code>{" "}
              and <code>**เวอร์ชัน:** {newDocument.version || "1.0"}</code> in
              the canonical bilingual body.
            </span>
          </label>
          <div className="mt-6 flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => setCreateDocumentOpen(false)}
            >
              Keep library
            </Button>
            <Button
              disabled={createDocumentMutation.isPending}
              onClick={() => createDocumentMutation.mutate()}
            >
              Create draft
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={confirmPublish}
        onClose={() => setConfirmPublish(false)}
        showCloseButton={false}
      >
        <div aria-label="Confirm publication" className="p-6">
          <h2 className="text-lg font-semibold">Confirm publication</h2>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            The API publishes immediately when the effective date has arrived,
            or schedules the revision for a future effective date. Published
            revisions are immutable.
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmPublish(false)}>
              Keep draft
            </Button>
            <Button
              disabled={publishMutation.isPending}
              onClick={() => publishMutation.mutate()}
            >
              Confirm publish
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={createRevisionOpen}
        onClose={() => setCreateRevisionOpen(false)}
        showCloseButton={false}
      >
        <div className="p-6">
          <h2 className="text-lg font-semibold">Create draft revision</h2>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            The API clones the latest published version. Choose a unique version
            and its effective time.
          </p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-medium">
              Version
              <input
                className="mt-1 w-full rounded-lg border p-2.5 dark:border-gray-700 dark:bg-gray-950"
                value={nextVersion}
                onChange={(event) => setNextVersion(event.target.value)}
              />
            </label>
            <label className="text-sm font-medium">
              Effective date and time
              <DatePicker
                id="legal-next-version-effective-at"
                ariaLabel="Effective date and time"
                className={
                  "text-head-sm mt-1 h-11 w-full rounded-lg border border-gray-300 px-3 text-gray-800 lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                }
                enableTime
                dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
                value={nextEffectiveAt}
                onValueChange={setNextEffectiveAt}
              />
            </label>
          </div>
          <div className="mt-6 flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => setCreateRevisionOpen(false)}
            >
              Cancel
            </Button>
            <Button
              disabled={
                !nextVersion.trim() ||
                !nextEffectiveAt ||
                cloneMutation.isPending
              }
              onClick={() => cloneMutation.mutate()}
            >
              Create revision
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={lifecycleAction !== null}
        onClose={() => setLifecycleAction(null)}
        showCloseButton={false}
      >
        <div className="p-6">
          <h2 className="text-lg font-semibold">
            {lifecycleAction === "cancel"
              ? "Cancel scheduled version"
              : "Archive legal document"}
          </h2>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            This high-trust action is audit logged. Record the legal or
            operational reason.
          </p>
          <label className="mt-5 block text-sm font-medium">
            Reason
            <textarea
              className="mt-1 min-h-28 w-full rounded-lg border p-3 dark:border-gray-700 dark:bg-gray-950"
              maxLength={500}
              value={lifecycleReason}
              onChange={(event) => setLifecycleReason(event.target.value)}
            />
          </label>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setLifecycleAction(null)}>
              Keep document
            </Button>
            <Button
              disabled={
                !lifecycleReason.trim() ||
                cancelScheduleMutation.isPending ||
                archiveMutation.isPending
              }
              onClick={() => {
                if (lifecycleAction === "cancel") {
                  cancelScheduleMutation.mutate();
                } else {
                  archiveMutation.mutate();
                }
              }}
            >
              Confirm action
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
