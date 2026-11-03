"use client";

import type { AdminV2MemberLookupHit } from "@gogocash/contracts";
import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type Ref,
} from "react";

import { decideReferralClaim } from "@/lib/api/adminModulesApi";
import {
  friendlyStatusMessage,
  getApiErrorMessage,
} from "@/lib/getApiErrorMessage";
import type { ReferralClaim } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import MemberCell from "../ui/MemberCell";
import MemberLookupField from "../ui/MemberLookupField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { holdClaim, type HeldClaim } from "./claimHolds";
import {
  APPROVED_DONE,
  APPROVE_EFFECT,
  APPROVE_FROZEN_NOTE,
  CLAIMS_QUERY_ROOT,
  DECISION_UNKNOWN,
  DECISION_UNKNOWN_READ,
  REASON_MAX_LENGTH,
  REJECTED_DONE,
  REJECT_EFFECT,
  VIEWER_NOTE,
  answerStatus,
  claimAge,
  decidedByWords,
  decisionBody,
  evidenceWords,
  inviterWord,
  isRefusal,
  isWaiting,
  namedBy,
  refusalWords,
  type ClaimAge,
  type DecisionBody,
} from "./inviteClaimsModel";

/**
 * D3 (#3667): the kit's MemberCell, the username over the user ID; with no
 * username, the user ID alone with "Copy user ID". A member with no user ID
 * shows the username, else the dash.
 */
export function MemberName({ name, id }: { name: string; id: string }) {
  if (id) return <MemberCell name={name} id={id} />;
  return (
    <span className="text-ggc-body text-ggc-ink-muted">
      {name.trim() || EMPTY_VALUE}
    </span>
  );
}

/** A waiting claim's age: amber after 3 days (decision 2 on #4236). */
export function AgePill({ age, prefix }: { age: ClaimAge; prefix?: string }) {
  return (
    <StatusPill
      label={prefix ? `${prefix} ${age.words.toLowerCase()}` : age.words}
      tone={age.amber ? "warning" : "neutral"}
    />
  );
}

/**
 * A decision's refusal or failure in words: an alert that can take focus, so
 * focus lands on the words and never falls to the page body.
 */
export function AlertLine({
  text,
  ref,
}: {
  text: string;
  ref?: Ref<HTMLParagraphElement>;
}) {
  return (
    <p
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="text-ggc-body text-ggc-danger m-0"
    >
      {text}
    </p>
  );
}

function ClaimPill({ claim }: { claim: ReferralClaim }) {
  if (claim.status === "approved") return <StatusPill status="Approved" />;
  if (claim.status === "rejected") return <StatusPill status="Rejected" />;
  return <StatusPill status="Waiting" />;
}

/**
 * What came back for a decision: settled one way, refused in words (a 200
 * refusal or a 4xx, nothing saved), or no clear answer (a 5xx, an edge 502
 * or 504, a network failure, or a 200 the page cannot read: it may have been
 * saved).
 */
export type ClaimAnswer =
  | { kind: "settled"; outcome: "approved" | "rejected" }
  | { kind: "words"; text: string }
  | { kind: "unknown" };

/** The words of an answer the open panel shows; a new object for every answer, so focus moves to them. */
export type ClaimWords = { text: string; n: number };

type Props = {
  /** The claim open in the panel, as the latest list read has it; null closes it. */
  claim: ReferralClaim | null;
  canDecide: boolean;
  /** The time ages count from: the page's latest list read. */
  nowMs: number;
  /** The last refusal or failure of the open claim, answered while its panel was open. */
  words: ClaimWords | null;
  /**
   * The claim is held after its last decision's answer: no clear answer, or
   * a settled one. `locked` keeps the decision off until a list read sent
   * after that answer still lists the claim.
   */
  held: { locked: boolean; outcome: HeldClaim["outcome"] } | null;
  onClose: () => void;
  /**
   * The server answered a decision, even one whose panel has closed since:
   * the page closes the panel on a settled answer and says what happened.
   */
  onAnswered: (claim: ReferralClaim, answer: ClaimAnswer) => void;
};

/**
 * Board 1B Review in the 440px side panel: the claim, the account found (or
 * the member lookup for a claim no account matched), and the decision. 1C
 * Reject with a reason and 1D a refusal happen inside it. The panel itself
 * never remounts, so it keeps the opener for the focus it hands back.
 */
