"use client";

import { QUEST_MEDIA_MAX_UPLOAD_BYTES } from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";

import {
  QUEST_BANNER_SURFACE_LABEL,
  questBannerFieldsForSurface,
} from "@/components/quest/questBannerFields";
import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import {
  questListQueryKey,
  questManagementCapabilitiesQueryKey,
} from "@/lib/query/questQueries";
import { formatMoney } from "@/redesign/format";

import PageHeader from "../PageHeader";
import BilingualFields from "../ui/BilingualFields";
import Button from "../ui/Button";
import FormField from "../ui/FormField";
import ImageUpload, { type ImageType } from "../ui/ImageUpload";
import { NumberedSteps } from "../ui/ProgressSteps";
import PageContainer from "../ui/PageContainer";
import StateBlock from "../ui/StateBlock";
import { fetchQuestManagementCapabilities } from "./createQuestApi";
import { FIXTURE_DIRECT_CREATE_OFF } from "./createQuestFixtures";
import { launchCreateQuest } from "./createQuestLaunch";
import {
  aboutStepReady,
  canLaunch,
  CREATE_QUEST_STEPS,
  CARD_LINE_MAX,
  emptyBrandTask,
  emptyCreateQuestDraft,
  missingRequiredPictureLabels,
  nameAfterStartChange,
  prizePoolThb,
  prizesStepReady,
  stepStateFor,
  tasksStepReady,
  type CreateQuestDraft,
  type CreateQuestStepId,
  MIN_TASKS,
} from "./createQuestModel";

const IMAGE_TYPES: readonly ImageType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];

const LOCK_LINE =
  "At the start, who can join, the dates, the tasks and the prizes lock. Card lines, pictures and share links can still change.";

/**
 * Create quest redesign (tab 59, #4249). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=create-quest.
 *
 * Boards: 1A about, 1B tasks, 1C prizes, 1D check and launch, 1E pictures missing.
 * Nothing saves until Launch. Launch posts the same three classic endpoints.
 */
