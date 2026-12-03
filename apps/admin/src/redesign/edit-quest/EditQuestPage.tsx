"use client";

import { QUEST_MEDIA_MAX_UPLOAD_BYTES } from "@gogocash/contracts";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import {
  QUEST_BANNER_SURFACE_LABEL,
  questBannerFieldsForSurface,
} from "@/components/quest/questBannerFields";
import {
  buildQuestCampaignFormData,
  nextQuestCampaignRequest,
  questCampaignFingerprint,
  type QuestCampaignRequest,
} from "@/components/quest/questCampaignFormData";
import { BANGKOK_TIMEZONE_LABEL } from "@/components/quest/questDateTime";
import { usePermissions } from "@/hooks/usePermissions";
import {
  fetchAdminQuests,
  fetchQuestEffectiveTasks,
  questEffectiveTasksQueryKey,
  questListQueryKey,
  saveQuestCampaign,
} from "@/lib/query/questQueries";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { ResponseQuestDate } from "@/types/quest";

import PageHeader from "../PageHeader";
import BilingualFields from "../ui/BilingualFields";
import Button, { ButtonLink } from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import ImageUpload, { type ImageType } from "../ui/ImageUpload";
import Notice from "../ui/Notice";
import PageContainer from "../ui/PageContainer";
import RefusalLine from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import { isRefusal } from "../ui/refusal";
import EditQuestTasksStep, { EDIT_QUEST_WRITES } from "./EditQuestTasks";
import {
  CARD_LINE_MAX,
  QUEST_NAME_MAX,
  generalCampaignInput,
  generalChanged,
  generalFromQuest,
  generalLocks,
  generalProblems,
  kindWords,
  questMoved,
  savedWords,
  type EditQuestGeneral,
  type GeneralField,
  type GeneralLocks,
} from "./editQuestModel";
import { tasksLocks } from "./editQuestTasksModel";

const TITLE = "Edit quest";
const IMAGE_TYPES: readonly ImageType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];
const SURFACES = ["hero", "howToEarn", "promo", "card"] as const;
const WRITE_KEY = [...EDIT_QUEST_WRITES, "general", "write"] as const;
const SUPER_ADMIN_ONLY =
  "Only a Super Admin with head-office scope can change a quest. You can read it here.";

/**
 * One request key per quest while the same change is retried, kept outside
 * the page so a retry after no answer sends the same key even after leaving
 * and coming back (rule 3). The API treats a repeated key as the same save.
 */
const campaignRequests = new Map<string, QuestCampaignRequest>();

/**
 * Edit quest, General and Tasks steps (leftover-pages canvas, board 4,
 * approved 3 Dec 2026). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=edit-quest on
 * `/quest/<id>/edit`. Rewards follows in its own PR; the piece stays off
 * until all three land. Each step saves on its own, one write at a time.
 *
 * Saves `PATCH /point/admin-quest/:id/campaign` (`@Roles('superadmin')`): the
 * name, card lines, dates, share links and pictures, the same multipart body
 * the classic editor sends. The quest's own capabilities lock the dates and
 * share links once it has started, and the pictures when presentation is
 * frozen.
 */
