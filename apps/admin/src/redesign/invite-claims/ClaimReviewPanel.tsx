"use client";

import type { AdminV2MemberLookupHit } from "@gogocash/contracts";
import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useId, useState, type ChangeEvent } from "react";

import { decideReferralClaim } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ReferralClaim } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import IdCopy from "../ui/IdCopy";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import MemberCell from "../ui/MemberCell";
import MemberLookupField from "../ui/MemberLookupField";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  APPROVE_EFFECT,
  APPROVE_FROZEN_NOTE,
  CLAIMS_QUERY_ROOT,
  REASON_MAX_LENGTH,
  REJECT_EFFECT,
  VIEWER_NOTE,
  claimAge,
  decidedByWords,
  decisionBody,
  evidenceWords,
  inviterWord,
  isWaiting,
  namedBy,
  refusalWords,
  type ClaimAge,
  type DecisionBody,
} from "./inviteClaimsModel";

/** A member by username (D3) with the user ID and its Copy; "No username" when the account has none. */
export function MemberName({ name, id }: { name: string; id: string }) {
  const shown = name.trim();
  if (shown && id) return <MemberCell name={shown} id={id} />;
  if (id) {
    return (
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className="text-ggc-body text-ggc-ink-muted">No username</span>
        <IdCopy id={id} copyLabel="Copy user ID" />
      </span>
    );
  }
  return (
    <span className="text-ggc-body text-ggc-ink-muted">
      {shown || EMPTY_VALUE}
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

function ClaimPill({ claim }: { claim: ReferralClaim }) {
  if (claim.status === "approved") return <StatusPill status="Approved" />;
  if (claim.status === "rejected") return <StatusPill status="Rejected" />;
  return <StatusPill status="Waiting" />;
}

type Props = {
  /** The claim open in the panel, as its row was when opened; null closes it. */
  claim: ReferralClaim | null;
  canDecide: boolean;
  /** The page's clock, read once, for the age. */
  nowMs: number;
  onClose: () => void;
  /** A decision the server settled: the page closes the panel and says what happened. */
  onDecided: (claimId: string, outcome: "approved" | "rejected") => void;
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
  onClose,
  onDecided,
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
          onDecided={onDecided}
        />
      ) : null}
    </DetailPanel>
  );
}

type Step = "review" | "reject";

function ClaimBody({
  claim,
  canDecide,
  onDecided,
}: {
  claim: ReferralClaim;
  canDecide: boolean;
  onDecided: Props["onDecided"];
}) {
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [step, setStep] = useState<Step>("review");
  const [turns, setTurns] = useState(0);
  const [reason, setReason] = useState("");
  const [lookup, setLookup] = useState("");
  const [member, setMember] = useState<AdminV2MemberLookupHit | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);

  // The key names the claim, so a panel reopened while its decision runs sees it.
  const decisionKey = [...CLAIMS_QUERY_ROOT, "decide", claim.id];
  const decide = useMutation({
    mutationKey: decisionKey,
    mutationFn: (body: DecisionBody) => decideReferralClaim(claim.id, body),
    // Any answer can move a claim between tabs, a refusal too.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    },
  });
  const deciding = useIsMutating({ mutationKey: decisionKey }) > 0;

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
    setOutcome(null);
    setTurns((count) => count + 1);
  }

  function send(approve: boolean) {
    setOutcome(null);
    decide.mutate(
      decisionBody({
        approve,
        foundByHand,
        friendId: member?.userId ?? null,
        reason,
      }),
      {
        onSuccess: (answer) => {
          if (answer.settled) {
            onDecided(claim.id, approve ? "approved" : "rejected");
            return;
          }
          setOutcome(refusalWords(answer.status, foundByHand));
        },
        onError: (error) => {
          setOutcome(
            `Not saved. ${getApiErrorMessage(error, "The server did not answer.")}`,
          );
        },
      },
    );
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
            disabled={decide.isPending}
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
              disabled={decide.isPending || deciding}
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
            {outcome ? (
              <p role="alert" className="text-ggc-body text-ggc-danger m-0">
                {outcome}
              </p>
            ) : null}
            {step === "review" ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={decide.isPending || deciding || !canApprove}
                  onClick={() => send(true)}
                >
                  Approve
                </Button>
                <Button
                  variant="dangerOutline"
                  disabled={decide.isPending || deciding}
                  onClick={() => goTo("reject")}
                >
                  Reject
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={decide.isPending}
                  onClick={() => goTo("review")}
                >
                  Back
                </Button>
                <Button
                  variant="danger"
                  disabled={decide.isPending || reason.trim() === ""}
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
