import Input from "@/components/form/input/InputField";
import type { MembershipTier } from "@/types/adminModules";
import type { QuestAudience } from "@/types/quest";
import { isPositiveWholeNumber } from "./questTaskConfig";
import type { QuestTableModel } from "./useQuestTable";

/** Audience and the per-user caps. They belong to no single task. */
export function QuestTaskConfigFields({ model }: { model: QuestTableModel }) {
  const {
    canEditQuestEligibility,
    hasEnabledReferralTask,
    membershipTiers,
    membershipTiersQuery,
    referralCapLocked,
    revisionsEnabled,
    setTaskConfigDraft,
    taskConfigDraft,
  } = model;
  return (
    <div className="mb-4 grid gap-4 rounded-xl border border-gray-100 bg-gray-50 p-4 md:grid-cols-2 xl:grid-cols-4 dark:border-gray-800 dark:bg-white/[0.02]">
      <div>
        <label
          htmlFor="quest-task-audience"
          className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
        >
          Audience
        </label>
        <select
          id="quest-task-audience"
          aria-label="Quest audience"
          value={taskConfigDraft.audienceKind}
          disabled={!canEditQuestEligibility}
          onChange={(event) => {
            const audienceKind = event.currentTarget
              .value as QuestAudience["kind"];
            setTaskConfigDraft((current) => ({
              ...current,
              audienceKind,
            }));
          }}
          className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
        >
          <option value="all">All customers</option>
          <option value="membership_tiers">Membership tiers</option>
        </select>
      </div>
      {taskConfigDraft.audienceKind === "membership_tiers" && (
        <fieldset
          className="rounded-lg border border-gray-200 bg-white p-3 md:col-span-2 dark:border-gray-800 dark:bg-gray-900"
          aria-describedby="quest-task-tier-help"
        >
          <legend className="px-1 text-xs font-medium text-gray-500 dark:text-gray-400">
            Membership tiers
          </legend>
          <p
            id="quest-task-tier-help"
            className="mb-2 text-xs text-gray-500 dark:text-gray-400"
          >
            Select active tiers. Saved inactive tiers remain visible but cannot
            be newly selected.
          </p>
          {membershipTiersQuery.isLoading ? (
            <p role="status" className="text-sm text-gray-500">
              Loading membership tiers…
            </p>
          ) : membershipTiersQuery.isError ? (
            <div role="alert" className="text-sm text-red-600">
              <p>Could not load membership tiers.</p>
              <button
                type="button"
                className="mt-1 underline"
                onClick={() => void membershipTiersQuery.refetch()}
              >
                Retry tier loading
              </button>
            </div>
          ) : membershipTiers.length === 0 &&
            taskConfigDraft.tierIds.length === 0 ? (
            <p role="status" className="text-sm text-gray-500">
              No active membership tiers are available.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {[
                ...membershipTiers,
                ...taskConfigDraft.tierIds
                  .filter(
                    (tierId) =>
                      !membershipTiers.some((tier) => tier.id === tierId),
                  )
                  .map((tierId): MembershipTier => ({
                    id: tierId,
                    name: `Unavailable tier (${tierId})`,
                    description: "",
                    monthlyPrice: 0,
                    annualPrice: 0,
                    color: "#64748b",
                    icon: "star",
                    benefits: [],
                    cashbackRate: 0,
                    maxCashbackPerMonth: 0,
                    isActive: false,
                    memberCount: 0,
                  })),
              ].map((tier) => {
                const checked = taskConfigDraft.tierIds.includes(tier.id);
                const inactive = !tier.isActive;
                return (
                  <label
                    key={tier.id}
                    className="flex items-start gap-2 rounded-md border border-gray-100 px-2 py-2 text-sm dark:border-gray-800"
                  >
                    <input
                      type="checkbox"
                      name="quest-membership-tier"
                      value={tier.id}
                      checked={checked}
                      disabled={
                        !canEditQuestEligibility || (inactive && !checked)
                      }
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setTaskConfigDraft((current) => ({
                          ...current,
                          tierIds: checked
                            ? [...current.tierIds, tier.id]
                            : current.tierIds.filter(
                                (tierId) => tierId !== tier.id,
                              ),
                        }));
                      }}
                    />
                    <span>
                      {tier.name}
                      {inactive ? " (inactive)" : ""}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>
      )}
      <div>
        <label
          htmlFor="quest-task-max-awards"
          className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
        >
          Max awards per user
        </label>
        <p className="mb-1 text-xs text-gray-400 dark:text-gray-500">
          Does not apply to friend referral tasks — they use Max referrals per
          user.
        </p>
        <Input
          id="quest-task-max-awards"
          name="quest-task-max-awards"
          type="number"
          min="1"
          value={taskConfigDraft.maxAwardsPerUser}
          disabled={!canEditQuestEligibility}
          placeholder="No cap"
          onChange={(event) =>
            setTaskConfigDraft((current) => ({
              ...current,
              maxAwardsPerUser: event.target.value,
            }))
          }
        />
      </div>
      {/*
        #2819: back after #2565 removed it. The engine caps referral
        points per inviter again, and the API refuses a friend
        referral task without this number — so without the input no
        quest with a referral task could save at all.
      */}
      <div>
        <label
          htmlFor="quest-task-max-referrals"
          className="text-head-sm mb-1 block font-medium text-gray-600 dark:text-gray-400"
        >
          Max referrals per user
        </label>
        <p className="text-head-sm-desc mb-1 text-gray-600 dark:text-gray-400">
          {referralCapLocked
            ? revisionsEnabled
              ? "Locked: the cap can’t change after the quest starts. Create a future revision to use a different cap."
              : "Locked: the cap can’t change after the quest starts. Create a new quest to use a different cap."
            : "Friends each member can score points for. Required with a friend referral task; locks when the quest starts."}
        </p>
        <Input
          id="quest-task-max-referrals"
          name="quest-task-max-referrals"
          type="number"
          min="1"
          step="1"
          value={taskConfigDraft.maxReferralsPerUser}
          disabled={!canEditQuestEligibility}
          required={hasEnabledReferralTask}
          error={
            hasEnabledReferralTask &&
            canEditQuestEligibility &&
            !isPositiveWholeNumber(taskConfigDraft.maxReferralsPerUser)
          }
          placeholder={hasEnabledReferralTask ? "Required" : "No cap"}
          onChange={(event) =>
            setTaskConfigDraft((current) => ({
              ...current,
              maxReferralsPerUser: event.target.value,
            }))
          }
        />
      </div>
    </div>
  );
}