export default function EditQuestPage({ questId }: { questId: string }) {
  const { apiRole, can, canMutateGlobal } = usePermissions();
  const mayWrite =
    can("quest:manage") &&
    (canMutateGlobal ?? true) &&
    isSuperadminApiRole(apiRole);

  const listQ = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
    // The save is built from this quest's revisions: read it fresh on every
    // visit, never from the 2-minute cache.
    refetchOnMount: "always",
    staleTime: 0,
  });
  const quest = listQ.data?.find((row) => row._id === questId) ?? null;

  const capsQ = useQuery({
    queryKey: questEffectiveTasksQueryKey(questId),
    queryFn: () => fetchQuestEffectiveTasks(questId),
    enabled: mayWrite && quest !== null,
    refetchOnMount: "always",
    staleTime: 0,
  });

  const header = (
    <PageHeader
      title={TITLE}
      record={quest?.name?.trim() || null}
      icon="grid"
      tile="gold"
      subtitle="The quest's name, card lines, dates, pictures and tasks."
    />
  );

  let body;
  if (listQ.isError && !listQ.data && isRefusal(listQ.error)) {
    body = (
      <RefusalLine error={listQ.error} about="Could not load the quest." />
    );
  } else if (!listQ.data) {
    body = (
      <StateBlock
        variant="read"
        what="the quest"
        shape="lines"
        count={6}
        label="Loading the quest"
        error={listQ.isError && !listQ.isFetching ? listQ.error : null}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else if (!quest) {
    body = (
      <StateBlock
        variant="empty"
        title="This quest is not in the list"
        text="It may have been removed, or the link is wrong."
        action={
          <ButtonLink href="/quest" variant="secondary">
            Back to the quest list
          </ButtonLink>
        }
      />
    );
  } else {
    const capsPending = mayWrite && capsQ.isPending;
    const capsError = capsQ.isError ? capsQ.error : null;
    body = (
      <>
        <GeneralEditor
          key={quest._id}
          quest={quest}
          mayWrite={mayWrite}
          capsPending={capsPending}
          capsError={capsError}
          onCapsRetry={() => void capsQ.refetch()}
          locks={generalLocks(capsQ.data?.capabilities)}
          onReread={() => listQ.refetch()}
        />
        <EditQuestTasksStep
          key={`tasks-${quest._id}`}
          quest={quest}
          editable={mayWrite && !capsPending && capsError === null}
          locks={tasksLocks(capsQ.data?.capabilities)}
          onReread={() => listQ.refetch()}
        />
      </>
    );
  }

  return (
    <PageContainer width="reading">
      {header}
      {!mayWrite ? <Notice tone="rule">{SUPER_ADMIN_ONLY}</Notice> : null}
      {body}
    </PageContainer>
  );
}

type EditorProps = {
  quest: ResponseQuestDate;
  mayWrite: boolean;
  capsPending: boolean;
  capsError: unknown;
  onCapsRetry: () => void;
  locks: GeneralLocks;
  onReread: () => Promise<unknown>;
};

function GeneralEditor({
  quest,
  mayWrite,
  capsPending,
  capsError,
  onCapsRetry,
  locks,
  onReread,
}: EditorProps) {
  const queryClient = useQueryClient();
  const idBase = useId();
  // The draft is judged against the quest as it was opened. A re-read that
  // brings someone else's save follows it while nothing is typed; with an
  // edit in progress, saving waits until the admin starts from the latest.
  const [base, setBase] = useState(quest);
  const [draft, setDraft] = useState<EditQuestGeneral>(() =>
    generalFromQuest(quest),
  );
  const [attempted, setAttempted] = useState(false);
  const [done, setDone] = useState<{ key: number; text: string } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  const changed = generalChanged(draft, base);
  const moved = questMoved(base, quest);
  // A save that left this step's fields as they were (the Tasks step's own,
  // say) moves only the revisions: the edit carries on from the latest.
  const ownFieldsMoved = generalChanged(generalFromQuest(base), quest);
  if (moved && (!changed || !ownFieldsMoved)) {
    setBase(quest);
    if (!changed) setDraft(generalFromQuest(quest));
  }
  const stale = moved && changed && ownFieldsMoved;

  // Any Edit quest write, this step's or another's: one at a time.
  const writing = useIsMutating({ mutationKey: EDIT_QUEST_WRITES }) > 0;
  const editable = mayWrite && !capsPending && capsError === null;
  const scheduleOff = !editable || locks.schedule || writing;
  const picturesOff = !editable || locks.pictures || writing;
  const textOff = !editable || writing;

  const problems = generalProblems(draft);
  const problemFor = (field: GeneralField) =>
    attempted
      ? (problems.find((problem) => problem.field === field)?.message ?? null)
      : null;
  const fieldId = (field: GeneralField) => `${idBase}-${field}`;

  const save = useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: async (from: ResponseQuestDate) => {
      const input = generalCampaignInput(from, draft);
      const request = nextQuestCampaignRequest(
        campaignRequests.get(from._id) ?? null,
        questCampaignFingerprint(input),
      );
      campaignRequests.set(from._id, request);
      const saved = await saveQuestCampaign(
        buildQuestCampaignFormData({
          ...input,
          requestKey: request.requestKey,
        }),
      );
      campaignRequests.delete(from._id);
      // Read the quest and its capabilities again before saying it worked:
      // a schedule change rotates task identities on the server.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: questListQueryKey }),
        queryClient.invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(from._id),
        }),
      ]);
      return saved;
    },
    onMutate: () => setDone(null),
    onSuccess: (saved) => {
      const latest =
        queryClient
          .getQueryData<ResponseQuestDate[]>(questListQueryKey)
          ?.find((row) => row._id === saved._id) ?? saved;
      setBase(latest);
      setDraft(generalFromQuest(latest));
      setAttempted(false);
      setDone({ key: Date.now(), text: savedWords(latest) });
    },
  });

  function patch(next: Partial<EditQuestGeneral>) {
    setDraft((current) => ({ ...current, ...next }));
    setDone(null);
  }

  function submit() {
    if (!editable || writing || stale || !changed) return;
    setAttempted(true);
    const first = problems[0];
    if (first) {
      document.getElementById(fieldId(first.field))?.focus();
      return;
    }
    save.mutate(base);
  }

  function startFromLatest() {
    setBase(quest);
    setDraft(generalFromQuest(quest));
    setAttempted(false);
    save.reset();
  }

  return (
    <form
      aria-label="General"
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {done ? (
        <Notice key={done.key} ref={doneRef} tabIndex={-1} tone="confirmation">
          {done.text}
        </Notice>
      ) : null}

      {mayWrite && capsError !== null ? (
        isRefusal(capsError) ? (
          <RefusalLine
            error={capsError}
            about="Could not read what this quest lets you change."
          />
        ) : (
          <StateBlock
            variant="read"
            what="what this quest lets you change"
            shape="lines"
            count={1}
            error={capsError}
            onRetry={onCapsRetry}
          />
        )
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          General
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {`Kind: ${kindWords(quest)}. The kind is set when a quest is made and cannot change.`}
        </p>
        {editable && locks.schedule ? (
          <Notice tone="rule">
            The quest has started, so its dates and share links are locked. The
            name and card lines can still change.
          </Notice>
        ) : null}
        {editable && locks.pictures ? (
          <Notice tone="rule">The pictures are locked for this quest.</Notice>
        ) : null}
      </section>

      <FormField
        id={fieldId("name")}
        label="Name"
        value={draft.name}
        disabled={textOff}
        state={problemFor("name") ? "invalid" : "default"}
        help={
          problemFor("name") ??
          `Team only, never shown to members. Up to ${QUEST_NAME_MAX} characters.`
        }
        onChange={(event) => patch({ name: event.target.value })}
      />

      <BilingualFields
        label="Card line"
        languages={[{ code: "th" }, { code: "en" }]}
        value={{ th: draft.cardTh, en: draft.cardEn }}
        maxCharacters={CARD_LINE_MAX}
        disabled={textOff}
        hint="Shown on the member's quest card."
        onChange={(next) =>
          patch({ cardTh: next.th ?? "", cardEn: next.en ?? "" })
        }
      />

      <div className="grid gap-3 md:grid-cols-2">
        <FormField
          id={fieldId("startDate")}
          label="Starts"
          type="datetime-local"
          value={draft.startDate}
          disabled={scheduleOff}
          state={problemFor("startDate") ? "invalid" : "default"}
          help={problemFor("startDate") ?? BANGKOK_TIMEZONE_LABEL}
          onChange={(event) => patch({ startDate: event.target.value })}
        />
        <FormField
          id={fieldId("endDate")}
          label="Ends"
          type="datetime-local"
          value={draft.endDate}
          disabled={scheduleOff}
          state={problemFor("endDate") ? "invalid" : "default"}
          help={problemFor("endDate") ?? BANGKOK_TIMEZONE_LABEL}
          onChange={(event) => patch({ endDate: event.target.value })}
        />
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          Share links
        </h2>
        <FormField
          label="Facebook page"
          optional
          value={draft.facebookPage}
          disabled={scheduleOff}
          onChange={(event) => patch({ facebookPage: event.target.value })}
        />
        <FormField
          label="Facebook post"
          optional
          value={draft.facebookPost}
          disabled={scheduleOff}
          onChange={(event) => patch({ facebookPost: event.target.value })}
        />
        <FormField
          label="LINE link"
          optional
          value={draft.line}
          disabled={scheduleOff}
          onChange={(event) => patch({ line: event.target.value })}
        />
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          Pictures
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          The stored pictures stay unless you pick a new one.
        </p>
        {SURFACES.map((surface) => (
          <div key={surface} className="flex flex-col gap-3">
            <h3 className="text-ggc-body text-ggc-ink m-0 font-bold">
              {QUEST_BANNER_SURFACE_LABEL[surface]}
            </h3>
            <div className="grid gap-3 md:grid-cols-2">
              {questBannerFieldsForSurface(surface).map((field) => {
                const stored = quest[field.slotKey];
                return (
                  <ImageUpload
                    key={field.slotKey}
                    label={field.label}
                    types={IMAGE_TYPES}
                    maxBytes={QUEST_MEDIA_MAX_UPLOAD_BYTES}
                    hint={
                      field.heightFlexible
                        ? `At least ${field.width} px wide`
                        : `${field.width} × ${field.height} px`
                    }
                    current={
                      typeof stored === "string" && stored
                        ? { src: stored, name: field.label }
                        : null
                    }
                    file={draft.banners[field.draftKey]}
                    disabled={picturesOff}
                    onFile={(file) =>
                      patch({
                        banners: { ...draft.banners, [field.draftKey]: file },
                      })
                    }
                  />
                );
              })}
            </div>
          </div>
        ))}
      </section>

      {stale ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-ggc-body text-ggc-ink m-0">
            Someone saved this quest while you were editing. Your changes were
            not saved.
          </p>
          <Button type="button" variant="secondary" onClick={startFromLatest}>
            Start again from the latest
          </Button>
        </div>
      ) : null}

      <ErrorLine
        error={save.error}
        op="write"
        about="Could not save the quest."
        onRetry={() => {
          if (save.variables) save.mutate(save.variables);
        }}
        onCheck={() =>
          void onReread().then(() => {
            save.reset();
          })
        }
        onReload={() =>
          void onReread().then(() => {
            save.reset();
          })
        }
      />

      {mayWrite ? (
        <div className="border-ggc-line flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          <ButtonLink href="/quest" variant="secondary">
            Back to the quest list
          </ButtonLink>
          <Button
            type="submit"
            variant="primary"
            disabled={!editable || writing || stale || !changed}
          >
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
