"use client";

import type { AdminV2StrandedAccount } from "@gogocash/contracts";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
} from "react";
import { createPortal } from "react-dom";

import {
  featureReportedOff,
  useFeatureStatus,
} from "@/lib/api/featureStatusApi";
import {
  newIdempotencyKey,
  type MyCashbackClaimant,
  type MyCashbackPreviewSummary,
  type Preview,
} from "@/lib/api/moneyOperationsApi";
import type { AdminFeatureKey } from "@/types/adminModules";

import Button from "../ui/Button";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import {
  REASON_MAX,
  REASON_MIN,
  accountLabel,
  bangkokLine,
  hasServerAnswer,
  isRefusal,
  linkBody,
  linkConsequence,
  linkDoneWords,
  linkRefusedWords,
  linkState,
  maskedEmail,
  maskedPhone,
  memberAccountWords,
  paidWithdrawalsText,
  pinLink,
  serverWords,
  thbText,
  yesNo,
  type LinkState,
  type PinnedLink,
} from "./contestedModel";
import {
  useAccountClaimants,
  useLinkAccount,
  useMemberPreviews,
} from "./useContestedData";

/** The feature-status key (#4362) for MYCASHBACK_ADJUDICATION_ENABLED. Not in `AdminFeatureKey` yet, so cast as GoGoPass does. */
const LINK_FEATURE = "mycashback_adjudication" as AdminFeatureKey;

/** What Tab can land on inside the pop-up, in page order. */
const FOCUSABLE = "textarea, input, button, a[href]";

// Client-only, as ConfirmDialog is: the server draws nothing here.
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

const MUTED = "text-ggc-body text-ggc-ink-muted m-0";
const ALERT = "text-ggc-body text-ggc-danger m-0";
const STEP_HEADING =
  "text-ggc-card-title text-ggc-ink m-0 font-bold outline-none";

/**
 * Where Tab (or Shift+Tab, `back`) moves inside the pop-up: the next (or
 * previous) enabled control after (or before) the focused element by
 * document position, wrapping at the ends. From the pop-up itself, the page
 * body or anywhere outside it, the first (or last) control. Null when no
 * control inside is enabled.
 */
function nextInside(
  dialog: HTMLElement,
  active: Element | null,
  back: boolean,
): HTMLElement | null {
  const nodes = Array.from(
    dialog.querySelectorAll<HTMLElement>(FOCUSABLE),
  ).filter(
    (node) =>
      !(node as HTMLButtonElement).disabled && node.closest("[inert]") === null,
  );
  if (nodes.length === 0) return null;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (!active || active === dialog || !dialog.contains(active)) {
    return back ? last : first;
  }
  if (back) {
    const before = nodes.filter(
      (node) =>
        (active.compareDocumentPosition(node) &
          Node.DOCUMENT_POSITION_PRECEDING) !==
        0,
    );
    return before[before.length - 1] ?? last;
  }
  return (
    nodes.find(
      (node) =>
        (active.compareDocumentPosition(node) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
    ) ?? first
  );
}

type Props = {
  /** The row the admin opened, pinned: the list may be read again under the pop-up. */
  account: AdminV2StrandedAccount;
  onClose: () => void;
  /** Link went through: the page closes the pop-up, shows these words and reads the list again. */
  onLinked: (message: string) => void;
  /** The server answered a Link that did not go through, or Link got no answer and may have landed: the page reads the list again. */
  onAnswered: () => void;
};

/**
 * Boards 1B, 1C and 1D of page 14 (#4197): the wide pop-up "See who claims
 * it" opens. It reads the account and everyone who could own it (POST
 * .../mycashback/preview with no member), then previews each member (the
 * same route with the member) so each card shows the server's verdict: Link
 * on, or off with the server's words (1D). Link to this member pins that
 * member's preview, token and balance included, and opens the confirm step
 * (1C): the reason (saved in Platform activity) and the tick, then Link
 * account sends POST .../mycashback/adjudicate once. Drawn at the body,
 * 760px wide so the member cards sit side by side; the kit has no wide
 * dialog yet, so the shell follows ConfirmDialog and commission's
 * BestRateDialog: focus moves in, Tab stays inside, Escape closes (never
 * while Link runs) and focus goes back to the opener.
 */
export default function WhoOwnsItDialog(props: Props) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  if (!mounted) return null;
  return createPortal(<OpenWhoOwnsIt {...props} />, document.body);
}

