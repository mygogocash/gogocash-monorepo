import Switch from "@/components/form/switch/Switch";
import { DEFAULT_REWARD_DELAY_DAYS } from "../questWinnerGate";
import { QuestStatusPill } from "./QuestTableUi";
import { rewardDistributionParts } from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/** How the prizes get paid: manual, or N days after the quest ends. */
export function QuestRewardDistributionCard({
  model,
}: {
  model: QuestTableModel;
}) {
  const {
    campaignDraft,
    canEditRewards,
    rewardDistributionDraft,
    setRewardDistributionDraft,
  } = model;
  return (
    <article className="mb-4 rounded-xl border border-gray-100 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="grid gap-4">
        <div>
          {/*
            The saved schedule is a state, not a field, so it reads as
            the card's tag rather than a boxed value competing with
            the controls that set it. Same pill the step header uses.
          */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h6 className="text-sm font-semibold text-gray-900 dark:text-white">
              Reward distribution
            </h6>
            {/*
              Reads the draft, not the saved value. It previously
              showed "Not scheduled" while a payout date and time sat
              directly beneath it — the tag describing the quest as
              unscheduled and the fields describing when it pays.
            */}
            <QuestStatusPill
              label={
                rewardDistributionDraft.mode === "manual"
                  ? "Manual"
                  : rewardDistributionParts(
                        campaignDraft.endDate,
                        rewardDistributionDraft,
                      ).note === null
                    ? "Scheduled"
                    : "Not scheduled"
              }
              tone={
                rewardDistributionDraft.mode === "manual"
                  ? "info"
                  : rewardDistributionParts(
                        campaignDraft.endDate,
                        rewardDistributionDraft,
                      ).note === null
                    ? "ok"
                    : "warn"
              }
            />
          </div>
          {/*
            One decision — do you hand the prizes out yourself, or
            does the system — instead of a three-way enum an operator
            had to decode. The API stores the payout instant as
            "campaign end + N days", so the resulting date is shown
            computed and read-only: editable text here could disagree
            with what actually fires, which on a payout is the one
            thing that must never happen.
          */}
          <div className="mt-3 flex flex-col gap-4">
            {/*
              The shared Switch, laid out the way the Offers editor
              lays out "All product types": control, then title, then
              the sentence explaining what the current position means.
              A bare checkbox read as a form field rather than a mode
              chooser, and this is a mode chooser.
            */}
            <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
              <Switch
                label=""
                /* The visible "Manual distribution" title sits in a
                   sibling <p>, so without this the control announced
                   as an unnamed checkbox. */
                ariaLabel="Manual distribution"
                checked={rewardDistributionDraft.mode === "manual"}
                disabled={!canEditRewards}
                onChange={(checked) => {
                  // Flipping the switch IS the decision, so it opens
                  // the prize editor the same way entering a delay
                  // does.
                  setRewardDistributionDraft((draft) => {
                    if (checked) {
                      // Keep the delay so switching back restores the
                      // operator's schedule rather than dropping to 0.
                      return {
                        mode: "manual",
                        delayDays: draft.delayDays,
                      };
                    }
                    const days =
                      draft.delayDays > 0
                        ? draft.delayDays
                        : DEFAULT_REWARD_DELAY_DAYS;
                    return {
                      mode: days === 0 ? "campaign_end" : "after_days",
                      delayDays: days,
                    };
                  });
                }}
              />
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                  Manual distribution
                </p>
                <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                  {rewardDistributionDraft.mode === "manual" ? (
                    <>
                      On — you hand these out yourself from the Winners list
                      after the round settles. Create Reward stays the backstop
                      for a one-off grant.
                    </>
                  ) : (
                    "Off — the system pays the winners automatically at the scheduled time."
                  )}
                </p>
              </div>
            </div>

            {rewardDistributionDraft.mode !== "manual" ? (
              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <label
                    htmlFor="quest-reward-distribution-delay-days"
                    className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                  >
                    Days after the quest ends
                  </label>
                  <input
                    id="quest-reward-distribution-delay-days"
                    name="quest-reward-distribution-delay-days"
                    type="number"
                    min={0}
                    max={365}
                    aria-label="Reward distribution delay days"
                    value={rewardDistributionDraft.delayDays}
                    disabled={!canEditRewards}
                    onChange={(e) => {
                      // Setting the delay is itself the decision, so
                      // it satisfies the gate the same way the switch
                      // does — otherwise an operator who goes straight
                      // for the days box stays locked out of prizes.
                      const days = Math.max(
                        0,
                        Math.min(365, Number(e.target.value) || 0),
                      );
                      setRewardDistributionDraft(() => ({
                        // 0 days is "the moment it ends", which the
                        // API models as campaign_end rather than
                        // after_days — that rejects a delay below 1.
                        mode: days === 0 ? "campaign_end" : "after_days",
                        delayDays: days,
                      }));
                    }}
                    className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                  />
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    0 pays the moment the quest closes
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">
                      Payout date
                    </span>
                    <input
                      type="text"
                      readOnly
                      aria-label="Computed payout date"
                      value={
                        rewardDistributionParts(
                          campaignDraft.endDate,
                          rewardDistributionDraft,
                        ).date
                      }
                      className="h-11 w-full cursor-not-allowed rounded-lg border border-gray-200 bg-gray-100 px-3 text-sm text-gray-600 tabular-nums dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-300"
                    />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">
                      Payout time
                    </span>
                    <input
                      type="text"
                      readOnly
                      aria-label="Computed payout time"
                      value={
                        rewardDistributionParts(
                          campaignDraft.endDate,
                          rewardDistributionDraft,
                        ).time
                      }
                      className="h-11 w-full cursor-not-allowed rounded-lg border border-gray-200 bg-gray-100 px-3 text-sm text-gray-600 tabular-nums dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-300"
                    />
                  </div>
                  <p className="col-span-2 mt-1 text-xs text-gray-500 dark:text-gray-400">
                    {rewardDistributionParts(
                      campaignDraft.endDate,
                      rewardDistributionDraft,
                    ).note ??
                      "Calculated from the end date — Bangkok time, not editable"}
                  </p>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}
