import NoData from "@/components/common/NoData";
import Input from "@/components/form/input/InputField";
import { ControlButton } from "@/components/ui/control/Control";
import { QuestRewardDistributionCard } from "./QuestRewardDistributionCard";
import { QuestConfigWarningNotice, QuestStepHeader } from "./QuestTableUi";
import { sumRewardTotal } from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/** Step 2: the payout schedule and the prize for each rank. */
export function QuestRewardsStep({ model }: { model: QuestTableModel }) {
  const {
    activeDetailTab,
    addReward,
    canEditRewards,
    lockedRanks,
    questConfigWarnings,
    removeReward,
    rewardDrafts,
    rewardLockNotice,
    rewardValidationError,
    rewardsPayload,
    stepperEnabled,
    updateReward,
  } = model;
  return (
    <>
      {activeDetailTab === "rewards" && stepperEnabled ? (
        <QuestStepHeader
          title="Rewards"
          blurb="What each rank wins when the month ends. Paid into the winner's wallet on the 7th of the following month."
          pill={
            rewardDrafts.length > 0
              ? { label: `${rewardDrafts.length} ranks`, tone: "ok" }
              : { label: "No prizes yet", tone: "warn" }
          }
        />
      ) : null}
      {activeDetailTab === "rewards" && (
        <section
          id="quest-detail-panel-rewards"
          role="tabpanel"
          aria-labelledby="quest-detail-tab-rewards"
        >
          <QuestConfigWarningNotice
            warnings={questConfigWarnings}
            code="QUEST_LIVE_WITHOUT_REWARDS"
          />
          {/*
            One notice, at the top of the step. There used to be a second,
            hardcoded green box under the prize total saying the opposite
            on a live quest — and still promising the confirmation prompt
            that the outright lock replaced.
          */}
          {rewardLockNotice.tone === "success" ? (
            <div className="border-success-200 border-l-success-500 bg-success-50 dark:border-success-800 dark:border-l-success-500 dark:bg-success-500/10 mb-4 rounded-lg border border-l-4 px-4 py-3 text-sm">
              <p className="text-success-800 dark:text-success-300 font-semibold">
                {rewardLockNotice.title}
              </p>
              <p className="text-success-700 dark:text-success-400 mt-0.5">
                {rewardLockNotice.body}
              </p>
            </div>
          ) : (
            <div className="border-warning-200 border-l-warning-500 bg-warning-50 dark:border-warning-800 dark:border-l-warning-500 dark:bg-warning-500/10 mb-4 rounded-lg border border-l-4 px-4 py-3 text-sm">
              <p className="text-warning-800 dark:text-warning-300 font-semibold">
                {rewardLockNotice.title}
              </p>
              <p className="text-warning-700 dark:text-warning-400 mt-0.5">
                {rewardLockNotice.body}
              </p>
            </div>
          )}
          {/*
            Distribution leads the step: how the prizes get paid is the
            decision that gates setting the amounts, so it reads before
            the Add button rather than after it.
          */}
          <QuestRewardDistributionCard model={model} />
          <div className="mb-3 flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
            <div>
              {/* The step header already names this pane; repeating it
                  here printed "Rewards" twice under the stepper. */}
              {stepperEnabled ? null : (
                <>
                  <h5 className="text-base font-semibold text-gray-900 dark:text-white">
                    Rewards
                  </h5>
                  <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                    Configure the reward amount for each leaderboard rank in
                    this Quest campaign.
                  </p>
                </>
              )}
              {rewardValidationError && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-300">
                  {rewardValidationError}
                </p>
              )}
            </div>
          </div>

          <div className="space-y-3">
            {rewardDrafts.map((reward, index) => {
              const rewardFieldPrefix = `quest-reward-${index}`;
              const rewardFieldId = `${rewardFieldPrefix}-amount`;
              const currencyFieldId = `${rewardFieldPrefix}-currency`;
              // Saved on a started quest: entrants are competing for this
              // exact amount, so it is read-only rather than confirmable.
              const rewardLocked = lockedRanks.has(Number(reward.rank));
              const rewardEditable = canEditRewards && !rewardLocked;
              return (
                /*
                  A locked prize is drawn as a closed row, not as an open
                  one with a note beside it: sunken instead of raised, a
                  dashed edge instead of a solid one, and the rank badge
                  off its brand colour. A greyed word next to a card that
                  still looks like every other card reads as a comment ON
                  the card rather than as the card being shut.
                */
                <article
                  key={reward.clientId}
                  data-testid={
                    rewardLocked ? "quest-reward-row-locked" : undefined
                  }
                  aria-disabled={rewardLocked || undefined}
                  className={
                    rewardLocked
                      ? "rounded-xl border border-dashed border-gray-300 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]"
                      : "shadow-theme-xs rounded-xl border border-gray-100 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
                  }
                >
                  <div className="flex flex-wrap items-end gap-3">
                    {/*
                      The rank IS the row's position, kept in step by
                      renumberRewards, so it reads as the same numbered
                      badge the task rows use rather than as a disabled
                      text box an operator would try to type into.
                    */}
                    <span
                      aria-label={`Rank ${reward.rank}`}
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums ${
                        rewardLocked
                          ? "bg-gray-200 text-gray-500 dark:bg-white/[0.06] dark:text-gray-400"
                          : "bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-300"
                      }`}
                    >
                      {reward.rank}
                    </span>
                    {rewardLocked ? (
                      /*
                        Read, not operated. A disabled input is still a box
                        an operator will click into and wonder about; the
                        rank badge in this same row was written the same
                        way, "rather than as a disabled text box an
                        operator would try to type into".
                      */
                      <div className="flex flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span className="text-lg font-semibold text-gray-700 tabular-nums dark:text-gray-300">
                          {Number(reward.reward).toLocaleString()}
                        </span>
                        <span className="text-sm text-gray-500 dark:text-gray-400">
                          {reward.currency}
                        </span>
                      </div>
                    ) : (
                      <>
                        <div className="min-w-[150px] flex-1">
                          <label
                            htmlFor={rewardFieldId}
                            className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                          >
                            Reward
                          </label>
                          <input
                            id={rewardFieldId}
                            name={rewardFieldId}
                            type="number"
                            min={0}
                            max={1000000}
                            value={reward.reward}
                            disabled={!rewardEditable}
                            onChange={(e) =>
                              updateReward(index, {
                                reward: Number(e.target.value),
                              })
                            }
                            className={`h-11 w-full rounded-lg border px-3 text-right text-sm disabled:cursor-not-allowed ${
                              rewardLocked
                                ? "border-transparent bg-gray-100 text-gray-500 dark:bg-white/[0.04] dark:text-gray-400"
                                : "border-gray-300 bg-white disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                            }`}
                          />
                        </div>
                        <div className="w-[110px]">
                          <label
                            htmlFor={currencyFieldId}
                            className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                          >
                            Currency
                          </label>
                          <Input
                            id={currencyFieldId}
                            name={currencyFieldId}
                            value={reward.currency}
                            disabled={!rewardEditable}
                            onChange={(e) =>
                              updateReward(index, {
                                currency: e.target.value.toUpperCase(),
                              })
                            }
                          />
                        </div>
                      </>
                    )}
                    {rewardLocked ? (
                      <span className="rounded bg-gray-200 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-gray-600 uppercase dark:bg-white/[0.06] dark:text-gray-400">
                        Locked
                      </span>
                    ) : (
                      <ControlButton
                        role="secondary"
                        disabled={!canEditRewards}
                        onClick={() => removeReward(index)}
                      >
                        Remove
                      </ControlButton>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          {/*
            The add control sits directly under the rows it appends to, so
            the button is next to its own result. With nothing added yet it
            still reads before the empty state — there is no list for it to
            sit under, and an empty panel should lead with the action.
          */}
          <ControlButton
            role="secondary"
            disabled={!canEditRewards}
            onClick={addReward}
            className="mt-3 w-full border-dashed"
          >
            Add rank reward
          </ControlButton>

          {rewardDrafts.length === 0 && (
            <div className="mt-3 rounded-xl border border-gray-100 dark:border-gray-800">
              <NoData>No rank rewards configured for this campaign.</NoData>
            </div>
          )}

          {/*
            The prize pool as one number, and when it stops being editable.
            A rank list answers "what does 3rd get"; it does not answer
            "what is this month costing me", which is the figure an
            operator is actually approving.
          */}
          {stepperEnabled ? (
            <>
              {rewardDrafts.length > 0 ? (
                <div className="mt-4 flex items-baseline justify-between gap-4 border-t border-dashed border-gray-200 pt-4 dark:border-gray-800">
                  <span className="text-sm text-gray-500 dark:text-gray-400">
                    Total prize pool
                  </span>
                  <span className="text-2xl font-semibold text-gray-900 tabular-nums dark:text-white">
                    {sumRewardTotal(rewardsPayload.rewards)}
                  </span>
                </div>
              ) : null}
            </>
          ) : null}
        </section>
      )}
    </>
  );
}