export default function ClaimReviewPanel({
  claim,
  canDecide,
  nowMs,
  words,
  held,
  onClose,
  onAnswered,
}: Props) {
  const age = claim && isWaiting(claim) ? claimAge(claim.filedAt, nowMs) : null;
  return (
    <DetailPanel
      open={claim !== null}
      title={claim ? `Claim from ${inviterWord(claim)}` : "Invite claim"}
      status={claim ? <ClaimPill claim={claim} /> : null}
      filedAt={claim?.filedAt}
      meta={age ? <AgePill age={age} prefix="Waiting" /> : null}
      density="roomy"
      closeLabel="Close claim"
      recordId={claim?.id}
      onClose={onClose}
    >
      {claim ? (
        <ClaimBody
          key={claim.id}
          claim={claim}
          canDecide={canDecide}
          words={words}
          held={held}
          onAnswered={onAnswered}
        />
      ) : null}
    </DetailPanel>
  );
}

type Step = "review" | "reject";

/** One press of Approve or Reject claim: the body and what the answer is read against. */
type Sent = { body: DecisionBody; approve: boolean; foundByHand: boolean };

function ClaimBody({
  claim,
  canDecide,
  words,
  held,
  onAnswered,
}: {
  claim: ReferralClaim;
  canDecide: boolean;
  words: ClaimWords | null;
  held: Props["held"];
  onAnswered: Props["onAnswered"];
}) {
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [step, setStep] = useState<Step>("review");
  const [turns, setTurns] = useState(0);
  const [reason, setReason] = useState("");
  const [lookup, setLookup] = useState("");
  const [member, setMember] = useState<AdminV2MemberLookupHit | null>(null);
  // The words a step change or a new press has moved past.
  const [past, setPast] = useState<ClaimWords | null>(null);
  const wordsRef = useRef<HTMLParagraphElement>(null);
  // A claim held after no clear answer says so: off until a list read sent
  // after the answer, then what that read showed. One held after a settled
  // answer says what was settled while it waits for that read.
  const shown =
    held?.outcome === "unknown"
      ? held.locked
        ? DECISION_UNKNOWN
        : DECISION_UNKNOWN_READ
      : words !== null && words !== past
        ? words.text
        : null;
  const settled =
    held?.locked && held.outcome !== "unknown"
      ? held.outcome === "approved"
        ? APPROVED_DONE
        : REJECTED_DONE
      : null;

  // The key names the claim, so a panel reopened while its decision runs sees it.
  const decisionKey = [...CLAIMS_QUERY_ROOT, "decide", claim.id];
  const decide = useMutation({
    mutationKey: decisionKey,
    mutationFn: (sent: Sent) => decideReferralClaim(claim.id, sent.body),
    // The answer is handled here, not in mutate(): these run for every call,
    // even after the panel closed, so the page can still say what happened.
    // A known refusal saved nothing; a 200 the page cannot read may have.
    onSuccess: (answer, sent) => {
      settle(
        answer.settled
          ? { kind: "settled", outcome: sent.approve ? "approved" : "rejected" }
          : isRefusal(answer.status)
            ? {
                kind: "words",
                text: refusalWords(answer.status, sent.foundByHand),
              }
            : { kind: "unknown" },
      );
    },
    // Only a 4xx is the server's answer; a 5xx or no answer may have saved.
    onError: (error) => {
      const status = answerStatus(error);
      settle(
        status === null
          ? { kind: "unknown" }
          : {
              kind: "words",
              text: `Not saved. ${getApiErrorMessage(error, friendlyStatusMessage(status))}`,
            },
      );
    },
    // Any answer can move a claim between tabs, a refusal too. Returning the
    // read keeps the claim's decision running until the list has been read
    // again, and the page draws the panel from that read.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT }),
  });
  const deciding = useIsMutating({ mutationKey: decisionKey }) > 0;
  // A held claim stays off until a list read sent after its answer lists it.
  const locked = decide.isPending || deciding || held?.locked === true;

  // No clear answer or a settled one first holds the claim, in a store kept
  // per query client that every mount of the page reads; then the page hears
  // of it. The decide call has no idempotency key, so nothing decides the
  // claim again from a row read before the answer.
  function settle(answer: ClaimAnswer) {
    holdClaim(
      queryClient,
      claim.id,
      answer.kind === "words"
        ? null
        : {
            name: inviterWord(claim),
            outcome: answer.kind === "unknown" ? "unknown" : answer.outcome,
          },
    );
    onAnswered(claim, answer);
  }

  // The pressed button was off while the request ran, so focus may have left
  // the panel: a refusal or a failure moves it to the words, never the body.
  useEffect(() => {
    if (words) wordsRef.current?.focus();
  }, [words]);

  // A step change moves focus to the Why box, so focus never falls to the page
  // when the pressed button leaves. Not on open: DetailPanel moves focus in.
  useEffect(() => {
    if (turns > 0) document.getElementById(reasonId)?.focus();
  }, [turns, reasonId]);

  const waiting = isWaiting(claim);
  const foundByHand = claim.status === "unmatched";
  // A frozen wallet or a disabled account found by the lookup cannot gain an inviter.
  const canApprove =
    !foundByHand ||
    (member !== null && !member.walletFrozen && member.status !== "disabled");

  function goTo(next: Step) {
    setStep(next);
    setPast(words);
    setTurns((count) => count + 1);
  }

  function send(approve: boolean) {
    setPast(words);
    decide.mutate({
      body: decisionBody({
        approve,
        foundByHand,
        friendId: member?.userId ?? null,
        reason,
      }),
      approve,
      foundByHand,
    });
  }

  const named = namedBy(claim);
  const evidence = evidenceWords(claim.evidence);
  const claimItems: KeyValueItem[] = [
    {
      label: "Inviter",
      value: <MemberName name={claim.inviterName} id={claim.inviterId} />,
    },
    {
      label: "Named the friend",
      value: named.trust
        ? `${named.how} · ${named.trust.toLowerCase()}`
        : named.how,
    },
  ];
  if (claim.masked)
    claimItems.push({ label: "Detail given", value: claim.masked });
  if (evidence) claimItems.push({ label: "Our tracking", value: evidence });

  const accountItems: KeyValueItem[] = [
    {
      label: "Friend",
      value:
        claim.claimantId.trim() === "" ? (
          <StatusPill label="No account found" tone="warning" />
        ) : (
          <MemberName name={claim.claimantName} id={claim.claimantId} />
        ),
    },
  ];

  const by = decidedByWords(claim.decidedBy);
  const reasonGiven = claim.decidedReason?.trim() ?? "";
  const decisionItems: KeyValueItem[] = [
    {
      label: "Decision",
      pill: claim.status === "approved" ? "Approved" : "Rejected",
    },
    { label: "Decided", value: formatDateTimeLine(claim.decidedAt) },
    by.id
      ? {
          label: "Decided by",
          value: by.text,
          mono: true,
          copy: { text: by.text, label: "Copy admin ID" },
        }
      : { label: "Decided by", value: by.text },
    reasonGiven
      ? { label: "Why", value: reasonGiven }
      : { label: "Why", value: "No reason given", tone: "muted" as const },
  ];

  return (
    <>
      <KeyValueList title="The claim" parts={[{ items: claimItems }]} />
      <KeyValueList title="Account found" parts={[{ items: accountItems }]} />
      {waiting && canDecide && foundByHand ? (
        <DetailPanelSection title="Find the account by hand">
          <MemberLookupField
            label="Friend's account"
            value={lookup}
            onValueChange={setLookup}
            onMemberChange={setMember}
            frozenNote={APPROVE_FROZEN_NOTE}
            hint="An email, a phone number or a member ID. Approving needs the account."
            disabled={locked}
          />
        </DetailPanelSection>
      ) : null}
      {waiting && canDecide ? (
        <DetailPanelSection
          title={step === "reject" ? "Reject with a reason" : "Decision"}
        >
          <div className="flex flex-col gap-3">
            {step === "reject" ? (
              <p className="text-ggc-body text-ggc-ink m-0">{REJECT_EFFECT}</p>
            ) : null}
            <FormField
              as="textarea"
              id={reasonId}
              label="Why"
              optional={step === "review"}
              help={step === "reject" ? "Needed to reject." : undefined}
              value={reason}
              maxLength={REASON_MAX_LENGTH}
              disabled={locked}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                setReason(event.target.value)
              }
            />
            <StateBlock variant="waiting">
              <p className="text-ggc-caption text-ggc-ink-muted m-0">
                Saved in Platform activity
              </p>
            </StateBlock>
            {step === "review" ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                {APPROVE_EFFECT}
              </p>
            ) : null}
            {settled ? <Notice tone="confirmation">{settled}</Notice> : null}
            {shown ? <AlertLine ref={wordsRef} text={shown} /> : null}
            {step === "review" ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={locked || !canApprove}
                  onClick={() => send(true)}
                >
                  Approve
                </Button>
                <Button
                  variant="dangerOutline"
                  disabled={locked}
                  onClick={() => goTo("reject")}
                >
                  Reject
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={locked}
                  onClick={() => goTo("review")}
                >
                  Back
                </Button>
                <Button
                  variant="danger"
                  disabled={locked || reason.trim() === ""}
                  onClick={() => send(false)}
                >
                  Reject claim
                </Button>
              </div>
            )}
          </div>
        </DetailPanelSection>
      ) : null}
      {waiting && !canDecide ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">{VIEWER_NOTE}</p>
      ) : null}
      {waiting ? null : (
        <KeyValueList title="Decision" parts={[{ items: decisionItems }]} />
      )}
    </>
  );
}
