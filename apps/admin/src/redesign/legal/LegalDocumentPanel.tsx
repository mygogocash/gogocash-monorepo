"use client";

import type {
  AdminV2LegalDocumentDefinition,
  AdminV2LegalRevision,
} from "@gogocash/contracts";

import { formatDateTimeLine } from "../format";
import Button, { ButtonLink } from "../ui/Button";
import BilingualFields from "../ui/BilingualFields";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import StatusPill from "../ui/StatusPill";
import {
  documentCountryLabel,
  documentHref,
  listStatusWord,
  publisherLabel,
  whereMembersSeeIt,
} from "./legalModel";

export type WriteDraft = {
  title: string;
  version: string;
  effectiveAt: string;
  markdown: string;
  labelEn: string;
  labelTh: string;
  profile: boolean;
  footer: boolean;
  order: number;
};

type Props = {
  open: boolean;
  document: AdminV2LegalDocumentDefinition | null;
  revision: AdminV2LegalRevision | null;
  history: readonly AdminV2LegalRevision[];
  writing: boolean;
  draft: WriteDraft | null;
  canManage: boolean;
  canPublish: boolean;
  saveError: string | null;
  saving: boolean;
  onClose: () => void;
  onStartWrite: () => void;
  onDraftChange: (next: WriteDraft) => void;
  onSaveDraft: () => void;
  onAskPublish: () => void;
  onAskCancel: () => void;
  onAskArchive: () => void;
  onSelectRevision: (id: string) => void;
};

/**
 * Side panel for a legal document (boards 1B / 1C). Roomy 440px. Write mode
 * keeps Thai and English menu labels side by side; body Markdown stays one
 * bilingual field the server already stores.
 */
