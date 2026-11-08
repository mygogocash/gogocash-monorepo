"use client";

import {
  keepPreviousData,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";

import {
  decideHeldConversion,
  newIdempotencyKey,
  previewHeldConversion,
  type HeldConversionPreview,
  type HeldConversionRow,
} from "@/lib/api/moneyOperationsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Button from "../ui/Button";
import { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import { useKitPartOpen } from "../ui/MotionRoot";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import {
  DECISION_UNKNOWN,
  DECISION_UNKNOWN_CLOSED,
  chosenDecision,
  decisionButtonLabel,
  decisionDoneWords,
  decisionOptions,
  decisionOutcome,
  decisionRefusalWords,
  hasServerAnswer,
  nothingToDecideWords,
  PICK_A_DECISION,
  REASON_CLEARED,
  sameKeepNote,
  waitsForClickProofReread,
  type HeldDecisionKind,
  type UnknownDecision,
} from "./heldModel";

/** The API's reason rule (MoneyOperationConfirmDto): 10 to 500 characters, trimmed. */
const REASON_MIN = 10;
const REASON_MAX = 500;

/** Every decide carries this key, so a panel opened while one runs offers no second decision (#5218). */
const DECIDE_KEY = ["money-operations", "held-conversions", "decide"] as const;

/** The decide's body: exactly the DTO's six fields. */
type DecideBody = Parameters<typeof decideHeldConversion>[0];

/** Not under the list's key, so re-reading the list never re-previews. */
function previewKey(id: string) {
  return ["held-decision-preview", id] as const;
}

/**
 * The decision's preview (POST .../held-conversions/preview), with the Review
 * panel's facts (#5185, `include_review`). The panel's facts and the cards
 * read this one answer, so the click proof the tick confirms is the proof the
 * decision acts on (#5218). Kept only while the panel shows the row.
 *
 * A closed panel stays on the page while it slides out (#5709 M2). From its
 * close it lets go of the row's preview (review round 3 of PR #5748, M1): it
 * never reads it again and keeps drawing what it showed, and the preview,
 * with the member's facts, leaves memory at once. So a panel opened on the row
 * again within the exit reads its own preview, and a "read it again" after a
 * late answer reads it for that panel only, never for the one closing.
 */
export function useHeldPreview(id: string) {
  const queryClient = useQueryClient();
  const open = useKitPartOpen();
  const query = useQuery({
    queryKey: previewKey(id),
    queryFn: () => previewHeldConversion(id, { includeReview: true }),
    enabled: open,
    placeholderData: open ? undefined : keepPreviousData,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // Dropped once no open panel reads it: at the close, before the slide out
  // ends, and when the panel goes, before the cache's own sweep. An open
  // panel on the row keeps it (`inactive` only).
  useEffect(() => {
    if (open) return;
    queryClient.removeQueries({
      queryKey: previewKey(id),
      exact: true,
      type: "inactive",
    });
  }, [open, id, queryClient]);
  useEffect(
    () => () =>
      queryClient.removeQueries({
        queryKey: previewKey(id),
        exact: true,
        type: "inactive",
      }),
    [id, queryClient],
  );
  return query;
}

type Props = {
  row: HeldConversionRow;
  /** The decision went through: the page closes the panel and shows these words. */
  onDecided: (message: string) => void;
  /**
   * The server answered that the decision did not go through: the page shows
   * these words once no open panel shows them; `inPanel` says this panel did
   * (#5218).
   */
  onProblem?: (words: string, inPanel: boolean) => void;
  /**
   * No clear answer came (#5218): the decision may have been saved. The page
   * keeps these words for this row until it is settled; `inPanel` says this
   * panel shows its own line, `sent` which decision it was and its note.
   */
  onUnknown?: (words: string, inPanel: boolean, sent: UnknownDecision) => void;
  /**
   * A preview of this row loaded (#5218 r2): the page settles a "may have
   * been saved" line it makes moot (`unknownSettledBy`).
   */
  onPreviewed?: (summary: HeldConversionPreview) => void;
  /**
   * The server answered a decide: the page re-reads its list and the classic
   * panel's.
   */
  onListChanged: () => void;
};

/**
 * Board 1B's decision and board 1C (#4202 slice 2). The preview (POST
 * .../held-conversions/preview) says what Release and Keep would do now, and
 * its preview_token (15 minutes, this admin's own) is what the decide must
 * carry. A card the server refuses is off with the server's reason (1C). The
 * reason is required and the API saves it in Platform activity. The tick only
 * unlocks the button, which names the decision. The decide (POST
 * .../held-conversions/decide) sends exactly the DTO's six fields; the API
 * refuses any other.
 *
 * Retries (#5218): after an answer from the API (a 200 that says completed
 * or refused, or a 4xx) the next press is a new attempt with a new
 * idempotency key and a new preview, and the list is read again. After no
 * answer (the network failed, any 5xx, an edge 502 or 504, or a 200 that does
 * not say what happened) the decision may have been saved: the cards and the
 * reason lock, and the next press sends the same request, so the server
 * replays rather than acts twice. Closing the panel starts over, and a panel
 * opened on the row since reads the preview again before it unlocks, since
 * the one it shows was read while the decision ran. The outcome and the
 * re-read run from the mutation's own callbacks, which TanStack runs even
 * when the panel closed mid-flight.
 */
export default function HeldDecision({
  row,
  onDecided,
  onProblem = () => {},
  onUnknown = () => {},
  onPreviewed = () => {},
  onListChanged,
}: Props) {
  const id = String(row.conversion_id);
  const groupId = useId();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<HeldDecisionKind | null>(null);
  const [reason, setReason] = useState("");
  const [round, setRound] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  /** The decide sent with no answer yet; the next press sends it again. */
  const [unanswered, setUnanswered] = useState<DecideBody | null>(null);
  const problemRef = useRef<HTMLParagraphElement>(null);
  const partOpen = useKitPartOpen();
  /**
   * False once this panel closed: its outcome then shows on the page. Closed
   * from the moment it is closed, not when it leaves the page: a closed panel
   * slides out for a while still mounted (#5709 M2), and an answer that lands
   * then must not count as said in it (review round 3 of PR #5748, M1). Set in
   * the commit, so no answer reads an old value.
   */
  const open = useRef(false);
  const running = useIsMutating({ mutationKey: DECIDE_KEY }) > 0;

  useLayoutEffect(() => {
    open.current = partOpen;
    return () => {
      open.current = false;
    };
  }, [partOpen]);

  const preview = useHeldPreview(id);
  const previewAgain = () => {
    void queryClient.resetQueries({ queryKey: previewKey(id), exact: true });
  };

  /*
   * #5185 (founder decision, 7 Nov 2026): Try again after the server could
   * not read the click proof reads the preview again. The pressed button is
   * gone while it loads, so once the answer lands focus goes to what it
   * leaves to press: Release when it opened, Try again when the proof still
   * could not be read, or Could not load's Try again. Focus the admin moved
   * meanwhile stays where it is.
   */
  const bodyRef = useRef<HTMLDivElement>(null);
  const rereadPressed = useRef(false);
  const reread = () => {
    rereadPressed.current = true;
    previewAgain();
  };
  useEffect(() => {
    if (!rereadPressed.current || preview.isPending) return;
    rereadPressed.current = false;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const root = bodyRef.current;
    const target =
      root?.querySelector<HTMLElement>("[data-reread-focus]:not(:disabled)") ??
      root?.querySelector<HTMLElement>("button:not(:disabled)");
    target?.focus();
  }, [preview.isPending, preview.dataUpdatedAt, preview.errorUpdatedAt]);

  /**
   * No clear answer: keep the request for the retry and say it may have been
   * saved. A panel closed since has no retry; one opened on this row since
   * shows a preview read while the decision ran, so it is read again before
   * that panel unlocks (#5218).
   */
  function noAnswer(body: DecideBody) {
    setUnanswered(body);
    setProblem(DECISION_UNKNOWN);
    onUnknown(DECISION_UNKNOWN_CLOSED, open.current, {
      decision: body.decision,
      note: body.reason,
    });
    if (!open.current) previewAgain();
    setRound((count) => count + 1);
  }

  const decide = useMutation({
    mutationKey: DECIDE_KEY,
    mutationFn: decideHeldConversion,
    // On the hook, not on mutate(): TanStack runs these even after the panel
    // closed, so the outcome still reaches the page.
    onSuccess: (result, body) => {
      const outcome = decisionOutcome(result);
      if (outcome === "unknown") {
        noAnswer(body);
        return;
      }
      setUnanswered(null);
      if (outcome === "done") {
        onDecided(decisionDoneWords(id, body.decision, result));
        return;
      }
      const words = `Not done: ${decisionRefusalWords(result.reason)}.`;
      setProblem(words);
      onProblem(words, open.current);
      setRound((count) => count + 1);
      previewAgain();
    },
    onError: (error, body) => {
      if (!hasServerAnswer(error)) {
        noAnswer(body);
        return;
      }
      setUnanswered(null);
      const words = getApiErrorMessage(
        error,
        "The decision was not saved. Nothing was written.",
      );
      setProblem(words);
      onProblem(words, open.current);
      previewAgain();
      setRound((count) => count + 1);
    },
    // Every answer re-reads the list; no answer keeps it, and the panel too.
    onSettled: (result, error) => {
      const answered =
        result !== undefined
          ? decisionOutcome(result) !== "unknown"
          : hasServerAnswer(error);
      if (answered) onListChanged();
    },
  });

  // After an outcome the button may be gone while a fresh preview loads:
  // focus goes to the problem line, inside the panel (#5218).
  useEffect(() => {
    if (round > 0) problemRef.current?.focus();
  }, [round]);

  function submit(choice: HeldDecisionKind, token: string | null) {
    const trimmed = reason.trim();
    if (!token || trimmed.length < REASON_MIN) return;
    setProblem(null);
    decide.mutate(
      unanswered ?? {
        conversion_id: id,
        decision: choice,
        reason: trimmed,
        confirm: true,
        preview_token: token,
        idempotency_key: newIdempotencyKey(),
      },
    );
  }

  const summary = preview.data?.summary;
  // #5218 round 3: when the Keep card turns into Update note (the row was
  // kept since), the admin's earlier pick no longer means what they chose.
  const noteMode = summary?.keep.note_only === true;
  const [pickedFor, setPickedFor] = useState(noteMode);
  if (summary && noteMode !== pickedFor) {
    setPickedFor(noteMode);
    setPicked(null);
  }
  const options = summary ? decisionOptions(summary) : [];
  const choice = chosenDecision(
    summary && noteMode !== pickedFor ? null : picked,
    options,
  );
  // The reason is typed for one decision (#5218 r2, M1): when the chosen
  // decision changes, by the admin's pick or because the server turned the
  // pick off, the reason starts empty, so a Keep's reason never goes out
  // with a Release. Adjusted while rendering, so no frame shows the old text.
  const [reasonFor, setReasonFor] = useState<HeldDecisionKind | null>(null);
  /**
   * Whether the last change of decision emptied a reason the admin typed
   * (#5218 round 3 delta, L2). Set again on every change, so it never outlives
   * the change that caused it. It is said only while no card is chosen, which
   * an admin's own pick never causes.
   */
  const [cleared, setCleared] = useState(false);
  if (summary && choice !== reasonFor) {
    setReasonFor(choice);
    setCleared(reason.trim() !== "");
    setReason("");
  }

  // Each preview that loads tells the page, which may settle a line (#5218
  // r2): once per answer, through the latest callback.
  const previewed = useRef(onPreviewed);
  useEffect(() => {
    previewed.current = onPreviewed;
  });
  useEffect(() => {
    if (summary) previewed.current(summary);
  }, [summary]);

  const busy = decide.isPending || running;
  let body;
  if (preview.isError) {
    body = (
      <StateBlock
        variant="error"
        what="the decision"
        reason={getApiErrorMessage(preview.error, "The server did not answer.")}
        onRetry={previewAgain}
      />
    );
  } else if (preview.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={3}
        label="Loading the decision"
      />
    );
  } else {
    body = (
      <DecisionForm
        id={id}
        groupId={groupId}
        summary={preview.data.summary}
        token={preview.data.preview_token ?? null}
        options={options}
        choice={choice}
        onPick={setPicked}
        reason={reason}
        onReason={setReason}
        cleared={cleared}
        busy={busy}
        locked={unanswered !== null}
        resetKey={`${id}:${round}:${preview.data.preview_token ?? "none"}`}
        onSubmit={submit}
        onReread={reread}
      />
    );
  }

  return (
    <DetailPanelSection title="Your decision">
      {problem ? (
        <p
          ref={problemRef}
          tabIndex={-1}
          role="alert"
          className="text-ggc-body text-ggc-danger m-0"
        >
          {problem}
        </p>
      ) : null}
      <div ref={bodyRef} className="contents">
        {body}
      </div>
    </DetailPanelSection>
  );
}

function DecisionForm({
  id,
  groupId,
  summary,
  token,
  options,
  choice,
  onPick,
  reason,
  onReason,
  cleared,
  busy,
  locked,
  resetKey,
  onSubmit,
  onReread,
}: {
  id: string;
  groupId: string;
  summary: HeldConversionPreview;
  token: string | null;
  options: ReturnType<typeof decisionOptions>;
  /** `chosenDecision`: null until the admin picks, when Keep is off. */
  choice: HeldDecisionKind | null;
  onPick: (choice: HeldDecisionKind) => void;
  reason: string;
  onReason: (reason: string) => void;
  /** The panel emptied a typed reason by itself (#5218 round 3 delta). */
  cleared: boolean;
  busy: boolean;
  /** A decide went out with no answer: the cards and the reason stay as sent. */
  locked: boolean;
  resetKey: string;
  onSubmit: (choice: HeldDecisionKind, token: string | null) => void;
  /** Reads the preview again (#5185): offered while the click proof could not be read. */
  onReread: () => void;
}) {
  const open = options.some((option) => !option.disabled);
  // #5218 round 3: the chosen card is Update note on a kept row.
  const noteOnly =
    choice === "keep" &&
    options.some((option) => option.key === "keep" && option.noteOnly);
  return (
    <>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="sr-only">Release or keep on hold</legend>
        {options.map((option) => {
          const on = option.key === choice;
          const helpId = `${groupId}-${option.key}`;
          return (
            <label
              key={option.key}
              className={`rounded-ggc-lg flex gap-3 border px-3.5 py-3 ${
                on
                  ? "border-ggc-accent bg-ggc-accent-tint"
                  : "border-ggc-line bg-ggc-surface"
              } ${option.disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
            >
              <input
                type="radio"
                name={`held-decision-${id}`}
                aria-label={option.label}
                aria-describedby={helpId}
                // #5185: where focus lands when a re-read opens Release.
                data-reread-focus={option.key === "release" ? "" : undefined}
                checked={on}
                disabled={option.disabled || busy || locked}
                onChange={() => onPick(option.key)}
                className="accent-ggc-accent m-0 mt-0.5 size-4 shrink-0 cursor-[inherit]"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-ggc-body text-ggc-ink font-bold">
                  {option.label}
                </span>
                <span id={helpId} className="text-ggc-body text-ggc-ink-muted">
                  {option.help}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {waitsForClickProofReread(summary) ? (
        // #5185 (founder decision, 7 Nov 2026): Release stays off until a
        // re-read works; the Release card above says why, in the words this
        // button is described by.
        <div>
          <Button
            variant="secondary"
            data-reread-focus=""
            aria-describedby={`${groupId}-release`}
            disabled={busy || locked}
            onClick={onReread}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {choice ? (
        <>
          <FormField
            as="textarea"
            label={noteOnly ? "Note" : "Reason"}
            help={
              noteOnly
                ? "At least 10 characters, and different from the current note. Saved in Platform activity."
                : "At least 10 characters. Saved in Platform activity."
            }
            value={reason}
            maxLength={REASON_MAX}
            disabled={busy || locked}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
              onReason(event.target.value)
            }
          />
          <TickConfirm
            mode="unlocks"
            text="I read the click proof above"
            actionLabel={decisionButtonLabel(choice, summary)}
            onAction={() => onSubmit(choice, token)}
            resetKey={`${resetKey}:${choice}`}
            disabled={
              busy ||
              !token ||
              reason.trim().length < REASON_MIN ||
              sameKeepNote(summary, reason)
            }
          />
        </>
      ) : (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {open
            ? cleared
              ? REASON_CLEARED
              : PICK_A_DECISION
            : nothingToDecideWords(summary)}
        </p>
      )}
    </>
  );
}