function OpenWhoOwnsIt({ account, onClose, onLinked, onAnswered }: Props) {
  const titleId = useId();
  const stepId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  /** Set inside the click, before the request: a second press that lands before the re-render does nothing. */
  const linking = useRef(false);
  /** Set when the admin moves between the members and the confirm, so focus follows. */
  const focusStep = useRef(false);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const [pinned, setPinned] = useState<PinnedLink | null>(null);
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmProblem, setConfirmProblem] = useState<string | null>(null);

  const featureStatus = useFeatureStatus();
  const claimants = useAccountClaimants(account.account_id);
  const summary = claimants.data?.summary;
  const switchOff =
    featureReportedOff(featureStatus.data, LINK_FEATURE) !== null ||
    summary?.apply_enabled === false;
  const switchPending = featureStatus.isPending;
  const members = summary?.claimants ?? [];
  const previews = useMemberPreviews(
    account.account_id,
    members.map((member) => member.user_id),
    round,
    summary !== undefined && !switchOff && !switchPending,
  );
  const link = useLinkAccount();

  /**
   * Close and Escape. Straight from the confirm step after Link got no answer
   * (it may have landed), the page reads its list again first.
   */
  const closePopUp = useCallback(() => {
    if (pinned !== null && attempt > 0) onAnswered();
    onClose();
  }, [attempt, onAnswered, onClose, pinned]);

  // Opening moves focus into the pop-up; closing hands it back to the opener.
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialogRef.current?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  // While Link runs the controls that started it turn off, so focus rests on
  // the pop-up itself, as ConfirmDialog: it never drops to the page behind.
  useEffect(() => {
    if (busy) dialogRef.current?.focus();
  }, [busy]);

  // Capture phase, as ConfirmDialog: the page never sees these keys. Escape
  // closes the pop-up, never while Link runs. Tab and Shift+Tab move between
  // the pop-up's own enabled controls by position and wrap at the ends, from
  // wherever focus is (a step heading, the pop-up itself, the page body), so
  // focus never reaches the page behind. While Link runs they keep focus on
  // the pop-up itself.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!linking.current) closePopUp();
        return;
      }
      if (event.key !== "Tab") return;
      event.preventDefault();
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (linking.current) {
        dialog.focus();
        return;
      }
      (
        nextInside(dialog, document.activeElement, event.shiftKey) ?? dialog
      ).focus();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [closePopUp]);

  // Moving between the members and the confirm puts focus on the new step's heading.
  useEffect(() => {
    if (!focusStep.current) return;
    focusStep.current = false;
    document.getElementById(stepId)?.focus();
  }, [pinned, stepId]);

  /** The server answered and nothing was linked: close the question, keep its words, read everything again. */
  function rereadAfterAnswer(message: string) {
    focusStep.current = true;
    setPinned(null);
    setProblem(message);
    setRound((count) => count + 1);
    void claimants.refetch();
    onAnswered();
  }

  function startLink(
    member: MyCashbackClaimant,
    preview: Preview<MyCashbackPreviewSummary> | undefined,
  ) {
    if (linking.current || !preview) return;
    const next = pinLink(preview, newIdempotencyKey());
    if (!next || next.userId !== member.user_id) return;
    focusStep.current = true;
    setProblem(null);
    setConfirmProblem(null);
    setReason("");
    setAttempt(0);
    setPinned(next);
  }

  function backToMembers() {
    if (linking.current) return;
    focusStep.current = true;
    if (attempt > 0) {
      // Link went out with no answer, so the pinned token may already have
      // been used: read every member again, so Link is offered only on a
      // fresh preview, which the next press pins with a new key. The Link
      // may also have landed, so the page reads its list again.
      setRound((count) => count + 1);
      void claimants.refetch();
      onAnswered();
    }
    setPinned(null);
    setConfirmProblem(null);
  }

  function confirmLink() {
    if (linking.current || pinned === null) return;
    const trimmed = reason.trim();
    if (trimmed.length < REASON_MIN || trimmed.length > REASON_MAX) return;
    linking.current = true;
    setBusy(true);
    setConfirmProblem(null);
    const sent = pinned;
    link.mutate(linkBody(sent, trimmed), {
      onSuccess: (result) => {
        if (result.operation_status === "completed") {
          onLinked(linkDoneWords(result, sent));
          return;
        }
        rereadAfterAnswer(linkRefusedWords(result));
      },
      onError: (error) => {
        if (hasServerAnswer(error)) {
          rereadAfterAnswer(serverWords(error));
          return;
        }
        // No answer: the same key and token go again, so the server replays rather than links twice.
        setConfirmProblem(serverWords(error));
        setAttempt((count) => count + 1);
      },
      onSettled: () => {
        linking.current = false;
        setBusy(false);
      },
    });
  }

  let body;
  if (claimants.isError) {
    body = isRefusal(claimants.error) ? (
      <p className={MUTED}>{serverWords(claimants.error)}</p>
    ) : (
      <StateBlock
        variant="error"
        what="who claims this account"
        reason={serverWords(claimants.error)}
        onRetry={() => void claimants.refetch()}
      />
    );
  } else if (!summary) {
    body = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={4}
        label="Loading who claims this account"
      />
    );
  } else if (pinned) {
    body = (
      <ConfirmStep
        stepId={stepId}
        pinned={pinned}
        reason={reason}
        onReason={setReason}
        busy={busy}
        problem={confirmProblem}
        resetKey={`${pinned.token}:${attempt}`}
        onLink={confirmLink}
        onBack={backToMembers}
      />
    );
  } else {
    body = (
      <>
        <AccountFacts summary={summary} />
        <section
          aria-labelledby={stepId}
          className="flex min-w-0 flex-col gap-3"
        >
          <h3 id={stepId} tabIndex={-1} className={STEP_HEADING}>
            Members who could own it
          </h3>
          {members.length === 0 ? (
            <p className={MUTED}>
              {"No member matches this account's phone or email."}
            </p>
          ) : (
            <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-4 p-0">
              {members.map((member, index) => {
                const preview = previews[index];
                return (
                  <MemberCard
                    key={member.user_id}
                    member={member}
                    state={linkState({
                      switchOff,
                      switchPending,
                      userId: member.user_id,
                      preview: { data: preview?.data, error: preview?.error },
                    })}
                    onLink={() => startLink(member, preview?.data)}
                  />
                );
              })}
            </ul>
          )}
        </section>
      </>
    );
  }

  return (
    <div
      // A press on the dimmed page would move focus to the body; keep it where it is.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
      className="bg-ggc-ink/55 fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        tabIndex={-1}
        className="rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full max-w-[760px] flex-col overflow-y-auto outline-none"
      >
        <div className="border-ggc-line flex flex-col gap-1 border-b px-6 py-4">
          <h2
            id={titleId}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Who owns this account
          </h2>
          <p className={MUTED}>{`Account ${accountLabel(account)}`}</p>
        </div>
        <div className="flex flex-col gap-4 px-6 py-4">
          {problem ? (
            <p role="alert" className={ALERT}>
              {problem}
            </p>
          ) : null}
          {body}
        </div>
        <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
          <Button variant="secondary" disabled={busy} onClick={closePopUp}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The account as the server sees it now. The registration date is not sent yet, so it is greyed. */
function AccountFacts({ summary }: { summary: MyCashbackPreviewSummary }) {
  const { account } = summary;
  return (
    <KeyValueList
      title="The account"
      labelWidth={170}
      parts={[
        {
          items: [
            {
              label: "MyCashback account ID",
              value: account.account_id,
              mono: true,
              copy: {
                text: account.account_id,
                label: "Copy MyCashback account ID",
              },
            },
            account.buyer_id
              ? {
                  label: "Buyer ID",
                  value: account.buyer_id,
                  mono: true,
                  copy: { text: account.buyer_id, label: "Copy buyer ID" },
                }
              : { label: "Buyer ID", value: "None", tone: "muted" },
            { label: "Phone", value: maskedPhone(account.phone) },
            { label: "Email", value: maskedEmail(account.email) },
            { label: "Balance", value: thbText(account.balance_thb) },
            {
              label: "Registered",
              value: (
                <StateBlock variant="waiting">
                  <span>dd/mm/yyyy · hh:mm</span>
                </StateBlock>
              ),
            },
          ],
        },
      ]}
    />
  );
}

/** One member who could own the account, with the server's facts and its Link. */
function MemberCard({
  member,
  state,
  onLink,
}: {
  member: MyCashbackClaimant;
  state: LinkState;
  onLink: () => void;
}) {
  const reasonId = useId();
  return (
    <li className="flex min-w-0 flex-col gap-2.5">
      <MemberCell name={null} id={member.user_id} />
      <KeyValueList
        labelWidth={140}
        parts={[
          {
            items: [
              { label: "Phone", value: maskedPhone(member.mobile) },
              { label: "Email", value: maskedEmail(member.email) },
              {
                label: "Same phone or email",
                value: yesNo(member.matches_account_contact),
              },
              {
                label: "Linked elsewhere",
                value: yesNo(member.holds_other_links),
              },
              {
                label: "Paid from this account",
                value: paidWithdrawalsText(member),
              },
              { label: "Joined", value: bangkokLine(member.joined_at) },
              { label: "Account", value: memberAccountWords(member) },
            ],
          },
        ]}
      />
      <div className="flex flex-col items-start gap-2">
        <Button
          aria-label={`Link to this member, ${member.user_id}`}
          aria-describedby={state.kind === "off" ? reasonId : undefined}
          disabled={state.kind !== "on"}
          onClick={onLink}
        >
          Link to this member
        </Button>
        {state.kind === "off" ? (
          <p id={reasonId} className={MUTED}>
            {state.reason}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** Board 1C: the pinned member and balance, the reason and the tick; Link account sends once. */
function ConfirmStep({
  stepId,
  pinned,
  reason,
  onReason,
  busy,
  problem,
  resetKey,
  onLink,
  onBack,
}: {
  stepId: string;
  pinned: PinnedLink;
  reason: string;
  onReason: (reason: string) => void;
  busy: boolean;
  problem: string | null;
  resetKey: string;
  onLink: () => void;
  onBack: () => void;
}) {
  return (
    <section aria-labelledby={stepId} className="flex min-w-0 flex-col gap-4">
      <h3 id={stepId} tabIndex={-1} className={STEP_HEADING}>
        Confirm link
      </h3>
      <KeyValueList
        labelWidth={140}
        parts={[
          {
            items: [
              { label: "Balance", value: thbText(pinned.balance) },
              {
                label: "Who gets it",
                value: <MemberCell name={null} id={pinned.userId} />,
              },
              { label: "Account", value: pinned.accountLabel, mono: true },
            ],
          },
        ]}
      />
      <p className="text-ggc-body text-ggc-ink m-0">
        {linkConsequence(pinned)}
      </p>
      {pinned.warnings.map((warning) => (
        <Notice key={warning} tone="rule">
          {warning}
        </Notice>
      ))}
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
      {problem ? (
        <p role="alert" className={ALERT}>
          {problem}
        </p>
      ) : null}
      <TickConfirm
        mode="unlocks"
        text="I checked who owns this account"
        actionLabel="Link account"
        onAction={onLink}
        resetKey={resetKey}
        disabled={busy || reason.trim().length < REASON_MIN}
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={onBack}>
          Back to the members
        </Button>
      </div>
    </section>
  );
}
