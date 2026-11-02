"use client";

import type { QuestTask, QuestTaskType } from "@/types/quest";

import BilingualFields from "../ui/BilingualFields";
import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import StatusPill from "../ui/StatusPill";
import { TASK_KIND_OPTIONS, taskKindLabel } from "./questTasksModel";

export type QuestTaskEditorProps = {
  task: QuestTask;
  open: boolean;
  mayWrite: boolean;
  onClose: () => void;
  onChange: (next: QuestTask) => void;
  onRemove: () => void;
  onSave: () => void;
  saving?: boolean;
  saveError?: string | null;
};

/**
 * Board 1B · A task on edit mode. Side panel with kind, brand/goal, points,
 * bilingual member wording, team notes, Remove / See as member / Save.
 */
export default function QuestTaskEditor({
  task,
  open,
  mayWrite,
  onClose,
  onChange,
  onRemove,
  onSave,
  saving = false,
  saveError = null,
}: QuestTaskEditorProps) {
  const isPartner = task.task_type === "partner_action";
  const offerId =
    typeof task.offer === "string" ? task.offer : (task.offer?._id ?? "");

  return (
    <DetailPanel
      open={open}
      onClose={onClose}
      title={taskKindLabel(task.task_type)}
      density="roomy"
      recordId={task.task_key}
      status={
        isPartner ? <StatusPill label="Sponsor" tone="info" /> : undefined
      }
      footer={
        <div className="flex flex-wrap gap-2">
          {mayWrite ? (
            <>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={onRemove}
              >
                Remove task
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={saving}
                onClick={onSave}
              >
                Save task
              </Button>
            </>
          ) : null}
          <Button type="button" variant="text" size="sm" disabled>
            See as member
          </Button>
        </div>
      }
    >
      <FormField
        as="select"
        label="Task kind"
        disabled={!mayWrite}
        value={task.task_type}
        options={TASK_KIND_OPTIONS.map((option) => ({
          value: option.value,
          label: option.label,
        }))}
        onChange={(event) =>
          onChange({
            ...task,
            task_type: event.target.value as QuestTaskType,
          })
        }
      />

      {task.task_type === "brand_purchase" ? (
        <FormField
          label="Brand"
          mono
          disabled={!mayWrite}
          value={offerId}
          onChange={(event) => onChange({ ...task, offer: event.target.value })}
        />
      ) : null}

      {task.task_type === "spend_target" ? (
        <FormField
          label="Spend target (THB)"
          type="number"
          disabled={!mayWrite}
          value={
            typeof task.target_thb_minor === "number"
              ? String(task.target_thb_minor / 100)
              : ""
          }
          onChange={(event) => {
            const baht = Number(event.target.value);
            onChange({
              ...task,
              target_thb_minor: Number.isFinite(baht)
                ? Math.round(baht * 100)
                : undefined,
            });
          }}
        />
      ) : null}

      {task.task_type === "friend_referral" ? (
        <FormField
          as="select"
          label="Complete invitation rule"
          disabled={!mayWrite}
          value={task.completion_rule ?? "account_created"}
          options={[
            { value: "account_created", label: "Friend joins" },
            {
              value: "first_earning_conversion",
              label: "Friend’s first earning",
            },
          ]}
          onChange={(event) =>
            onChange({
              ...task,
              completion_rule: event.target.value as
                "account_created" | "first_earning_conversion",
            })
          }
        />
      ) : null}

      {isPartner ? (
        <>
          <FormField
            label="Partner key"
            mono
            disabled={!mayWrite}
            value={task.partner_key ?? ""}
            onChange={(event) =>
              onChange({ ...task, partner_key: event.target.value })
            }
          />
          <FormField
            label="Action key"
            mono
            disabled={!mayWrite}
            value={task.action_key ?? ""}
            onChange={(event) =>
              onChange({ ...task, action_key: event.target.value })
            }
          />
        </>
      ) : null}

      <FormField
        label="Points"
        type="number"
        disabled={!mayWrite}
        value={String(task.points)}
        onChange={(event) =>
          onChange({ ...task, points: Number(event.target.value) || 0 })
        }
      />

      <BilingualFields
        label="What members see"
        languages={[{ code: "th" }, { code: "en" }]}
        value={{
          th: task.wording_th ?? "",
          en: task.wording_en ?? task.wording ?? "",
        }}
        onChange={(values) =>
          onChange({
            ...task,
            wording_th: values.th ?? "",
            wording_en: values.en ?? "",
            wording: values.en ?? "",
          })
        }
        disabled={!mayWrite}
        maxCharacters={140}
      />

      <FormField
        as="textarea"
        label="Team notes"
        disabled={!mayWrite}
        value={task.notes ?? ""}
        onChange={(event) => onChange({ ...task, notes: event.target.value })}
      />

      {saveError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {saveError}
        </p>
      ) : null}

      <p className="text-ggc-caption text-ggc-ink-muted">
        Waiting on the server
      </p>
    </DetailPanel>
  );
}
