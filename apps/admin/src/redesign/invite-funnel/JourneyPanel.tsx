"use client";

import {
  ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
  ADMIN_V2_INVITE_CODE_MAX_LENGTH,
  type AdminV2InviteCodeJourney,
  type AdminV2InviteCodeJourneysResponse,
} from "@gogocash/contracts";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import {
  cookieNote,
  emptyWords,
  friendItems,
  friendLine,
  friendsJoinedWords,
  noTimesWords,
  searchFailure,
  shownWords,
  stepItems,
} from "./inviteCodeJourneysModel";
import { deviceLabel } from "./inviteFunnelModel";
import { useInviteCodeJourneys } from "./useInviteCodeJourneys";

const SEARCH_HINT =
  "An invite code such as 4PLZ8N, or the inviter's member ID. Each search is logged as a member read.";

// The server lists friends in Thailand only (BE-19), so every sentence on
// this board names it, as board 1A's "Last 30 days · Thailand" does.
const BEFORE_SEARCH = `Search one invite code to see the friends in Thailand who joined through it in the last ${ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS} days, and each friend's steps.`;

/**
 * Board 1B, One friend's journey (#5402), in the 440px side panel: search one
 * invite code (or the inviter's member ID), list the friends who joined
 * through it, and open one friend's steps with their times. One read,
 * GET /admin/referral-funnel/journeys (BE-19, #4971: joined friends only,
 * Thailand only, every admin role).
 *
 * The search is a member read: the server logs each one, so the panel asks
 * only when the admin presses Search, and never writes, logs or keeps the
 * code or the friends' ids itself. They live in this panel's state and the
 * query's cache entry, both gone when the panel closes (see
 * useInviteCodeJourneys), never in the address or in storage.
 */
export default function JourneyPanel({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <DetailPanel
      open={open}
      title="One friend's journey"
      density="roomy"
      onClose={onClose}
      closeLabel="Close one friend's journey"
    >
      {/* Mounted only while the panel is open, so closing it drops the typed
          code, the answer and the friend shown. */}
      <JourneySearch />
    </DetailPanel>
  );
}

type FriendRow = { index: number; journey: AdminV2InviteCodeJourney };

function JourneySearch() {
  const stepsButtonIds = useId();
  const boxId = useId();
  const [draft, setDraft] = useState("");
  // The text last searched, as typed; null before the first search.
  const [code, setCode] = useState<string | null>(null);
  // The friend whose steps are open, by place in the answer.
  const [shown, setShown] = useState<number | null>(null);
  // The friend last open, whose View steps takes focus back on Back.
  const [lastShown, setLastShown] = useState<number | null>(null);
  const searchQ = useInviteCodeJourneys(code);

  // Read the searched code again, as the admin asked. A read already on its
  // way is joined, not dropped for a new one: the dropped request still
  // reaches the server, so a double-click would log two member reads
  // (#5416 review).
  const readAgain = () => {
    void searchQ.refetch({ cancelRefetch: false });
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = draft.trim();
    if (!next) return;
    setShown(null);
    setLastShown(null);
    // The same code again is a new read the admin asked for.
    if (next === code) {
      readAgain();
      return;
    }
    setCode(next);
  };

  const busy = code !== null && (searchQ.isPending || searchQ.isFetching);
  const failure =
    code !== null && !busy && searchQ.isError
      ? searchFailure(searchQ.error)
      : null;
  const answer =
    code !== null && !busy && !searchQ.isError ? searchQ.data : undefined;
  // A code that is not valid marks the box until its text changes.
  const invalidWords =
    failure?.kind === "invalid" && draft.trim() === code ? failure.words : null;
  const journey = answer && shown !== null ? answer.journeys[shown] : undefined;

  let body: ReactNode = null;
  if (code === null) {
    body = (
      <p className="text-ggc-body text-ggc-ink-muted m-0">{BEFORE_SEARCH}</p>
    );
  } else if (busy) {
    body = (
      <div aria-busy="true">
        <StateBlock
          variant="loading"
          shape="rows"
          count={3}
          label="Searching for the friends who joined through this code"
        />
      </div>
    );
  } else if (failure?.kind === "refused") {
    // A 403: the server's words, announced, and no Try again, since trying
    // again cannot change a refusal (#5363, as the page's own refusal).
    body = (
      <p role="alert" className="text-ggc-body text-ggc-ink-muted m-0">
        {failure.words}
      </p>
    );
  } else if (failure?.kind === "failed") {
    body = (
      <StateBlock
        variant="error"
        what="the friends for this code"
        reason={failure.words}
        onRetry={() => {
          // Try again leaves with the error block, so focus goes to the box
          // rather than falling to the page behind the panel (#5416 review).
          document.getElementById(boxId)?.focus();
          readAgain();
        }}
      />
    );
  } else if (answer && journey) {
    body = (
      <FriendJourney
        journey={journey}
        onBack={() => {
          setLastShown(shown);
          setShown(null);
        }}
      />
    );
  } else if (answer && answer.journeys.length > 0) {
    body = (
      <FriendsList
        answer={answer}
        idPrefix={stepsButtonIds}
        focusIndex={lastShown}
        onOpen={setShown}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <form
        role="search"
        aria-label="Invite code search"
        onSubmit={onSubmit}
        className="flex flex-wrap items-start gap-3"
      >
        <FormField
          id={boxId}
          className="min-w-0 flex-[1_1_240px]"
          label="Invite code"
          type="search"
          mono
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          maxLength={ADMIN_V2_INVITE_CODE_MAX_LENGTH}
          placeholder="Search an invite code"
          value={draft}
          state={invalidWords ? "invalid" : "default"}
          help={invalidWords ?? SEARCH_HINT}
          live
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" className="mt-[26px]">
          Search
        </Button>
      </form>
      {/* Always mounted and never display:none, so screen readers hear each
          answer's count, the first one too: a live region hidden while
          empty is often not announced when it fills (#5416 review). Empty,
          it is screen-reader-only, so it takes no room and no gap. */}
      <div
        role="status"
        className={answer ? "flex min-w-0 flex-col gap-1" : "sr-only"}
      >
        {answer ? <AnswerSummary answer={answer} /> : null}
      </div>
      {body}
    </div>
  );
}

/** The count as the server sends it, or no friend for this code. */
function AnswerSummary({
  answer,
}: {
  answer: AdminV2InviteCodeJourneysResponse;
}) {
  if (answer.journeys.length === 0) {
    const none = emptyWords(answer);
    return <StateBlock variant="empty" title={none.title} text={none.text} />;
  }
  const shown = shownWords(answer);
  return (
    <>
      <p className="text-ggc-body text-ggc-ink m-0 font-bold">
        {friendsJoinedWords(answer)}
      </p>
      {shown ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">{shown}</p>
      ) : null}
    </>
  );
}

