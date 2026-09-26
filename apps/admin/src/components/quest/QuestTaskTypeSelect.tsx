"use client";

import type { QuestTaskType } from "@/types/quest";

const TASK_TYPE_OPTIONS: Array<{ value: QuestTaskType; label: string }> = [
  { value: "friend_referral", label: "Friend referral" },
  { value: "spend_target", label: "Reach spend amount" },
  { value: "brand_purchase", label: "Push on brand" },
  { value: "partner_action", label: "Partner action (S2S attested)" },
];

export function QuestTaskTypeSelect({
  id,
  value,
  disabled = false,
  referralTaken = false,
  onChange,
}: {
  id: string;
  value: QuestTaskType | null;
  disabled?: boolean;
  /**
   * Another enabled task on this quest is already a friend referral. #2819:
   * two would each pay for the same friend, and the API refuses the second
   * (QUEST_REFERRAL_TASK_DUPLICATE), so the option is offered once per quest.
   */
  referralTaken?: boolean;
  onChange: (value: QuestTaskType) => void;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
      >
        Task type
      </label>
      <select
        id={id}
        aria-label="Task type"
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => {
          if (event.currentTarget.value) {
            onChange(event.currentTarget.value as QuestTaskType);
          }
        }}
        className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
      >
        <option value="">Choose task type</option>
        {TASK_TYPE_OPTIONS.map((option) => {
          const taken = option.value === "friend_referral" && referralTaken;
          return (
            <option key={option.value} value={option.value} disabled={taken}>
              {taken ? `${option.label} (one per quest)` : option.label}
            </option>
          );
        })}
      </select>
    </div>
  );
}
