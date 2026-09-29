import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import { ControlButton } from "@/components/ui/control/Control";
import { Modal } from "@/components/ui/modal";
import {
  customerTaskWording,
  effectiveTaskLabel,
  offerLabel,
  offerLogo,
  sumRewardTotal,
} from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/** Live reward-change confirmation, launch review, and the customer preview. */
export function QuestEditorDialogs({ model }: { model: QuestTableModel }) {
  const {
    campaignDraft,
    creatingNew,
    detailsOpen,
    effectiveTaskCatalog,
    launchReviewOpen,
    liveRewardChangeConfirmedRef,
    liveRewardPromptOpen,
    offersById,
    questStepperStates,
    rewardDrafts,
    rewardsBaseline,
    rewardsPayload,
    runSaveAll,
    saveAllMutation,
    setDetailsOpen,
    setLaunchReviewOpen,
    setLiveRewardPromptOpen,
    taskDrafts,
  } = model;
  return (
    <>
      {/*
        The live reward-change confirmation. The API refuses a reward edit on a
        running campaign without `acknowledge_live_reward_change`; this is where
        that acknowledgement is actually earned. Sending it automatically would
        make the client grant its own consent and reduce the API gate to
        ceremony.
      */}
      <Modal
        isOpen={liveRewardPromptOpen}
        onClose={() => setLiveRewardPromptOpen(false)}
      >
        <div className="p-4">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white">
            This campaign is already running
          </h4>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            Entrants are competing for the current prize tiers. Changing them
            now changes what they are playing for.
          </p>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-gray-500 dark:text-gray-400">
                Current total
              </dt>
              <dd
                data-testid="live-reward-current-total"
                className="font-medium text-gray-900 dark:text-white"
              >
                {sumRewardTotal(rewardsBaseline.rewards)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-gray-500 dark:text-gray-400">New total</dt>
              <dd
                data-testid="live-reward-next-total"
                className="font-medium text-gray-900 dark:text-white"
              >
                {sumRewardTotal(rewardsPayload.rewards)}
              </dd>
            </div>
          </dl>
          <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            The banner artwork still shows the previous amounts. Re-upload it
            separately if the figures are printed on the image.
          </p>
          <div className="mt-5 flex justify-end gap-3">
            <ControlButton
              role="secondary"
              onClick={() => setLiveRewardPromptOpen(false)}
            >
              Cancel
            </ControlButton>
            <ControlButton
              onClick={() => {
                liveRewardChangeConfirmedRef.current = true;
                setLiveRewardPromptOpen(false);
                saveAllMutation.mutate();
              }}
            >
              Change prize tiers
            </ControlButton>
          </div>
        </div>
      </Modal>

      {/*
        Launch review. Everything below is on a different step from the button
        that commits it, so an operator would otherwise confirm a month's
        campaign without seeing its dates, prize pool or task count together.
        GGQ August launched with an empty prize table; a summary is the cheapest
        place to notice that.
      */}
      <Modal
        isOpen={launchReviewOpen}
        onClose={() => setLaunchReviewOpen(false)}
      >
        <div className="p-5">
          <h4 className="mb-1 text-lg font-semibold text-gray-900 dark:text-white">
            Ready to launch?
          </h4>
          <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
            The quest opens by itself at the start time, and closes by itself at
            the end time. You do not need to come back.
          </p>
          <dl className="mb-4 divide-y divide-gray-200 text-sm dark:divide-gray-700">
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-gray-500 dark:text-gray-400">Runs</dt>
              <dd className="font-medium text-gray-900 tabular-nums dark:text-white">
                {campaignDraft.startDate || "—"} →{" "}
                {campaignDraft.endDate || "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-gray-500 dark:text-gray-400">Prize pool</dt>
              <dd className="font-medium text-gray-900 tabular-nums dark:text-white">
                {sumRewardTotal(rewardsPayload.rewards)} across{" "}
                {rewardDrafts.length} rank
                {rewardDrafts.length === 1 ? "" : "s"}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-gray-500 dark:text-gray-400">Tasks</dt>
              <dd className="font-medium text-gray-900 tabular-nums dark:text-white">
                {taskDrafts.length} brand
                {taskDrafts.length === 1 ? "" : "s"}
              </dd>
            </div>
          </dl>
          {questStepperStates.some((step) => step.status === "incomplete") ? (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              Some steps are still marked as needing attention:{" "}
              {questStepperStates
                .filter((step) => step.status === "incomplete")
                .map((step) => step.label)
                .join(" · ")}
            </div>
          ) : null}
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            Once it starts, the dates and audience lock. Prizes and tasks stay
            editable while it runs.
          </p>
          <div className="flex justify-end gap-2">
            <ControlButton
              role="secondary"
              onClick={() => setLaunchReviewOpen(false)}
            >
              Keep editing
            </ControlButton>
            <ControlButton
              onClick={() => {
                setLaunchReviewOpen(false);
                runSaveAll();
              }}
            >
              Launch quest
            </ControlButton>
          </div>
        </div>
      </Modal>

      <Modal isOpen={detailsOpen} onClose={() => setDetailsOpen(false)}>
        <div className="p-4">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white">
            Customer Quest task preview
          </h4>
          <div className="mt-4 space-y-3">
            {!creatingNew && effectiveTaskCatalog
              ? effectiveTaskCatalog.tasks.map((task) => (
                  <div
                    key={`preview-effective-${task.task_key}`}
                    className="flex items-center justify-between gap-4 border-b border-gray-100 pb-3 dark:border-gray-800"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {task.offer?.logo_uri ? (
                        <RemoteOrBlobImage
                          src={task.offer.logo_uri}
                          alt={task.offer.name}
                          width={40}
                          height={40}
                          className="h-10 w-10 rounded-full object-cover"
                        />
                      ) : null}
                      <span className="truncate text-sm text-gray-900 dark:text-white">
                        {task.wording_en || effectiveTaskLabel(task)}
                      </span>
                    </div>
                    <span className="shrink-0 rounded-full bg-emerald-500 px-3 py-1 text-sm font-semibold text-white">
                      +{task.points} Points
                    </span>
                  </div>
                ))
              : taskDrafts
                  .filter((task) => task.enabled !== false)
                  .map((task) => {
                    const offer = task.offer
                      ? offersById.get(task.offer)
                      : undefined;
                    return (
                      <div
                        key={`preview-${task.clientId}`}
                        className="flex items-center justify-between gap-4 border-b border-gray-100 pb-3 dark:border-gray-800"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {task.task_type === "brand_purchase" && offer && (
                            <RemoteOrBlobImage
                              src={offerLogo(offer)}
                              alt={offerLabel(offer)}
                              width={40}
                              height={40}
                              className="h-10 w-10 rounded-full object-cover"
                            />
                          )}
                          <span className="truncate text-sm text-gray-900 dark:text-white">
                            {customerTaskWording(task, offer)}
                          </span>
                        </div>
                        <span className="shrink-0 rounded-full bg-emerald-500 px-3 py-1 text-sm font-semibold text-white">
                          +{task.points} Points
                        </span>
                      </div>
                    );
                  })}
          </div>
        </div>
      </Modal>
    </>
  );
}