export default function CreateQuestPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { apiRole, can, canMutateGlobal } = usePermissions();
  // Launch saves through `PATCH /point/admin-quest/:id/campaign|tasks|rewards`,
  // all `@Roles('superadmin')` with no permission way round, so only a
  // Super Admin may fill the steps (#6549), as in the classic editor.
  const mayWrite =
    can("quest:manage") &&
    (canMutateGlobal ?? true) &&
    isSuperadminApiRole(apiRole);

  const capsQ = useQuery({
    queryKey: questManagementCapabilitiesQueryKey,
    queryFn: fetchQuestManagementCapabilities,
    enabled: mayWrite,
  });

  const directCreate = mayWrite && capsQ.data?.direct_create_enabled === true;

  const [step, setStep] = useState<CreateQuestStepId>("about");
  const [draft, setDraft] = useState<CreateQuestDraft>(() =>
    emptyCreateQuestDraft(),
  );
  const [launchError, setLaunchError] = useState<string | null>(null);

  const launchMutation = useMutation({
    mutationFn: () => launchCreateQuest(draft),
    onSuccess: ({ questId }) => {
      setLaunchError(null);
      // The cached quest list lacks the new quest and is not refetched on
      // mount, so the editor would say "Quest not found". Drop it first.
      queryClient.removeQueries({ queryKey: questListQueryKey, exact: true });
      // /quest/<id> has no page; the quest's edit page is the one that opens.
      router.push(`/quest/${encodeURIComponent(questId)}/edit`);
    },
    onError: (error) => {
      // `launchCreateQuest` throws Errors carrying the server's words, which
      // getApiErrorMessage reads as they are; anything else gets the fallback.
      setLaunchError(getApiErrorMessage(error, "Could not launch"));
    },
  });

  const numbered = useMemo(
    () =>
      CREATE_QUEST_STEPS.map((row) => ({
        title: row.title,
        state: stepStateFor(row.id, step, draft),
      })),
    [draft, step],
  );

  const patch = useCallback((next: Partial<CreateQuestDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
  }, []);

  if (capsQ.isLoading && mayWrite) {
    return (
      <StateBlock
        variant="loading"
        shape="lines"
        label="Loading create quest"
      />
    );
  }

  if (mayWrite && capsQ.isSuccess && !directCreate) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title="Create quest"
          icon="plus"
          tile="plus"
          subtitle="Make next month's quest so it opens and closes by itself."
          sample
        />
        <p role="alert" className="text-ggc-body text-ggc-warning m-0">
          {FIXTURE_DIRECT_CREATE_OFF}
        </p>
        <Button variant="secondary" onClick={() => router.push("/quest")}>
          Back to quest list
        </Button>
      </div>
    );
  }

  return (
    <PageContainer
      width="reading"
      gap="tight"
      className="relative min-h-[calc(100dvh-10rem)]"
    >
      <PageHeader
        title="Create quest"
        icon="plus"
        tile="plus"
        subtitle="Make next month's quest (or a sponsor quest) so it opens and closes by itself. Nothing is saved until Launch."
        sample
      />

      <NumberedSteps
        label="Create quest steps"
        direction="across"
        steps={numbered}
      />

      {!mayWrite ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          You can read the steps. Only a Super Admin can launch a quest.
        </p>
      ) : null}

      {step === "about" ? (
        <AboutStep draft={draft} patch={patch} readOnly={!mayWrite} />
      ) : null}
      {step === "tasks" ? (
        <TasksStep draft={draft} patch={patch} readOnly={!mayWrite} />
      ) : null}
      {step === "prizes" ? (
        <PrizesStep draft={draft} patch={patch} readOnly={!mayWrite} />
      ) : null}
      {step === "launch" ? (
        <CreateQuestLaunchStep
          draft={draft}
          readOnly={!mayWrite}
          busy={launchMutation.isPending}
          error={launchError}
          onEdit={(target) => setStep(target)}
          onLaunch={() => {
            if (!mayWrite) return;
            launchMutation.mutate();
          }}
        />
      ) : null}

      <div className="border-ggc-line flex flex-wrap items-center justify-between gap-2 border-t pt-4">
        <Button
          type="button"
          variant="secondary"
          disabled={step === "about" || launchMutation.isPending}
          onClick={() => {
            const order = CREATE_QUEST_STEPS.map((row) => row.id);
            const index = order.indexOf(step);
            if (index > 0) setStep(order[index - 1]!);
          }}
        >
          Back
        </Button>
        {step !== "launch" ? (
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              const order = CREATE_QUEST_STEPS.map((row) => row.id);
              const index = order.indexOf(step);
              if (index < order.length - 1) setStep(order[index + 1]!);
            }}
          >
            {step === "about"
              ? "Next: tasks"
              : step === "tasks"
                ? "Next: prizes"
                : "Next: check and launch"}
          </Button>
        ) : null}
      </div>
    </PageContainer>
  );
}

