"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState, type ChangeEvent } from "react";

import {
  decideHeldConversion,
  newIdempotencyKey,
  previewHeldConversion,
  type HeldConversionPreview,
  type HeldConversionRow,
} from "@/lib/api/moneyOperationsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import {
  chosenDecision,
  decisionButtonLabel,
  decisionDoneWords,
  decisionOptions,
  decisionRefusalWords,
  hasServerAnswer,
  type HeldDecisionKind,
} from "./heldModel";

/** The API's reason rule (MoneyOperationConfirmDto): 10 to 500 characters, trimmed. */
const REASON_MIN = 10;
const REASON_MAX = 500;

type Props = {
  row: HeldConversionRow;
  /** The decision went through: the page closes the panel and shows these words. */
  onDecided: (message: string) => void;
  /** The server answered a decide: the page re-reads the shared list key. */
  onListChanged: () => void;
};

/**
 * Board 1B's decision and board 1C (#4202 slice 2). Opening it asks for a
 * preview (POST .../held-conversions/preview): the summary says what Release
 * and Keep would do now, and its preview_token (15 minutes, this admin's own)
 * is what the decide must carry. A card the server refuses is off with the
 * server's reason (1C). The reason is required and the API saves it in
 * Platform activity. The tick only unlocks the button, which names the
 * decision. The decide (POST .../held-conversions/decide) sends exactly the
 * DTO's six fields; the API refuses any other.
 *
 * Retries: after any server answer (a 200 refusal or an HTTP error) the next
 * press is a new attempt with a new idempotency key and a new preview; after
 * no answer (the network failed) the retry keeps the key and the token, so the
 * server replays rather than acts twice. The reason stays in the box. Every
 * server answer re-reads the list.
 */
export default function HeldDecision({ row, onDecided, onListChanged }: Props) {
  const id = String(row.conversion_id);
  const groupId = useId();
  const [previewRound, setPreviewRound] = useState(0);
  const [picked, setPicked] = useState<HeldDecisionKind | null>(null);
  const [reason, setReason] = useState("");
  const [round, setRound] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  /** This attempt's idempotency key; cleared once the server has answered it. */
  const attemptKey = useRef<string | null>(null);

  const preview = useQuery({
    // Not under the list's key, so re-reading the list never re-previews.
    queryKey: ["held-decision-preview", id, previewRound],
    queryFn: () => previewHeldConversion(id),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const decide = useMutation({ mutationFn: decideHeldConversion });

  function submit(choice: HeldDecisionKind, token: string | null) {
    const trimmed = reason.trim();
    if (!token || trimmed.length < REASON_MIN) return;
    const key = attemptKey.current ?? newIdempotencyKey();
    attemptKey.current = key;
    setProblem(null);
    decide.mutate(
      {
        conversion_id: id,
        decision: choice,
        reason: trimmed,
        confirm: true,
        preview_token: token,
        idempotency_key: key,
      },
      {
        onSuccess: (result) => {
          // The server answered: the next press is a new attempt.
          attemptKey.current = null;
          onListChanged();
          if (result.operation_status === "completed") {
            onDecided(decisionDoneWords(id, choice, result));
            return;
          }
          setProblem(`Not done: ${decisionRefusalWords(result.reason)}.`);
          setRound((count) => count + 1);
          setPreviewRound((count) => count + 1);
        },
        onError: (error) => {
          if (hasServerAnswer(error)) {
            attemptKey.current = null;
            onListChanged();
            setPreviewRound((count) => count + 1);
          }
          setProblem(
            getApiErrorMessage(
              error,
              "The decision was not saved. Nothing was written.",
            ),
          );
          setRound((count) => count + 1);
        },
      },
    );
  }

  let body;
  if (preview.isError) {
    body = (
      <StateBlock
        variant="error"
        what="the decision"
        reason={getApiErrorMessage(preview.error, "The server did not answer.")}
        onRetry={() => setPreviewRound((count) => count + 1)}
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
        picked={picked}
        onPick={setPicked}
        reason={reason}
        onReason={setReason}
        busy={decide.isPending}
        resetKey={`${id}:${round}:${preview.data.preview_token ?? "none"}`}
        onSubmit={submit}
      />
    );
  }

  return (
    <DetailPanelSection title="Your decision">
      {problem ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {problem}
        </p>
      ) : null}
      {body}
    </DetailPanelSection>
  );
}

function DecisionForm({
  id,
  groupId,
  summary,
  token,
  picked,
  onPick,
  reason,
  onReason,
  busy,
  resetKey,
  onSubmit,
}: {
  id: string;
  groupId: string;
  summary: HeldConversionPreview;
  token: string | null;
  picked: HeldDecisionKind | null;
  onPick: (choice: HeldDecisionKind) => void;
  reason: string;
  onReason: (reason: string) => void;
  busy: boolean;
  resetKey: string;
  onSubmit: (choice: HeldDecisionKind, token: string | null) => void;
}) {
  const options = decisionOptions(summary);
  const choice = chosenDecision(picked, options);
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
                checked={on}
                disabled={option.disabled || busy}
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
      {choice ? (
        <>
          <FormField
            as="textarea"
            label="Reason"
            help="At least 10 characters. Saved in Platform activity."
            value={reason}
            maxLength={REASON_MAX}
            disabled={busy}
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
            disabled={busy || !token || reason.trim().length < REASON_MIN}
          />
        </>
      ) : (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Nothing to decide: this conversion is no longer an open hold.
        </p>
      )}
    </>
  );
}
