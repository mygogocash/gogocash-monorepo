"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import {
  buildQuestTaskPayloads,
  type TaskDraft,
} from "@/components/quest/questTaskEditor";
import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import {
  fetchAdminQuests,
  fetchQuestEffectiveTasks,
  fetchQuestTaskDeeplinkSummary,
  fetchQuestTaskInsights,
  questEffectiveTasksQueryKey,
  questListQueryKey,
  questTaskDeeplinkSummaryQueryKey,
  questTaskInsightsQueryKey,
  saveQuestTasks,
} from "@/lib/query/questQueries";
import type { QuestTask, ResponseQuestDate } from "@/types/quest";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanelDock from "../ui/DetailPanelDock";
import SortableList from "../ui/SortableList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import QuestTaskEditor from "./QuestTaskEditor";
import {
  brandCountWords,
  brandOrGoalWords,
  brandTaskCount,
  capsWords,
  memberFacingTitle,
  questPickerLabel,
  sortedTasks,
  taskKindLabel,
  taskTapSummary,
} from "./questTasksModel";

type SortRow = {
  id: string;
  label: string;
  task: QuestTask;
};

function taskToDraft(task: QuestTask, index: number): TaskDraft {
  return {
    clientId: task.task_key || `new-${index}`,
    task_key: task.task_key,
    task_type: task.task_type,
    points: task.points,
    sort_order: task.sort_order,
    enabled: task.enabled !== false,
    wording: task.wording,
    wording_en: task.wording_en,
    wording_th: task.wording_th,
    notes: task.notes,
    offer: typeof task.offer === "string" ? task.offer : task.offer?._id,
    offer_id: task.offer_id,
    merchant_id: task.merchant_id,
    completion_rule: task.completion_rule,
    spend_scope: task.spend_scope,
    target_thb_minor: task.target_thb_minor,
    partner_key: task.partner_key,
    action_key: task.action_key,
  };
}

function emptyTask(sortOrder: number): QuestTask {
  return {
    task_key: `new_${Date.now()}`,
    task_type: "brand_purchase",
    points: 50,
    sort_order: sortOrder,
    enabled: true,
    offer: "",
    wording_en: "",
    wording_th: "",
    notes: "",
  };
}

/**
 * The redesigned pages' root (Winners, Rank prizes): the frame's page column
 * already pads it, and it is `relative` so a DetailPanelDock rendered last in
 * it has a box to run in when the page is drawn on its own.
 */
const ROOT = "relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5";

/**
 * Page 60 · Quest tasks (#4250). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-tasks
 * on `/quest/tasks`.
 *
 * Boards: 1A list, 1B edit panel, 1C remove confirm, 1D could not load.
 *
 * Only the task panel goes into DetailPanelDock: the page body stays in the
 * frame's page column, so a long task list scrolls with the page (#5317).
 */