function AboutStep({
  draft,
  patch,
  readOnly,
}: {
  draft: CreateQuestDraft;
  patch: (next: Partial<CreateQuestDraft>) => void;
  readOnly: boolean;
}) {
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">Kind</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {(
            [
              {
                value: "ggq" as const,
                title: "GoGoQuest monthly",
                text: "One at a time. Opens and closes by itself each month.",
              },
              {
                value: "sponsor" as const,
                title: "Sponsor quest",
                text: "Runs beside the monthly quest for a partner.",
              },
            ] as const
          ).map((choice) => {
            const selected = draft.kind === choice.value;
            return (
              <button
                key={choice.value}
                type="button"
                disabled={readOnly}
                aria-pressed={selected}
                onClick={() => patch({ kind: choice.value })}
                className={`rounded-ggc-xl border p-4 text-left ${
                  selected
                    ? "border-ggc-accent bg-ggc-accent-soft"
                    : "border-ggc-line bg-ggc-surface"
                }`}
              >
                <span className="text-ggc-body text-ggc-ink block font-bold">
                  {choice.title}
                </span>
                <span className="text-ggc-caption text-ggc-ink-muted mt-1 block">
                  {choice.text}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <FormField
        label="Name"
        value={draft.name}
        disabled={readOnly}
        help="Team only. Filled in from the start date."
        onChange={(event) => patch({ name: event.target.value })}
      />

      <BilingualFields
        label="Card line"
        languages={[{ code: "th" }, { code: "en" }]}
        value={{ th: draft.cardTh, en: draft.cardEn }}
        maxCharacters={CARD_LINE_MAX}
        disabled={readOnly}
        hint="Shown on the customer's quest card."
        onChange={(next) =>
          patch({ cardTh: next.th ?? "", cardEn: next.en ?? "" })
        }
      />

      <div className="grid gap-3 md:grid-cols-2">
        <FormField
          label="Starts"
          type="datetime-local"
          value={draft.startDate}
          disabled={readOnly}
          onChange={(event) => {
            const startDate = event.target.value;
            patch({
              startDate,
              name: nameAfterStartChange(draft, startDate),
            });
          }}
        />
        <FormField
          label="Ends"
          type="datetime-local"
          value={draft.endDate}
          disabled={readOnly}
          onChange={(event) => patch({ endDate: event.target.value })}
        />
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          Who can join
        </h2>
        <FormField
          as="select"
          label="Audience"
          options={[
            { value: "all", label: "All members" },
            { value: "membership_tiers", label: "Some tiers" },
          ]}
          value={draft.audience.kind}
          disabled={readOnly}
          onChange={(event) => {
            const kind = event.target.value;
            patch({
              audience:
                kind === "membership_tiers"
                  ? { kind: "membership_tiers", tier_ids: [] }
                  : { kind: "all" },
            });
          }}
        />
        <p className="text-ggc-caption text-ggc-ink-muted m-0">{LOCK_LINE}</p>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          Pictures
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Main and Left in Thai and English are required. Right is optional.
        </p>
        {(["hero", "howToEarn", "promo"] as const).map((surface) => (
          <div key={surface} className="flex flex-col gap-3">
            <h3 className="text-ggc-body text-ggc-ink m-0 font-bold">
              {QUEST_BANNER_SURFACE_LABEL[surface]}
            </h3>
            <div className="grid gap-3 md:grid-cols-2">
              {questBannerFieldsForSurface(surface).map((field) => (
                <ImageUpload
                  key={field.slotKey}
                  label={`${field.label}${field.required ? "" : " (optional)"}`}
                  types={IMAGE_TYPES}
                  maxBytes={QUEST_MEDIA_MAX_UPLOAD_BYTES}
                  hint={
                    field.heightFlexible
                      ? `At least ${field.width} px wide`
                      : `${field.width} × ${field.height} px`
                  }
                  file={draft.banners[field.draftKey]}
                  disabled={readOnly}
                  onFile={(file) =>
                    patch({
                      banners: { ...draft.banners, [field.draftKey]: file },
                    })
                  }
                />
              ))}
            </div>
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          Share links
        </h2>
        <FormField
          label="Facebook page"
          optional
          value={draft.facebookPage}
          disabled={readOnly}
          onChange={(event) => patch({ facebookPage: event.target.value })}
        />
        <FormField
          label="Facebook post"
          optional
          value={draft.facebookPost}
          disabled={readOnly}
          onChange={(event) => patch({ facebookPost: event.target.value })}
        />
        <FormField
          label="LINE link"
          optional
          value={draft.line}
          disabled={readOnly}
          onChange={(event) => patch({ line: event.target.value })}
        />
      </section>
    </div>
  );
}

function TasksStep({
  draft,
  patch,
  readOnly,
}: {
  draft: CreateQuestDraft;
  patch: (next: Partial<CreateQuestDraft>) => void;
  readOnly: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        At least {MIN_TASKS} brands to launch. {draft.tasks.length} so far.
      </p>
      {draft.tasks.map((task, index) => (
        <div
          key={task.clientId}
          className="border-ggc-line rounded-ggc-xl flex flex-col gap-3 border p-4"
        >
          <FormField
            label="Brand offer id"
            value={task.offer ?? ""}
            disabled={readOnly}
            onChange={(event) => {
              const tasks = draft.tasks.map((row, rowIndex) =>
                rowIndex === index
                  ? { ...row, offer: event.target.value }
                  : row,
              );
              patch({ tasks });
            }}
          />
          <FormField
            label="Points"
            inputMode="numeric"
            value={String(task.points)}
            disabled={readOnly}
            onChange={(event) => {
              const tasks = draft.tasks.map((row, rowIndex) =>
                rowIndex === index
                  ? { ...row, points: Number(event.target.value) || 0 }
                  : row,
              );
              patch({ tasks });
            }}
          />
          <BilingualFields
            label="Task title"
            languages={[
              { code: "th", optional: true },
              { code: "en", optional: true },
            ]}
            value={{ th: task.wording_th ?? "", en: task.wording_en ?? "" }}
            disabled={readOnly}
            onChange={(next) => {
              const tasks = draft.tasks.map((row, rowIndex) =>
                rowIndex === index
                  ? {
                      ...row,
                      wording_th: next.th ?? "",
                      wording_en: next.en ?? "",
                    }
                  : row,
              );
              patch({ tasks });
            }}
          />
          {!readOnly ? (
            <Button
              type="button"
              variant="textDanger"
              size="sm"
              onClick={() =>
                patch({
                  tasks: draft.tasks.filter(
                    (row) => row.clientId !== task.clientId,
                  ),
                })
              }
            >
              Remove task
            </Button>
          ) : null}
        </div>
      ))}
      {!readOnly ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() =>
            patch({
              tasks: [...draft.tasks, emptyBrandTask(draft.tasks.length)],
            })
          }
        >
          Add a brand
        </Button>
      ) : null}
      {!tasksStepReady(draft) ? (
        <p className="text-ggc-body text-ggc-warning m-0">
          Needs at least {MIN_TASKS} tasks · {draft.tasks.length} so far
        </p>
      ) : null}
    </div>
  );
}

function PrizesStep({
  draft,
  patch,
  readOnly,
}: {
  draft: CreateQuestDraft;
  patch: (next: Partial<CreateQuestDraft>) => void;
  readOnly: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Prize pool {formatMoney(prizePoolThb(draft.prizes), "THB")}. How they
        are paid: {draft.distribution.delayDays} days after the quest ends.
      </p>
      {draft.prizes.map((prize, index) => (
        <div
          key={prize.clientId}
          className="border-ggc-line rounded-ggc-xl grid gap-3 border p-4 md:grid-cols-3"
        >
          <FormField
            label="Rank"
            inputMode="numeric"
            value={String(prize.rank)}
            disabled={readOnly}
            onChange={(event) => {
              const prizes = draft.prizes.map((row, rowIndex) =>
                rowIndex === index
                  ? { ...row, rank: Number(event.target.value) || 1 }
                  : row,
              );
              patch({ prizes });
            }}
          />
          <FormField
            label="Prize (THB)"
            inputMode="numeric"
            value={String(prize.reward)}
            disabled={readOnly}
            onChange={(event) => {
              const prizes = draft.prizes.map((row, rowIndex) =>
                rowIndex === index
                  ? { ...row, reward: Number(event.target.value) || 0 }
                  : row,
              );
              patch({ prizes });
            }}
          />
          {!readOnly ? (
            <div className="flex items-end">
              <Button
                type="button"
                variant="textDanger"
                size="sm"
                onClick={() =>
                  patch({
                    prizes: draft.prizes.filter(
                      (row) => row.clientId !== prize.clientId,
                    ),
                  })
                }
              >
                Remove
              </Button>
            </div>
          ) : null}
        </div>
      ))}
      {!readOnly ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() =>
            patch({
              prizes: [
                ...draft.prizes,
                {
                  clientId: `prize-${draft.prizes.length + 1}`,
                  rank: draft.prizes.length + 1,
                  reward: 0,
                  currency: "THB",
                },
              ],
            })
          }
        >
          Add a rank
        </Button>
      ) : null}
      {!prizesStepReady(draft) ? (
        <p className="text-ggc-body text-ggc-warning m-0">
          Needs at least one funded prize rank
        </p>
      ) : null}
    </div>
  );
}

