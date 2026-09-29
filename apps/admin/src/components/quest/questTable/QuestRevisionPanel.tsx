import Label from "@/components/form/Label";
import DatePicker from "@/components/form/date-picker";
import Badge from "@/components/ui/badge/Badge";
import { ControlButton } from "@/components/ui/control/Control";
import {
  ADMIN_DATETIME_ALT_FORMAT,
  ADMIN_DATETIME_VALUE_FORMAT,
} from "@/lib/adminDateTimeFormat";
import { BANGKOK_TIMEZONE_LABEL } from "../questDateTime";
import { questRevisionSourceId, revisionBlockerLabel } from "./questRevision";
import type { QuestTableModel } from "./useQuestTable";

/** Future revision workflow: create a revision, or publish an existing draft. */
export function QuestRevisionPanel({ model }: { model: QuestTableModel }) {
  const {
    canCreateRevision,
    canInspectEffectiveTasks,
    canPublishRevision,
    combinedDirty,
    createRevisionMutation,
    creatingNew,
    isRevisionDraft,
    publishError,
    publishRevisionMutation,
    revisionBlockedDecisions,
    revisionCreationAvailable,
    revisionDraft,
    revisionError,
    revisionFeedback,
    revisionValidationError,
    revisionWorkflow,
    saveAllMutation,
    selectedQuest,
    setRevisionDraft,
    showRevisionWorkflow,
  } = model;
  return !creatingNew &&
    selectedQuest &&
    canInspectEffectiveTasks &&
    showRevisionWorkflow ? (
    <section
      aria-labelledby="quest-revision-heading"
      className="mb-5 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h5
            id="quest-revision-heading"
            className="text-sm font-semibold text-gray-900 dark:text-white"
          >
            Quest revision workflow
          </h5>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Prepare future economics in an isolated draft. The source Quest
            remains unchanged until a separately validated draft is published.
          </p>
        </div>
        <Badge size="sm" color={isRevisionDraft ? "warning" : "light"}>
          {isRevisionDraft
            ? "Draft"
            : selectedQuest.publication_status === "published"
              ? "Published"
              : "Legacy source"}
        </Badge>
      </div>

      {isRevisionDraft ? (
        <div className="mt-4 space-y-4">
          <dl className="grid gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs sm:grid-cols-2 dark:border-gray-800 dark:bg-gray-900">
            <div>
              <dt className="text-gray-500 dark:text-gray-400">Revision</dt>
              <dd className="mt-1 font-semibold text-gray-900 dark:text-white">
                #{selectedQuest.revision_number ?? "—"} ·{" "}
                {selectedQuest.publication_status}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500 dark:text-gray-400">Source Quest</dt>
              <dd className="mt-1 font-mono text-gray-900 dark:text-white">
                {questRevisionSourceId(selectedQuest)?.slice(-8) ?? "—"}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-gray-500 dark:text-gray-400">
                Revision reason
              </dt>
              <dd className="mt-1 text-gray-900 dark:text-white">
                {selectedQuest.revision_reason || "No reason recorded."}
              </dd>
            </div>
          </dl>

          {revisionFeedback?.warnings.map((warning) => (
            <div
              key={warning.code}
              role="status"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
            >
              <span className="font-semibold">{warning.code}:</span>{" "}
              {warning.message}
            </div>
          ))}

          {revisionBlockedDecisions.length > 0 ? (
            <div
              role="alert"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
            >
              <p className="font-semibold">
                Product decisions required before publication
              </p>
              <ul className="mt-1 list-disc pl-5">
                {revisionBlockedDecisions.map((decision) => (
                  <li key={decision}>
                    <code>{decision}</code>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {revisionWorkflow ? (
            revisionWorkflow.blockers.length > 0 ? (
              <div
                role="status"
                className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
              >
                <p className="font-semibold">Publication readiness</p>
                <ul className="mt-1 list-disc pl-5">
                  {revisionWorkflow.blockers.map((blocker) => (
                    <li key={blocker}>{revisionBlockerLabel(blocker)}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p
                role="status"
                className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200"
              >
                Snapshot preflight passed. Publishing will revalidate the draft
                before committing.
              </p>
            )
          ) : (
            <p role="status" className="text-sm text-gray-500">
              Publication remains disabled until server readiness is available.
            </p>
          )}

          {combinedDirty ? (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Save all draft changes before publishing.
            </p>
          ) : null}
          {publishError ? (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {publishError}
            </p>
          ) : null}
          <ControlButton
            disabled={
              !canPublishRevision ||
              publishRevisionMutation.isPending ||
              saveAllMutation.isPending
            }
            onClick={() => publishRevisionMutation.mutate()}
          >
            {publishRevisionMutation.isPending
              ? "Publishing revision…"
              : "Publish revision"}
          </ControlButton>
        </div>
      ) : (
        <div className="mt-4">
          <div className="grid gap-4 md:grid-cols-2">
            <DatePicker
              id="quest-revision-start-date"
              label="Future start date and time"
              required
              ariaLabel="Revision start date and time"
              hint={BANGKOK_TIMEZONE_LABEL}
              enableTime
              altInput
              dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
              altFormat={ADMIN_DATETIME_ALT_FORMAT}
              minuteIncrement={1}
              value={revisionDraft.startDate}
              disabled={!revisionCreationAvailable}
              onValueChange={(value) =>
                setRevisionDraft((draft) => ({
                  ...draft,
                  startDate: value,
                }))
              }
            />
            <DatePicker
              id="quest-revision-end-date"
              label="Future end date and time"
              required
              ariaLabel="Revision end date and time"
              hint={BANGKOK_TIMEZONE_LABEL}
              enableTime
              altInput
              dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
              altFormat={ADMIN_DATETIME_ALT_FORMAT}
              minuteIncrement={1}
              value={revisionDraft.endDate}
              disabled={!revisionCreationAvailable}
              onValueChange={(value) =>
                setRevisionDraft((draft) => ({
                  ...draft,
                  endDate: value,
                }))
              }
            />
            <div className="md:col-span-2">
              <Label htmlFor="quest-revision-reason">Revision reason</Label>
              <textarea
                id="quest-revision-reason"
                aria-label="Revision reason"
                rows={3}
                maxLength={500}
                value={revisionDraft.reason}
                disabled={!revisionCreationAvailable}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setRevisionDraft((draft) => ({
                    ...draft,
                    reason: value,
                  }));
                }}
                className="focus:border-brand-300 focus:ring-brand-500/10 dark:focus:border-brand-800 w-full rounded-lg border border-gray-300 bg-transparent px-4 py-2.5 text-sm text-gray-800 outline-none focus:ring-3 disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:text-white/90"
              />
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Explain why this future revision is needed. The reason becomes
                part of its lineage record.
              </p>
            </div>
          </div>

          {!revisionWorkflow ? (
            <p role="status" className="mt-3 text-sm text-gray-500">
              Revision creation remains disabled until server capabilities are
              available.
            </p>
          ) : !revisionWorkflow.workflow_enabled ? (
            <p
              role="status"
              className="mt-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
            >
              {revisionBlockerLabel("QUEST_REVISION_WORKFLOW_DISABLED")}
            </p>
          ) : revisionValidationError ? (
            <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
              {revisionValidationError}
            </p>
          ) : null}

          {revisionError ? (
            <p
              role="alert"
              className="mt-3 text-sm text-red-600 dark:text-red-400"
            >
              {revisionError}
            </p>
          ) : null}

          <ControlButton
            role="secondary"
            className="mt-4"
            disabled={!canCreateRevision || createRevisionMutation.isPending}
            onClick={() => createRevisionMutation.mutate()}
          >
            {createRevisionMutation.isPending
              ? "Creating future revision…"
              : "Create future revision"}
          </ControlButton>
        </div>
      )}
    </section>
  ) : null;
}