function friendColumns(
  idPrefix: string,
  onOpen: (index: number) => void,
): DataTableColumn<FriendRow>[] {
  return [
    {
      key: "friend",
      header: "Friend",
      width: "minmax(0, 1fr)",
      cell: ({ journey }) => (
        <TextCell
          sub={friendLine(journey)}
          id={{
            value: journey.friend_id,
            copyLabel: `Copy member ID ${journey.friend_id}`,
          }}
          foot={cookieNote(journey) ?? undefined}
        >
          {`Joined ${formatDateTimeLine(journey.joined_at)}`}
        </TextCell>
      ),
    },
    {
      key: "steps",
      header: "Steps",
      hideHeader: true,
      width: "112px",
      align: "end",
      cell: ({ index, journey }) => (
        <Button
          id={`${idPrefix}-steps-${index}`}
          size="sm"
          variant="secondary"
          // Starts with the words it shows, so "click View steps" reaches it
          // by voice (WCAG 2.5.3, label in name).
          aria-label={`View steps of ${journey.friend_id} on ${deviceLabel(journey.device)}`}
          onClick={() => onOpen(index)}
        >
          View steps
        </Button>
      ),
    },
  ];
}

/** The friends who joined through the code, the latest join first. */
function FriendsList({
  answer,
  idPrefix,
  focusIndex,
  onOpen,
}: {
  answer: AdminV2InviteCodeJourneysResponse;
  idPrefix: string;
  /** Back from one friend: their View steps takes focus. */
  focusIndex: number | null;
  onOpen: (index: number) => void;
}) {
  useEffect(() => {
    if (focusIndex === null) return;
    document.getElementById(`${idPrefix}-steps-${focusIndex}`)?.focus();
  }, [idPrefix, focusIndex]);

  return (
    <DataTable
      title={`Friends who joined through ${answer.code}`}
      columns={friendColumns(idPrefix, onOpen)}
      rows={answer.journeys.map((journey, index) => ({ index, journey }))}
      rowKey={(row) => String(row.index)}
      minWidth={360}
      density="compact"
    />
  );
}

/** One friend's facts and every step with its time, from the same answer. */
function FriendJourney({
  journey,
  onBack,
}: {
  journey: AdminV2InviteCodeJourney;
  onBack: () => void;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  // The list's View steps is gone now, so focus starts on Back.
  useEffect(() => {
    backRef.current?.focus();
  }, []);
  const noTimes = noTimesWords(journey);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Button
        ref={backRef}
        variant="text"
        icon="arrowLeft"
        className="self-start"
        onClick={onBack}
      >
        Back to the friends
      </Button>
      <KeyValueList title="Friend" parts={[{ items: friendItems(journey) }]} />
      {noTimes ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">{noTimes}</p>
      ) : null}
      <KeyValueList
        title="Steps"
        labelWidth={170}
        parts={[{ items: stepItems(journey) }]}
      />
    </div>
  );
}