/** Exported for the refused-launch board test. */
export function CreateQuestLaunchStep({
  draft,
  readOnly,
  busy,
  error,
  onEdit,
  onLaunch,
}: {
  draft: CreateQuestDraft;
  readOnly: boolean;
  busy: boolean;
  error: string | null;
  onEdit: (step: CreateQuestStepId) => void;
  onLaunch: () => void;
}) {
  const missingPictures = missingRequiredPictureLabels(draft.banners);
  const picturesMissing = missingPictures.length > 0;
  const ready = canLaunch(draft);

  return (
    <div className="flex flex-col gap-5">
      <ReviewBlock
        title="About the quest"
        facts={[
          draft.kind === "sponsor" ? "Sponsor quest" : "GoGoQuest monthly",
          draft.name || "—",
          `${draft.startDate || "—"} → ${draft.endDate || "—"}`,
          draft.audience.kind === "all" ? "All members" : "Some tiers",
        ]}
        onEdit={() => onEdit("about")}
        readOnly={readOnly}
      />
      <ReviewBlock
        title="Tasks"
        facts={[`${draft.tasks.length} brands`]}
        onEdit={() => onEdit("tasks")}
        readOnly={readOnly}
      />
      <ReviewBlock
        title="Prizes"
        facts={[
          `${draft.prizes.length} ranks`,
          formatMoney(prizePoolThb(draft.prizes), "THB"),
        ]}
        onEdit={() => onEdit("prizes")}
        readOnly={readOnly}
      />

      <p className="text-ggc-caption text-ggc-ink-muted m-0">{LOCK_LINE}</p>

      {picturesMissing ? (
        <div role="alert" className="flex flex-col gap-2">
          <p className="text-ggc-body text-ggc-danger m-0 font-bold">
            Cannot launch: pictures missing
          </p>
          <p className="text-ggc-body text-ggc-ink m-0">
            Add {missingPictures.join(", ")} before Launch.
          </p>
        </div>
      ) : null}

      {!aboutStepReady(draft) && !picturesMissing ? (
        <p className="text-ggc-body text-ggc-warning m-0">
          Finish the about step before launch.
        </p>
      ) : null}
      {!tasksStepReady(draft) ? (
        <p className="text-ggc-body text-ggc-warning m-0">
          Add at least {MIN_TASKS} tasks before launch.
        </p>
      ) : null}
      {!prizesStepReady(draft) ? (
        <p className="text-ggc-body text-ggc-warning m-0">
          Add at least one funded prize before launch.
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}

      {!readOnly ? (
        <Button
          type="button"
          variant="primary"
          disabled={!ready || busy || picturesMissing}
          onClick={onLaunch}
          aria-label="Launch quest"
        >
          {busy ? "Launching…" : "Launch quest"}
        </Button>
      ) : null}
    </div>
  );
}

function ReviewBlock({
  title,
  facts,
  onEdit,
  readOnly,
}: {
  title: string;
  facts: string[];
  onEdit: () => void;
  readOnly: boolean;
}) {
  return (
    <section className="border-ggc-line rounded-ggc-xl flex flex-col gap-2 border p-4">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          {title}
        </h2>
        {!readOnly ? (
          <Button type="button" variant="text" size="sm" onClick={onEdit}>
            Edit
          </Button>
        ) : null}
      </div>
      <ul className="text-ggc-body text-ggc-ink m-0 flex list-none flex-col gap-1 p-0">
        {facts.map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
    </section>
  );
}
