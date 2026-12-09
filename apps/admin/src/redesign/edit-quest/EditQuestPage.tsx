"use client";

import { QUEST_MEDIA_MAX_UPLOAD_BYTES } from "@gogocash/contracts";
import {
  type QueryClient,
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
import type {
  QuestEffectiveTasksResponse,
  ResponseQuestDate,
} from "@/types/quest";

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
import { describeError } from "../ui/errorCases";
import { isRefusal } from "../ui/refusal";
import { nextStageChangeAt } from "../rank-prizes/rankPrizesModel";
import EditQuestReadAgain from "./EditQuestReadAgain";
import EditQuestRewardsStep from "./EditQuestRewards";
import EditQuestTasksStep, { EDIT_QUEST_WRITES } from "./EditQuestTasks";
import {
  unreadWords,
  clearUnsure,
  heldNoticeShown,
  isRevisionConflict,
  noteUnread,
  noteUnsure,
  noteWriteFailure,
  resendRefused,
  readQuests,
  readQuestsAgain,
  questListReads,
  useQuestListReads,
  releaseWrite,
  settleWrites,
  useHeldWrite,
  useNeedsRead,
  useUnreadSaved,
  useUnsureWrite,
  type HeldWrite,
} from "./editQuestHeld";
import {
  CARD_LINE_MAX,
  QUEST_NAME_MAX,
  generalCampaignInput,
  generalChanged,
  generalScheduleChanged,
  generalFieldsMoved,
  generalFromQuest,
  generalLocks,
  generalOutcome,
  generalProblems,
  kindWords,
  questMoved,
  refusedCopyPassed,
  savedWords,
  withStoredSchedule,
  type EditQuestGeneral,
  type GeneralField,
  type GeneralLocks,
} from "./editQuestModel";
import { tasksLocks } from "./editQuestTasksModel";

const TITLE = "Edit quest";
/** The longest wait `setTimeout` takes (about 24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;
const IMAGE_TYPES: readonly ImageType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];
const SURFACES = ["hero", "howToEarn", "promo", "card"] as const;
const WRITE_KEY = [...EDIT_QUEST_WRITES, "general", "write"] as const;
const SUPER_ADMIN_ONLY =
  "Only a Super Admin with head-office scope can change a quest. You can read it here.";
const CAPS_MISSING =
  "The server did not say what this quest lets you change, so nothing can be changed here.";

/**
 * One request key per quest while the same change is retried, kept outside
 * the page so a retry after no answer sends the same key even after leaving
 * and coming back (rule 3). The API treats a repeated key as the same save.
 */
const campaignRequests = new Map<string, QuestCampaignRequest>();

/**
 * What each capabilities read answered for, per query client: the list's
 * revisions when the read began, and the config revision in the answer.
 */
type CapsNote = {
  campaign: number | undefined;
  config: number | undefined;
  answered: number | undefined;
  /** Which read this was, counted when it was sent (see capsAsked). */
  asked: number;
};
const capsNotes = new WeakMap<QueryClient, Map<string, CapsNote>>();
/**
 * How many capabilities reads have been sent, per query client and quest. A
 * start or end that passes records the count then: only a read sent after
 * it can open the steps, however late an earlier one answers (#7489
 * review). A count, not a clock, so two in the same millisecond still
 * differ (#7485 review).
 */
const capsAsks = new WeakMap<QueryClient, Map<string, number>>();

function capsAsked(queryClient: QueryClient, questId: string): number {
  return capsAsks.get(queryClient)?.get(questId) ?? 0;
}

/**
 * Reads the capabilities. The note is made when the answer comes back, so a
 * read still out leaves the older note, and the steps stay closed until it
 * lands.
 */
async function readCaps(
  queryClient: QueryClient,
  questId: string,
): Promise<QuestEffectiveTasksResponse> {
  const rows = queryClient.getQueryData<ResponseQuestDate[]>(questListQueryKey);
  const row = rows?.find((item) => item._id === questId);
  const asks = capsAsks.get(queryClient) ?? new Map<string, number>();
  capsAsks.set(queryClient, asks);
  const asked = (asks.get(questId) ?? 0) + 1;
  asks.set(questId, asked);
  const answer = await fetchQuestEffectiveTasks(questId);
  // A read sent after this one owns the note: an older answer landing last
  // must not replace it (#7489 review).
  if (asks.get(questId) !== asked) return answer;
  const notes = capsNotes.get(queryClient) ?? new Map<string, CapsNote>();
  capsNotes.set(queryClient, notes);
  notes.set(questId, {
    campaign: row?.campaign_revision,
    config: row?.config_revision,
    answered:
      typeof answer.config_revision === "number"
        ? answer.config_revision
        : undefined,
    asked,
  });
  return answer;
}

function capsNote(
  queryClient: QueryClient,
  questId: string,
): CapsNote | undefined {
  return capsNotes.get(queryClient)?.get(questId);
}

/** How the held-save line names the step that sent it. */
const HELD_STEP_WORDS: Record<HeldWrite["step"], string> = {
  general: "General",
  tasks: "task",
  rewards: "rewards",
};

/**
 * Edit quest: General, Tasks and Rewards (leftover-pages canvas, board 4,
 * approved 3 Dec 2026). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=edit-quest on
 * `/quest/<id>/edit`, by name only: a build with "all" keeps the classic
 * editor until the product decision on future revisions and backup-brand
 * switching, which only the classic editor has. Each step saves on its own,
 * one write at a time.
 *
 * General saves `PATCH /point/admin-quest/:id/campaign`
 * (`@Roles('superadmin')`): the name, card lines, dates, share links and
 * pictures, the same multipart body the classic editor sends. The quest's own
 * capabilities lock the dates and share links once it has started, and the
 * pictures when presentation is frozen. Tasks saves `.../tasks` and Rewards
 * `.../rewards`, each in its own step component.
 */

export default function EditQuestPage({ questId }: { questId: string }) {
  const { apiRole, can, canChangeGlobalSetting } = usePermissions();
  // A quest runs in every market: a head-office setting (#5326). A region
  // lead or a country Super Admin reads it only.
  const mayWrite =
    can("quest:manage") &&
    canChangeGlobalSetting === true &&
    isSuperadminApiRole(apiRole);

  const listQ = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
    // The save is built from this quest's revisions: read it fresh on every
    // visit, never from the 2-minute cache.
    refetchOnMount: "always",
    staleTime: 0,
  });
  // A save whose read left the quest out keeps its confirmed copy drawn,
  // with Read again and every write off, until a read lists it (#7485
  // review). A quest missing with no such save is the empty state.
  // The confirmed copy also wins while the list row is older than it: the
  // save's answer is newer than a read that has not caught up (CodeRabbit
  // on #7485). Writes stay off until the list has it (`useNeedsRead`).
  const unreadSaved = useUnreadSaved(questId);
  const quest =
    unreadSaved ?? listQ.data?.find((row) => row._id === questId) ?? null;
  // A save with no clear answer stays held while the list leaves its quest
  // out: the page says so and reads again, rather than the empty state that
  // reads as a removed quest (#7489 review).
  const heldForQuest = useHeldWrite(questId);
  const [heldRead, setHeldRead] = useState<
    "reading" | "missing" | "failed" | null
  >(null);
  const heldLineRef = useRef<HTMLParagraphElement>(null);
  // A read the server refuses (403) cannot list the quest by trying again:
  // the page shows its words with no Read again (#7489 review).
  const [heldRefusal, setHeldRefusal] = useState<{ error: unknown } | null>(
    null,
  );
  const heldRefusalRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (heldRefusal) heldRefusalRef.current?.focus();
  }, [heldRefusal]);
  const focusHeldCheck = useRef(false);
  useEffect(() => {
    if (!focusHeldCheck.current || quest === null) return;
    // The step's own held notice is up now: its Check takes focus.
    focusHeldCheck.current = false;
    document.querySelector<HTMLElement>("[data-held-check]")?.focus();
  });

  const queryClient = useQueryClient();
  const capsQ = useQuery({
    queryKey: questEffectiveTasksQueryKey(questId),
    queryFn: () => readCaps(queryClient, questId),
    enabled: mayWrite && quest !== null,
    refetchOnMount: "always",
    staleTime: 0,
  });
  // The capabilities and the list must answer for the same quest. A read of
  // the list alone (a Check, Read again) can bring a newer revision than the
  // capabilities were read on; someone's save between the two reads can
  // make the capabilities the newer. Either way nothing is written until the
  // older of the two is read again (#7485 review).
  const note = capsQ.isSuccess ? capsNote(queryClient, questId) : undefined;
  // The reads sent by the time the last start or end passed: until a read
  // sent after it answers, every write waits, so a slow read cannot leave a
  // change the quest just locked open to Save (#7485, #7489 review).
  const [capsDueAfter, setCapsDueAfter] = useState<number | null>(null);
  const capsBeforeStage =
    capsDueAfter !== null && (note?.asked ?? 0) <= capsDueAfter;
  const capsBehind =
    capsQ.isSuccess &&
    (note === undefined ||
      note.campaign !== quest?.campaign_revision ||
      note.config !== quest?.config_revision);
  // A row with no settings revision is at revision 0, as every save reads
  // it: an answer for revision 1 is then ahead of it (#7489 review).
  const listRevision = quest ? (quest.config_revision ?? 0) : undefined;
  const listBehind =
    note?.answered !== undefined &&
    listRevision !== undefined &&
    note.answered > listRevision;
  // An answer for an older revision than the list holds: its locks may be
  // out of date, so the steps stay closed and the capabilities are read
  // again (#7485 review).
  const answerBehind =
    note?.answered !== undefined &&
    listRevision !== undefined &&
    note.answered < listRevision;
  const refetchCaps = capsQ.refetch;
  const refetchList = listQ.refetch;
  // While the list leaves the quest out (the saved copy is drawn), its
  // revisions never match a capabilities note: wait for a list read that
  // has the quest rather than reading the capabilities in a loop (#7485
  // review).
  // The same while the list row is older than the saved copy drawn.
  const listed =
    unreadSaved === null &&
    (listQ.data?.some((row) => row._id === questId) ?? false);
  // The list is read again once for each answer that is ahead of it.
  const listAskedFor = useRef(0);
  const capsAskedFor = useRef({ at: 0, times: 0 });
  const stageAskedFor = useRef(0);
  useEffect(() => {
    if (listQ.isFetching || capsQ.isFetching) return;
    if (listBehind) {
      if (listAskedFor.current === capsQ.dataUpdatedAt) return;
      listAskedFor.current = capsQ.dataUpdatedAt;
      void refetchList();
      return;
    }
    if (capsBehind) {
      if (listed) void refetchCaps();
      return;
    }
    // A read sent before the start or end passed answered after it (the
    // query had no answer yet, so the stage timer could not restart it):
    // read once more, so the answer is for the quest as it is now.
    if (capsBeforeStage) {
      if (stageAskedFor.current === capsQ.dataUpdatedAt) return;
      stageAskedFor.current = capsQ.dataUpdatedAt;
      void refetchCaps();
      return;
    }
    // Read again a few times for each run of older answers, then wait for
    // Reload or the next read rather than polling for ever.
    if (answerBehind) {
      if (capsAskedFor.current.at === capsQ.dataUpdatedAt) return;
      if (capsAskedFor.current.times >= 3) return;
      capsAskedFor.current = {
        at: capsQ.dataUpdatedAt,
        times: capsAskedFor.current.times + 1,
      };
      void refetchCaps();
    } else if (capsQ.isSuccess) {
      capsAskedFor.current = { at: 0, times: 0 };
    }
  }, [
    answerBehind,
    capsBehind,
    capsBeforeStage,
    capsQ.isSuccess,
    listBehind,
    capsQ.isFetching,
    capsQ.dataUpdatedAt,
    listQ.isFetching,
    listed,
    refetchCaps,
    refetchList,
  ]);

  // The quest's start and end move what it lets you change: read the
  // capabilities again as each passes, while the page stays open (#7485
  // review).
  const [nowMs, setNowMs] = useState(() => Date.now());
  // After "Read the quest and its settings again", its words stay and take
  // focus while the button goes, so focus never drops to the page (#7485
  // review).
  const [syncAsked, setSyncAsked] = useState(false);
  const syncRef = useRef<HTMLParagraphElement>(null);
  const nextChange = quest ? nextStageChangeAt(quest, nowMs) : null;
  useEffect(() => {
    if (nextChange === null) return;
    const wait = Math.min(Math.max(nextChange - Date.now(), 0), MAX_TIMER_MS);
    const timer = setTimeout(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= nextChange) {
        setCapsDueAfter(capsAsked(queryClient, questId));
        void queryClient.invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(questId),
        });
      }
    }, wait);
    return () => clearTimeout(timer);
  }, [nextChange, nowMs, queryClient, questId]);

  const header = (
    <PageHeader
      title={TITLE}
      record={quest?.name?.trim() || null}
      icon="grid"
      tile="gold"
      subtitle="The quest's name, card lines, dates, pictures, tasks and rewards."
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
  } else if (!quest && heldForQuest) {
    const read = async () => {
      setHeldRead("reading");
      heldLineRef.current?.focus();
      const { rows, error } = await readQuests(queryClient);
      if (!rows && isRefusal(error)) {
        setHeldRead(null);
        setHeldRefusal({ error });
      } else if (!rows) setHeldRead("failed");
      else if (!rows.some((row) => row._id === questId)) setHeldRead("missing");
      else {
        focusHeldCheck.current = true;
        setHeldRead(null);
      }
    };
    const what = HELD_STEP_WORDS[heldForQuest.step];
    body = (
      <div className="flex flex-col items-start gap-2">
        <p
          ref={heldLineRef}
          tabIndex={-1}
          role="status"
          className="text-ggc-body text-ggc-ink m-0"
        >
          {heldRefusal
            ? `Your last ${what} save got no clear answer, so it may have gone through. It cannot be checked until a read lists the quest.`
            : heldRead === "reading"
              ? "Reading the quest again…"
              : heldRead === "failed"
                ? `The quest could not be read. Your last ${what} save got no clear answer, so it may have gone through. Read again in a moment.`
                : `Your last ${what} save got no clear answer, so it may have gone through. The quest ${heldRead === "missing" ? "was still not" : "is not"} in the list just read, so the save cannot be checked yet, and nothing can be saved until a read lists the quest.`}
        </p>
        {heldRefusal ? (
          <RefusalLine
            ref={heldRefusalRef}
            error={heldRefusal.error}
            about="Could not read the quest."
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          {heldRefusal ? null : (
            <Button
              type="button"
              variant="secondary"
              disabled={heldRead === "reading"}
              onClick={() => void read()}
            >
              Read the quest again
            </Button>
          )}
          <ButtonLink href="/quest" variant="secondary">
            Back to the quest list
          </ButtonLink>
        </div>
      </div>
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
    // A revisit draws the cached quest at once, but nothing is written from
    // it until this visit's own reads of the quest and its capabilities
    // have come back (#7489 review).
    const listFresh = listQ.isFetchedAfterMount && listQ.isSuccess;
    const capsPending =
      mayWrite &&
      !capsQ.isError &&
      (!(capsQ.isFetchedAfterMount && capsQ.isSuccess) ||
        capsBehind ||
        listBehind ||
        answerBehind ||
        capsBeforeStage);
    const capsError = capsQ.isError ? capsQ.error : null;
    const capsMissing = capsQ.isSuccess && !capsQ.data?.capabilities;
    // The list and the capabilities still answer for different revisions
    // once the automatic reads have stopped: say so, and let the operator
    // read both again without leaving the page or the draft (#7489 review).
    const outOfStep =
      mayWrite &&
      (listBehind || answerBehind) &&
      !listQ.isFetching &&
      !capsQ.isFetching;
    body = (
      <>
        {outOfStep || syncAsked ? (
          <div className="flex flex-col items-start gap-2">
            <p
              ref={syncRef}
              tabIndex={-1}
              role="status"
              className="text-ggc-body text-ggc-ink m-0"
            >
              {outOfStep
                ? "The quest and what it allows were read at different moments, so nothing can be saved yet. Read the quest again."
                : listQ.isFetching || capsQ.isFetching
                  ? "Reading the quest and its settings again…"
                  : listQ.isError || capsQ.isError
                    ? "The quest or its settings could not be read again."
                    : "The quest and its settings were read again."}
            </p>
            {outOfStep ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  capsAskedFor.current = { at: 0, times: 0 };
                  setSyncAsked(true);
                  syncRef.current?.focus();
                  void listQ.refetch();
                  void capsQ.refetch();
                }}
              >
                Read the quest and its settings again
              </Button>
            ) : null}
          </div>
        ) : null}
        {listQ.isError ? (
          isRefusal(listQ.error) ? (
            <div data-list-refusal>
              <RefusalLine
                error={listQ.error}
                about="Could not read the quest again."
              />
            </div>
          ) : (
            <StateBlock
              variant="read"
              what="the quest"
              shape="lines"
              count={1}
              label="Reading the quest again"
              error={listQ.isFetching ? null : listQ.error}
              onRetry={() => void listQ.refetch()}
            />
          )
        ) : null}
        <EditQuestReadAgain questId={quest._id} />
        <GeneralEditor
          key={quest._id}
          quest={quest}
          mayWrite={mayWrite}
          listFresh={listFresh}
          capsPending={capsPending}
          capsError={capsError}
          capsMissing={capsMissing}
          onCapsRetry={() => void capsQ.refetch()}
          locks={generalLocks(capsQ.data?.capabilities)}
        />
        <EditQuestTasksStep
          key={`tasks-${quest._id}`}
          quest={quest}
          editable={
            mayWrite &&
            listFresh &&
            !capsPending &&
            capsError === null &&
            !capsMissing
          }
          locks={tasksLocks(capsQ.data?.capabilities)}
          nowMs={nowMs}
          capabilities={capsQ.data?.capabilities}
        />
        <EditQuestRewardsStep
          key={`rewards-${quest._id}`}
          quest={quest}
          editable={
            mayWrite &&
            listFresh &&
            !capsPending &&
            capsError === null &&
            !capsMissing
          }
          capabilities={capsQ.data?.capabilities}
          revisionsEnabled={
            capsQ.data?.revision_workflow?.workflow_enabled === true
          }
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
  /** This visit's own read of the quest list has come back. */
  listFresh: boolean;
  capsPending: boolean;
  capsError: unknown;
  capsMissing: boolean;
  onCapsRetry: () => void;
  locks: GeneralLocks;
};

type GeneralWrite = HeldWrite<EditQuestGeneral>;

function GeneralEditor({
  quest,
  mayWrite,
  listFresh,
  capsPending,
  capsError,
  capsMissing,
  onCapsRetry,
  locks,
}: EditorProps) {
  const queryClient = useQueryClient();
  const idBase = useId();
  // A save with no clear answer is held outside the page (rule 9): while it
  // is, the fields show what was sent and every write on the quest is off.
  const held = useHeldWrite(quest._id);
  const heldHere = held?.step === "general" ? (held as GeneralWrite) : null;
  // A Check that found a new picture it cannot attribute keeps the change
  // and the doubt in the shared store, so a revisit shows both again.
  const unsureWrite = useUnsureWrite(quest._id);
  const unsureHere =
    unsureWrite?.step === "general" ? (unsureWrite as GeneralWrite) : null;
  // The draft is judged against the quest as it was opened. A re-read that
  // brings someone else's save follows it while nothing is typed; with an
  // edit in progress, saving waits until the admin starts from the latest.
  const [base, setBase] = useState(
    () => heldHere?.base ?? unsureHere?.base ?? quest,
  );
  const [draft, setDraft] = useState<EditQuestGeneral>(
    () => heldHere?.draft ?? unsureHere?.draft ?? generalFromQuest(quest),
  );
  // A save sent before a revisit can fail after it: the hold then appears
  // here, and the fields take what it sent, so what shows is what Send it
  // again sends (#7485 review).
  const [shownHeld, setShownHeld] = useState(heldHere);
  if (heldHere !== shownHeld) {
    setShownHeld(heldHere);
    if (heldHere) {
      setBase(heldHere.base);
      setDraft(heldHere.draft);
    }
  }
  const [attempted, setAttempted] = useState(false);
  // `unread` says to read the quest again; it shows only while that is still
  // so, and goes once a read holds the save (#7485 review).
  const [done, setDone] = useState<{
    key: number;
    text: string;
    unread?: string;
  } | null>(null);
  // The save went through but the list could not be read after it: every
  // write on the quest stays off until a read comes back, and the page
  // offers its own read, which never sends the save again.
  const needsRead = useNeedsRead(quest._id);
  // The save landed or not, but the page cannot tell whose picture is
  // stored now: it keeps the change and says so.
  const unsure = unsureHere !== null;
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<string | null>(null);
  const [focusOn, setFocusOn] = useState<
    "done" | "checked" | "stale" | "heading" | "refused" | "lost" | null
  >(null);
  // A Check or Reload read the server refused (403): trying it again cannot
  // change the answer, so there is no Check or Reload, and the save stays
  // held (#7489 review).
  const [refusedAt, setRefusedAt] = useState<{
    error: unknown;
    reads: number;
  } | null>(null);
  // A list read that lands after the refusal shows access is back: Check
  // and Reload return, and the save stays held (#7485 review).
  const listReads = useQuestListReads();
  const readRefused = refusedAt !== null && listReads <= refusedAt.reads;
  // The page already draws the list read's refusal: focus goes to it, so the
  // words are said once (#7485 review).
  const refusedRef = {
    get current() {
      return document.querySelector<HTMLElement>(
        "[data-list-refusal] [role='alert']",
      );
    },
  };
  const doneRef = useRef<HTMLDivElement>(null);
  const checkedRef = useRef<HTMLDivElement>(null);
  const staleRef = useRef<HTMLParagraphElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Stands in for a stale line that went, or will not come: the step's
  // heading takes focus only if focus went with the line or its Check;
  // wherever the admin has moved it, it stays (#7485 review).
  const lostRef = {
    get current() {
      const active = document.activeElement;
      return active instanceof HTMLElement && active !== document.body
        ? active
        : headingRef.current;
    },
  };
  useEffect(() => {
    if (focusOn === null) return;
    const target = {
      done: doneRef,
      checked: checkedRef,
      stale: staleRef,
      heading: headingRef,
      refused: refusedRef,
      lost: lostRef,
    }[focusOn].current;
    // The target can arrive a render later (the stale line waits for the
    // list read to reach the page): keep asking until it is there.
    if (!target) return;
    target.focus();
    setFocusOn(null);
  });

  const changed = generalChanged(draft, base);
  const moved = questMoved(base, quest);
  // A save that left this step's fields as they were (another admin's
  // Rewards or Tasks save, say) moves only the revisions: the edit carries on
  // from the latest. A held save keeps what it sent until it is settled.
  const ownFieldsMoved = generalFieldsMoved(base, quest);
  // Whether the stale line was drawn on the last render.
  const [staleShown, setStaleShown] = useState(false);
  if (moved && (!changed || !ownFieldsMoved) && held === null) {
    setBase(quest);
    if (!changed) setDraft(generalFromQuest(quest));
    // The stale line goes with this copy, or the one a Check asked to focus
    // is not coming: the wait for it ends here, so a later stale line never
    // takes focus unasked, and the heading takes focus if it was lost
    // (#7485 review).
    if (focusOn === "stale" || staleShown) setFocusOn("lost");
  }
  const staleCopy = moved && changed && ownFieldsMoved && held === null;

  const save = useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: async (sent: GeneralWrite) => {
      const input = generalCampaignInput(sent.base, sent.draft);
      const request = nextQuestCampaignRequest(
        campaignRequests.get(sent.base._id) ?? null,
        questCampaignFingerprint(input),
      );
      campaignRequests.set(sent.base._id, request);
      const saved = await saveQuestCampaign(
        buildQuestCampaignFormData({
          ...input,
          requestKey: request.requestKey,
        }),
      );
      campaignRequests.delete(sent.base._id);
      settleWrites(sent.base._id);
      // Read the quest and its capabilities again before saying it worked:
      // a schedule change rotates task identities on the server. The answer
      // to the save stands on its own: a failed read must not undo it.
      // The capabilities are read after the list, so they answer for the
      // revision the list now shows.
      const rows = await readQuestsAgain(queryClient);
      await queryClient
        .invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(sent.base._id),
        })
        .catch(() => undefined);
      return { saved, rows };
    },
    onMutate: () => {
      setDone(null);
      setChecked(null);
    },
    onError: (error, sent) => noteWriteFailure(sent.base._id, sent, error),
    onSuccess: ({ saved, rows }) => {
      const row = rows?.find((item) => item._id === saved._id) ?? null;
      // The list row only when it is at least as new as the save's answer.
      const latest = row && !questMoved(row, saved) ? row : saved;
      setBase(latest);
      setDraft(generalFromQuest(latest));
      setAttempted(false);
      // A read without the quest, or with an older copy of it, has not seen
      // this save: every write waits for a read that has (#7485 review).
      const readSaw = row !== null && !questMoved(row, saved);
      if (!readSaw) noteUnread(queryClient, latest._id, saved);
      setDone({
        key: Date.now(),
        text: savedWords(latest),
        ...(readSaw ? {} : { unread: unreadWords(rows !== null) }),
      });
      setFocusOn("done");
    },
  });

  // While this page's own save is still finishing, its follow-up read can
  // show the new copy before the step takes it as its base: that is not
  // someone else's save, so the warning waits until the write settles
  // (#7489 review).
  const stale = (staleCopy && !save.isPending) || unsure;
  if (stale !== staleShown) setStaleShown(stale);

  // A save refused for an older copy (409) would be refused again from the
  // same copy: Save stays off until a read moves the quest past it, then
  // Reload or Start again from the latest goes on (#7489 review).
  const onRefusedCopy =
    save.variables !== undefined &&
    isRevisionConflict(save.error) &&
    !refusedCopyPassed(save.variables, quest);

  const writing = useIsMutating({ mutationKey: EDIT_QUEST_WRITES }) > 0;
  // A rate limit or going offline resends on its own: keep the fields as
  // they were sent until it does.
  const waitingRetry =
    save.isError &&
    ["rateLimited", "offline"].includes(
      describeError(save.error, { op: "write" }).kind,
    );
  const capsKnown = !capsPending && capsError === null && !capsMissing;
  const editable = mayWrite && capsKnown && listFresh;
  const locked =
    writing || held !== null || needsRead || checking || waitingRetry;
  const scheduleOff = !editable || locks.schedule || locked;
  // A date or share link changed, and they locked since (the quest started
  // under the edit): the server would refuse the whole save. The name and
  // card lines can still go once those changes are undone (#7485 review).
  const scheduleStuck = locks.schedule && generalScheduleChanged(draft, base);
  const picturesOff = !editable || locks.pictures || locked;
  const textOff = !editable || locked;

  const problems = generalProblems(draft, base);
  const problemFor = (field: GeneralField) =>
    attempted
      ? (problems.find((problem) => problem.field === field)?.message ?? null)
      : null;
  const fieldId = (field: GeneralField) => `${idBase}-${field}`;

  function patch(next: Partial<EditQuestGeneral>) {
    setDraft((current) => ({ ...current, ...next }));
    setDone(null);
    setChecked(null);
  }

  function undoSchedule() {
    patch(withStoredSchedule(draft, base));
    setAttempted(false);
    // The notice and its button go: the step's heading takes focus.
    setFocusOn("heading");
  }

  // The server refused this draft (403): sending it again cannot change
  // that. Save stays off until the draft changes (#7489 review).
  const refusedDraft =
    save.variables !== undefined &&
    isRefusal(save.error) &&
    save.variables.draft === draft;

  function submit() {
    if (
      !editable ||
      locked ||
      stale ||
      onRefusedCopy ||
      refusedDraft ||
      !changed
    )
      return;
    setAttempted(true);
    if (scheduleStuck) {
      document.getElementById(`${idBase}-schedule`)?.focus();
      return;
    }
    const first = problems[0];
    if (first) {
      document.getElementById(fieldId(first.field))?.focus();
      return;
    }
    save.mutate({ step: "general", base, draft });
  }

  /**
   * Sends the held save again, exactly as it went: the same request key.
   * Only with today's permission, and never over a newer copy someone else
   * saved or one the page has not read.
   */
  // Sending again is a write on today's locks: a held save that changed a
  // date or share link that has locked since would be refused whole, so
  // only Check is offered for it (#7485 review).
  const heldScheduleStuck =
    heldHere !== null &&
    locks.schedule &&
    generalScheduleChanged(heldHere.draft, heldHere.base);
  const maySendAgain =
    editable &&
    !heldScheduleStuck &&
    // A resend the server refused (403) cannot go through by sending it
    // again: Check stays, Send again goes (#7489 review).
    !isRefusal(save.error) &&
    !resendRefused(heldHere);

  function sendAgain() {
    // A rate limit or offline wait calls this when it ends. With another
    // write out or held (the Tasks step's, say), it ends without sending
    // and the fields open again, rather than staying locked (#7485 review).
    const blocked =
      !maySendAgain ||
      checking ||
      writing ||
      needsRead ||
      (held !== null && held !== heldHere) ||
      (!heldHere && stale) ||
      // A refused save (a rate limit) went on revisions read since moved on
      // by another step's save: resending it would be refused as out of
      // date. The wait ends and the rebased draft waits for Save (#7485
      // review). A held save keeps its own body.
      (!heldHere &&
        save.variables !== undefined &&
        questMoved(save.variables.base, quest)) ||
      // Dates or share links that locked during the wait (the quest
      // started): the server would refuse the whole save. The wait ends so
      // Undo can put them back (#7485 review).
      (!heldHere &&
        save.variables !== undefined &&
        locks.schedule &&
        generalScheduleChanged(save.variables.draft, save.variables.base));
    if (blocked) {
      if (!heldHere && save.isError) save.reset();
      return;
    }
    const again = heldHere ?? save.variables;
    if (again) save.mutate(again);
  }

  /**
   * Settles a held save with a read made now. Only the save held when the
   * read began is released, so a newer unclear save stays held.
   */
  async function checkHeld() {
    const write = heldHere;
    if (!write || checking || writing) return;
    setChecking(true);
    const { rows, error } = await readQuests(queryClient);
    setChecking(false);
    if (!rows && isRefusal(error)) {
      setChecked(null);
      setRefusedAt({ error, reads: questListReads(queryClient) });
      setFocusOn("refused");
      return;
    }
    if (!rows) {
      setChecked(
        "The quest could not be read, so it is still not known whether the save went through. Check again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    const latest = rows.find((row) => row._id === write.base._id);
    if (!latest) {
      // A read without the quest says nothing about the save: keep it held.
      setChecked(
        "The quest was not in the list just read, so it is still not known whether the save went through. Check again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    const outcome = generalOutcome(write, latest);
    // The doubt is stored before the hold goes, so no render shows neither.
    if (outcome === "unsure") noteUnsure(write.base._id, write);
    releaseWrite(write.base._id, write);
    save.reset();
    if (outcome === "saved") {
      setBase(latest);
      setDraft(generalFromQuest(latest));
      setAttempted(false);
      setDone({ key: Date.now(), text: savedWords(latest) });
      setFocusOn("done");
      return;
    }
    setBase(write.base);
    setDraft(write.draft);
    if (outcome === "notSaved") {
      // The read shows the save had not landed when it ran, not that it
      // never can: a late one moves the revision, so a second save built on
      // the old one is refused, never applied twice.
      setChecked(
        "Your save was not in the quest just read. Your changes are still here, and Save sends them. If the first save lands meanwhile, the server refuses the second as out of date.",
      );
      setFocusOn("checked");
    } else {
      setFocusOn("stale");
    }
  }

  async function reload() {
    const { rows, error } = await readQuests(queryClient);
    if (!rows && isRefusal(error)) {
      setChecked(null);
      setRefusedAt({ error, reads: questListReads(queryClient) });
      setFocusOn("refused");
      return;
    }
    if (!rows) {
      setChecked(
        "The quest could not be read, so the fields still show the older copy. Reload again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    // The list must have moved past the copy the save was refused on, or a
    // Save would be refused the same way: the conflict stays (#7485 review).
    const row = rows.find((item) => item._id === quest._id);
    const refusedOn = save.variables;
    if (
      refusedOn &&
      isRevisionConflict(save.error) &&
      (!row || !refusedCopyPassed(refusedOn, row))
    ) {
      setChecked(
        "The quest just read is still the copy the save was refused on, so the change is not saved yet. Reload again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    setChecked(null);
    save.reset();
  }

  function startFromLatest() {
    clearUnsure(quest._id);
    setBase(quest);
    setDraft(generalFromQuest(quest));
    setAttempted(false);
    setChecked(null);
    save.reset();
    // The notice and its button go: focus the step's heading (#7484 review).
    setFocusOn("heading");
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
          {needsRead && done.unread ? ` ${done.unread}` : null}
        </Notice>
      ) : null}

      {checked ? (
        <Notice ref={checkedRef} tabIndex={-1} tone="rule">
          {checked}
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
      {mayWrite && capsMissing ? (
        <Notice tone="rule">{CAPS_MISSING}</Notice>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          General
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {`Kind: ${kindWords(quest)}. The kind is set when a quest is made and cannot change.`}
        </p>
        {editable && locks.schedule && !scheduleStuck ? (
          <Notice tone="rule">
            The quest has started, so its dates and share links are locked. The
            name and card lines can still change.
          </Notice>
        ) : null}
        {editable && scheduleStuck && held === null ? (
          <div className="flex flex-col items-start gap-2">
            <p
              id={`${idBase}-schedule`}
              tabIndex={-1}
              role="alert"
              className="text-ggc-body text-ggc-ink m-0"
            >
              The quest has started, so its dates and share links are locked,
              and your changes to them cannot be saved. Undo them to save the
              name and card lines.
            </p>
            <Button
              type="button"
              variant="secondary"
              disabled={locked}
              onClick={undoSchedule}
            >
              Undo the date and link changes
            </Button>
          </div>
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
        countAs="server"
        ids={{ th: fieldId("cardTh"), en: fieldId("cardEn") }}
        errors={{ th: problemFor("cardTh"), en: problemFor("cardEn") }}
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

      {heldHere && heldNoticeShown(save.error) ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-ggc-body text-ggc-ink m-0">
            Your last save got no clear answer, so it may have gone through. The
            fields show what was sent. Check before changing anything else.
          </p>
          <div className="flex flex-wrap gap-2">
            {readRefused ? null : (
              <Button
                data-held-check
                type="button"
                variant="secondary"
                disabled={checking || writing}
                onClick={() => void checkHeld()}
              >
                {checking ? "Checking…" : "Check if it was saved"}
              </Button>
            )}
            {maySendAgain ? (
              <Button
                type="button"
                variant="secondary"
                disabled={checking || writing}
                onClick={sendAgain}
              >
                Send it again
              </Button>
            ) : null}
          </div>
          {editable && heldScheduleStuck ? (
            <p className="text-ggc-body text-ggc-ink m-0">
              The quest has started since, so its dates and share links are
              locked and this save cannot be sent again. Check first; if it did
              not go through, undo the date and link changes and save.
            </p>
          ) : null}
        </div>
      ) : null}

      {stale ? (
        <div className="flex flex-col items-start gap-2">
          <p
            ref={staleRef}
            tabIndex={-1}
            role="alert"
            className="text-ggc-body text-ggc-ink m-0"
          >
            {unsure
              ? "The quest has a new picture since your save, and the page cannot tell whether it is yours or someone else's. Your changes are still here. Look at the quest as it is now before saving again."
              : "Someone else saved this quest while you were editing, and what is stored now is not your change."}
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
        // Try again is a resend: none for a held date change that has
        // locked since, where only Check can help (#7485 review). A rate
        // limit or offline wait still ends below.
        onRetry={
          maySendAgain && !stale
            ? sendAgain
            : waitingRetry
              ? () => save.reset()
              : undefined
        }
        onCheck={readRefused ? undefined : () => void checkHeld()}
        onReload={readRefused ? undefined : () => void reload()}
      />

      {mayWrite ? (
        <div className="border-ggc-line flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          <ButtonLink href="/quest" variant="secondary">
            Back to the quest list
          </ButtonLink>
          <Button
            type="submit"
            variant="primary"
            disabled={
              !editable ||
              locked ||
              stale ||
              onRefusedCopy ||
              refusedDraft ||
              !changed ||
              scheduleStuck
            }
          >
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