export default function LegalDocumentPanel({
  open,
  document,
  revision,
  history,
  writing,
  draft,
  canManage,
  canPublish,
  saveError,
  saving,
  onClose,
  onStartWrite,
  onDraftChange,
  onSaveDraft,
  onAskPublish,
  onAskCancel,
  onAskArchive,
  onSelectRevision,
}: Props) {
  const title = revision?.title ?? document?.slug ?? "Legal document";
  const status = revision ? listStatusWord(revision.status) : undefined;

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      recordId={revision?.id ?? document?.slug}
      closeLabel="Close document"
      onClose={onClose}
      status={
        status ? (
          <StatusPill
            label={status}
            tone={
              status === "Live"
                ? "positive"
                : status === "Starts later"
                  ? "warning"
                  : status === "Draft"
                    ? "info"
                    : "neutral"
            }
          />
        ) : undefined
      }
      meta={
        document ? (
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {documentCountryLabel(document.market)}
            {revision ? ` · ${documentHref(revision.type, document.slug)}` : ""}
          </p>
        ) : null
      }
      footer={
        writing && draft && canManage ? (
          <div className="flex flex-col gap-2">
            {saveError ? (
              <p role="alert" className="text-ggc-body text-ggc-danger m-0">
                {saveError}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={saving}
                onClick={onSaveDraft}
              >
                {saving ? "Saving…" : "Save draft"}
              </Button>
              {canPublish ? (
                <Button disabled={saving} onClick={onAskPublish}>
                  Publish
                </Button>
              ) : null}
            </div>
          </div>
        ) : canPublish || canManage ? (
          <div className="flex flex-wrap gap-2">
            {canManage && revision?.status === "draft" ? (
              <Button onClick={onStartWrite}>Write a new version</Button>
            ) : null}
            {canManage && revision && revision.status !== "draft" ? (
              <Button variant="secondary" onClick={onStartWrite}>
                Edit draft fields
              </Button>
            ) : null}
            {canPublish && revision?.status === "draft" ? (
              <Button onClick={onAskPublish}>Publish</Button>
            ) : null}
            {canPublish && revision?.status === "scheduled" ? (
              <Button variant="dangerOutline" onClick={onAskCancel}>
                Cancel schedule
              </Button>
            ) : null}
            {canPublish && document && !document.archivedAt ? (
              <Button variant="dangerOutline" onClick={onAskArchive}>
                Archive document
              </Button>
            ) : null}
          </div>
        ) : undefined
      }
    >
      {revision && document && !writing ? (
        <ViewBody
          document={document}
          revision={revision}
          history={history}
          onSelectRevision={onSelectRevision}
        />
      ) : null}
      {writing && draft ? (
        <WriteBody draft={draft} onChange={onDraftChange} />
      ) : null}
    </DetailPanel>
  );
}

function ViewBody({
  document,
  revision,
  history,
  onSelectRevision,
}: {
  document: AdminV2LegalDocumentDefinition;
  revision: AdminV2LegalRevision;
  history: readonly AdminV2LegalRevision[];
  onSelectRevision: (id: string) => void;
}) {
  return (
    <>
      <DetailPanelSection title="Where members see it">
        <p className="text-ggc-body text-ggc-ink m-0">
          {whereMembersSeeIt(revision.navigation)}
        </p>
        <p className="text-ggc-caption text-ggc-ink-muted m-0 mt-1">
          Order {revision.navigation.order}
        </p>
        <ButtonLink
          href={documentHref(revision.type, document.slug)}
          variant="text"
          size="sm"
          className="mt-2"
        >
          Open {documentHref(revision.type, document.slug)}
        </ButtonLink>
      </DetailPanelSection>

      <DetailPanelSection title="Menu words">
        <dl className="m-0 grid gap-2">
          <div>
            <dt className="text-ggc-caption text-ggc-ink-muted m-0">English</dt>
            <dd className="text-ggc-body text-ggc-ink m-0">
              {revision.navigation.labelEn || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-ggc-caption text-ggc-ink-muted m-0">Thai</dt>
            <dd className="text-ggc-body text-ggc-ink m-0">
              {revision.navigation.labelTh || "—"}
            </dd>
          </div>
        </dl>
      </DetailPanelSection>

      <DetailPanelSection title="Versions">
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {history.map((entry) => {
            const selected = entry.id === revision.id;
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectRevision(entry.id)}
                  className={`rounded-ggc-md border-ggc-line focus-visible:outline-ggc-focus flex w-full flex-col gap-0.5 border px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 ${
                    selected
                      ? "bg-ggc-accent-soft border-ggc-accent"
                      : "bg-ggc-surface"
                  }`}
                >
                  <span className="text-ggc-body text-ggc-ink font-medium">
                    Version {entry.version} · {listStatusWord(entry.status)}
                  </span>
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    Starts {formatDateTimeLine(entry.effectiveAt)}
                  </span>
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    {publisherLabel(entry.updatedBy)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </DetailPanelSection>
    </>
  );
}

function WriteBody({
  draft,
  onChange,
}: {
  draft: WriteDraft;
  onChange: (next: WriteDraft) => void;
}) {
  const localEffective = toLocalInputValue(draft.effectiveAt);

  return (
    <div className="flex flex-col gap-4">
      <FormField
        id="legal-title"
        label="Title"
        value={draft.title}
        onChange={(event) => onChange({ ...draft, title: event.target.value })}
      />
      <FormField
        id="legal-version"
        label="Version"
        value={draft.version}
        onChange={(event) =>
          onChange({ ...draft, version: event.target.value })
        }
      />
      <FormField
        id="legal-effective"
        label="Start date and time"
        type="datetime-local"
        value={localEffective}
        onChange={(event) =>
          onChange({
            ...draft,
            effectiveAt: fromLocalInputValue(event.target.value),
          })
        }
      />

      <BilingualFields
        label="Menu words"
        hint="The words members see in the profile menu or footer."
        languages={[{ code: "en" }, { code: "th" }]}
        value={{ en: draft.labelEn, th: draft.labelTh }}
        onChange={(next) =>
          onChange({
            ...draft,
            labelEn: next.en ?? "",
            labelTh: next.th ?? "",
          })
        }
      />

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="text-ggc-caption text-ggc-ink-muted mb-1">
          Placement
        </legend>
        <label className="text-ggc-body text-ggc-ink flex items-center gap-2">
          <input
            type="checkbox"
            checked={draft.profile}
            onChange={(event) =>
              onChange({ ...draft, profile: event.target.checked })
            }
          />
          Profile menu
        </label>
        <label className="text-ggc-body text-ggc-ink flex items-center gap-2">
          <input
            type="checkbox"
            checked={draft.footer}
            onChange={(event) =>
              onChange({ ...draft, footer: event.target.checked })
            }
          />
          Footer
        </label>
        <FormField
          id="legal-order"
          label="Order"
          type="number"
          value={String(draft.order)}
          onChange={(event) =>
            onChange({
              ...draft,
              order: Number.parseInt(event.target.value, 10) || 0,
            })
          }
        />
      </fieldset>

      <FormField
        id="legal-markdown"
        as="textarea"
        label="Thai and English Markdown"
        help="Write both languages in one document. Preview stays on the classic page until a kit preview ships."
        rows={12}
        value={draft.markdown}
        onChange={(event) =>
          onChange({ ...draft, markdown: event.target.value })
        }
      />
    </div>
  );
}

function toLocalInputValue(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function fromLocalInputValue(local: string): string {
  if (!local) return "";
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? local : date.toISOString();
}

export function draftFromRevision(revision: AdminV2LegalRevision): WriteDraft {
  return {
    title: revision.title,
    version: revision.version,
    effectiveAt: revision.effectiveAt,
    markdown: revision.markdown,
    labelEn: revision.navigation.labelEn,
    labelTh: revision.navigation.labelTh,
    profile: revision.navigation.profile,
    footer: revision.navigation.footer,
    order: revision.navigation.order,
  };
}