export default function QuestTasksPage() {
  const [nowMs] = useState(() => Date.now());
  const { apiRole, can } = usePermissions();
  // `PATCH /point/admin-quest/:id/tasks` is `@Roles('superadmin')` with no
  // permission way round, so only a Super Admin edits tasks (#6549), as in
  // the classic editor.
  const mayWrite = can("quest:manage") && isSuperadminApiRole(apiRole);
  const queryClient = useQueryClient();

  const listQ = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
    retry: false,
  });

  const [questId, setQuestId] = useState<string>("");
  const quests = listQ.data ?? [];
  const selectedId = questId || quests[0]?._id || "";
  const selectedQuest = quests.find((row) => row._id === selectedId) ?? null;

  const effectiveQ = useQuery({
    queryKey: questEffectiveTasksQueryKey(selectedId),
    queryFn: () => fetchQuestEffectiveTasks(selectedId),
    enabled: Boolean(selectedId),
    retry: false,
  });

  const deeplinkQ = useQuery({
    queryKey: questTaskDeeplinkSummaryQueryKey(selectedId),
    queryFn: () => fetchQuestTaskDeeplinkSummary(selectedId),
    enabled: Boolean(selectedId),
    retry: false,
  });

  const insightsQ = useQuery({
    queryKey: questTaskInsightsQueryKey(selectedId),
    queryFn: () => fetchQuestTaskInsights(selectedId),
    enabled: Boolean(selectedId),
    retry: false,
  });

  const [draftTasks, setDraftTasks] = useState<QuestTask[] | null>(null);
  const [hydratedFor, setHydratedFor] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [removeKey, setRemoveKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const sourceTasks = useMemo(() => {
    if (selectedQuest?.tasks?.length) {
      return sortedTasks(selectedQuest.tasks);
    }
    return [];
  }, [selectedQuest]);

  const hydrateKey = selectedQuest
    ? `${selectedQuest._id}:${selectedQuest.config_revision ?? 0}:${selectedQuest.updatedAt}`
    : "";
  if (selectedQuest && hydrateKey !== hydratedFor) {
    setHydratedFor(hydrateKey);
    setDraftTasks(sourceTasks.map((task) => ({ ...task })));
    setSelectedKey(null);
    setRemoveKey(null);
    setSaveError(null);
  }

  const tasks = draftTasks ?? sourceTasks;
  const economicsLocked =
    effectiveQ.data?.capabilities?.can_edit_task_economics === false;
  const lockReadFailed = effectiveQ.isError;
  const editsBlocked = !mayWrite || economicsLocked || lockReadFailed;

  const insightByKey = useMemo(() => {
    const map = new Map(
      (insightsQ.data?.tasks ?? []).map((row) => [row.taskKey, row]),
    );
    return map;
  }, [insightsQ.data]);

  const deeplinkByOffer = useMemo(() => {
    const map = new Map(
      (deeplinkQ.data?.data ?? []).map((row) => [row.offer, row]),
    );
    return map;
  }, [deeplinkQ.data]);

  const sortRows: SortRow[] = tasks.map((task) => ({
    id: task.task_key,
    label: memberFacingTitle(task),
    task,
  }));

  const selectedTask =
    tasks.find((task) => task.task_key === selectedKey) ?? null;
  const removeTask = tasks.find((task) => task.task_key === removeKey) ?? null;
  const caps = selectedQuest ? capsWords(selectedQuest) : null;
  const brandCount = brandTaskCount(tasks);

  const saveM = useMutation({
    mutationFn: async (nextTasks: QuestTask[]) => {
      if (!selectedQuest) throw new Error("Pick a quest first.");
      if (lockReadFailed) {
        throw new Error(
          "Could not read the edit locks for this quest. Nothing was saved.",
        );
      }
      const drafts = nextTasks.map(taskToDraft);
      const payloads = buildQuestTaskPayloads(drafts);
      return saveQuestTasks(selectedQuest._id, {
        reward_model: selectedQuest.reward_model ?? "task_v2",
        expected_config_revision: selectedQuest.config_revision ?? 0,
        timezone: "Asia/Bangkok",
        audience: selectedQuest.audience ?? { kind: "all" },
        reward_caps: selectedQuest.reward_caps ?? {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
        tasks: payloads,
        hidden_backup_offer_ids: selectedQuest.hidden_backup_offer_ids ?? [],
      });
    },
    onSuccess: async () => {
      setSaveError(null);
      setSelectedKey(null);
      setRemoveKey(null);
      await queryClient.invalidateQueries({ queryKey: questListQueryKey });
      if (selectedId) {
        await queryClient.invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(selectedId),
        });
      }
    },
    onError: (error) => {
      setSaveError(
        getApiErrorMessage(
          error,
          "Could not save the tasks. Please try again.",
        ),
      );
    },
  });

  function updateTask(next: QuestTask) {
    setDraftTasks((current) =>
      (current ?? sourceTasks).map((task) =>
        task.task_key === next.task_key ? next : task,
      ),
    );
  }

  function reorder(rows: SortRow[]) {
    setDraftTasks(
      rows.map((row, index) => ({ ...row.task, sort_order: index })),
    );
  }

  function addTask() {
    const next = emptyTask(tasks.length);
    setDraftTasks([...tasks, next]);
    setSelectedKey(next.task_key);
  }

  function confirmRemove() {
    if (!removeKey) return;
    const next = tasks
      .filter((task) => task.task_key !== removeKey)
      .map((task, index) => ({ ...task, sort_order: index }));
    setDraftTasks(next);
    setRemoveKey(null);
    if (selectedKey === removeKey) setSelectedKey(null);
    saveM.mutate(next);
  }

  if (listQ.isLoading) {
    return (
      <div className={ROOT}>
        <PageHeader title="Quest tasks" icon="flag" />
        <StateBlock variant="loading" shape="rows" label="Loading quests" />
      </div>
    );
  }

  if (listQ.isError) {
    return (
      <div className={ROOT}>
        <PageHeader title="Quest tasks" icon="flag" />
        <StateBlock
          variant="error"
          what="quests"
          reason={getApiErrorMessage(
            listQ.error,
            "The quest list did not load. Please try again.",
          )}
          onRetry={() => void listQ.refetch()}
        />
      </div>
    );
  }

  if (quests.length === 0) {
    return (
      <div className={ROOT}>
        <PageHeader title="Quest tasks" icon="flag" />
        <StateBlock
          variant="empty"
          title="No quests yet"
          text="Create a quest first, then come back to choose its tasks."
        />
      </div>
    );
  }

  return (
    <div className={ROOT}>
      <PageHeader
        title="Quest tasks"
        icon="flag"
        subtitle="Choose what members do to earn points, how many points each task gives, and spot a brand task nobody taps."
      />

      <label className="flex max-w-md flex-col gap-1">
        <span className="text-ggc-caption text-ggc-ink-muted">Quest</span>
        <select
          // dark-ok: bg-ggc-field is a theme token; a native select needs an opaque field fill.
          className="border-ggc-line text-ggc-body text-ggc-ink bg-ggc-field h-9 rounded-md border px-3"
          aria-label="Quest"
          value={selectedId}
          onChange={(event) => setQuestId(event.target.value)}
        >
          {quests.map((quest: ResponseQuestDate) => (
            <option key={quest._id} value={quest._id}>
              {questPickerLabel(quest)}
            </option>
          ))}
        </select>
      </label>

      {caps ? (
        <section aria-label="Limits for each member" className="space-y-1">
          <h2 className="text-ggc-body text-ggc-ink font-medium">
            Limits for each member
          </h2>
          <p className="text-ggc-caption text-ggc-ink-muted">{caps.awards}</p>
          <p className="text-ggc-caption text-ggc-ink-muted">
            {caps.referrals}
          </p>
          {mayWrite ? (
            <Button type="button" variant="text" size="sm" disabled>
              Edit
            </Button>
          ) : null}
          <p className="text-ggc-caption text-ggc-ink-muted">
            Waiting on the server
          </p>
        </section>
      ) : null}

      {lockReadFailed ? (
        <StateBlock
          variant="error"
          what="edit locks"
          reason={getApiErrorMessage(
            effectiveQ.error,
            "Task saves stay off until the lock read succeeds.",
          )}
          onRetry={() => void effectiveQ.refetch()}
        />
      ) : null}

      {economicsLocked ? (
        <p className="text-ggc-caption text-ggc-ink-muted">
          This quest’s task economics are locked on the server. You can read the
          list; saves stay off.
        </p>
      ) : null}

      <section className="space-y-3" aria-label="Task list">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ggc-body text-ggc-ink font-medium">
            Tasks in member order
          </h2>
          {mayWrite && !editsBlocked ? (
            <Button type="button" size="sm" onClick={addTask}>
              Add a task
            </Button>
          ) : null}
        </div>

        {tasks.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No tasks yet"
            text="Add a task so members have something to earn."
          />
        ) : (
          <SortableList
            label="Tasks in member order"
            items={sortRows}
            disabled={editsBlocked}
            onReorder={reorder}
            renderItem={(row) => {
              const offerId =
                typeof row.task.offer === "string"
                  ? row.task.offer
                  : row.task.offer?._id;
              const deeplink = offerId
                ? deeplinkByOffer.get(offerId)
                : undefined;
              const taps = taskTapSummary(row.task, {
                nowMs,
                insight: insightByKey.get(row.task.task_key),
                deeplink,
              });
              return (
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
                  onClick={() => setSelectedKey(row.task.task_key)}
                >
                  <span className="text-ggc-ink flex flex-wrap items-center gap-2 font-medium">
                    {memberFacingTitle(row.task)}
                    {row.task.task_type === "partner_action" ? (
                      <StatusPill label="Sponsor" tone="info" slim />
                    ) : null}
                  </span>
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    {taskKindLabel(row.task.task_type)}
                    {" · "}
                    {brandOrGoalWords(row.task, deeplink?.offer_name)}
                    {" · "}
                    {row.task.points} points
                  </span>
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    {taps.people === null
                      ? "People who tapped unavailable"
                      : `${taps.people} people who tapped`}
                    {" · "}
                    <span
                      className={
                        taps.noTapsYet
                          ? "text-ggc-warning font-medium"
                          : undefined
                      }
                    >
                      {taps.noTapsYet ? "No taps yet" : taps.lastTapWords}
                    </span>
                  </span>
                </button>
              );
            }}
          />
        )}

        <p className="text-ggc-caption text-ggc-ink-muted">
          {brandCountWords(brandCount)}
        </p>
      </section>

      {saveError && !selectedTask ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {saveError}
        </p>
      ) : null}

      {/* Only the side panel docks: the page body above scrolls with the
          frame's page column (#5317). */}
      <DetailPanelDock>
        {selectedTask ? (
          <QuestTaskEditor
            task={selectedTask}
            open
            mayWrite={!editsBlocked}
            onClose={() => setSelectedKey(null)}
            onChange={updateTask}
            onRemove={() => setRemoveKey(selectedTask.task_key)}
            onSave={() => saveM.mutate(tasks)}
            saving={saveM.isPending}
            saveError={saveError}
          />
        ) : null}
      </DetailPanelDock>

      <ConfirmDialog
        open={Boolean(removeTask)}
        title="Remove this task?"
        consequence="Points members already earned stay. The task leaves the quest for new progress."
        confirmLabel="Remove task"
        tone="danger"
        onConfirm={() => confirmRemove()}
        onCancel={() => setRemoveKey(null)}
      />
    </div>
  );
}
