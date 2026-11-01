"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import { useSession } from "next-auth/react";

import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  acknowledgeDurableRewardGrantCommand,
  confirmDurableRewardGrantCommand,
  discardPendingDurableRewardGrantCommand,
  readDurableRewardGrantCommand,
  stageDurableRewardGrantCommand,
  withRewardGrantCommandLock,
  type ConfirmedRewardGrantCommand,
} from "@/lib/rewardGrantCommand";
import {
  appendRewardTransaction,
  buildRewardTransactionRecord,
} from "@/lib/rewardTransactionStorage";

import PageHeader from "../PageHeader";
import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import BrowserReceipts from "./BrowserReceipts";
import GivenRewards from "./GivenRewards";
import {
  REWARD_CHECK_TEXT,
  REWARD_CURRENCIES,
  memberIdHint,
  normalizedRewardEntry,
  rewardEntryProblems,
} from "./rewardEntry";

/**
 * Rewards and compensation (redesign Page 4, #3511 / #4178).
 *
 * The slice main can already do: one immediate grant through
 * `POST /withdraw/create-conversion-reward`, with the same durable command
 * and browser receipts as Create Reward, plus the shared Given rewards
 * history (Type / Given by / Date / search) from `GET /admin/rewards`.
 *
 * Left out until #3504 / #4373: scheduled pay, several rewards at once,
 * and the as-you-type member check (found, missing, frozen).
 */

const DEFINITE_PRE_WRITE_CONFLICT_CODES = new Set([
  "ADMIN_ACTOR_PRECONDITION_FAILED",
  "ADMIN_SESSION_IDENTITY_CHANGED",
]);

function isDefiniteRewardGrantRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { status?: unknown; code?: unknown };
  if (
    typeof failure.status === "number" &&
    [400, 401, 403, 404, 422].includes(failure.status)
  ) {
    return true;
  }
  return (
    failure.status === 409 &&
    typeof failure.code === "string" &&
    DEFINITE_PRE_WRITE_CONFLICT_CODES.has(failure.code)
  );
}

function subscribeToClientReady(): () => void {
  return () => undefined;
}

function clientReadySnapshot(): boolean {
  return true;
}

function serverReadySnapshot(): boolean {
  return false;
}

type RestoredRewardConfirmation = {
  sessionKey: string;
  command: ConfirmedRewardGrantCommand | null;
  error: string | null;
};

function restoreRewardConfirmation(
  sessionKey: string,
  ownerId: string,
  authenticated: boolean,
): RestoredRewardConfirmation {
  if (!authenticated || !ownerId || typeof window === "undefined") {
    return { sessionKey, command: null, error: null };
  }
  try {
    const saved = readDurableRewardGrantCommand(window.localStorage);
    return {
      sessionKey,
      command:
        saved?.status === "confirmed" && saved.ownerId === ownerId
          ? saved
          : null,
      error: null,
    };
  } catch (error) {
    return {
      sessionKey,
      command: null,
      error: getApiErrorMessage(
        error,
        "Could not restore the saved reward receipt",
      ),
    };
  }
}

const RULES =
  "This reward goes into the member's wallet now and can then be withdrawn. It can't be undone here. Giving one needs a worldwide superadmin with money approval. Missing orders are not paid here: claim them with the partner on Missing conversions.";

const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";

type EditorProps = {
  ownerId: string;
  authenticated: boolean;
  givenBy: string;
};

function RewardsEditor({ ownerId, authenticated, givenBy }: EditorProps) {
  const clientReady = useSyncExternalStore(
    subscribeToClientReady,
    clientReadySnapshot,
    serverReadySnapshot,
  );
  const confirmationSessionKey = `${clientReady}:${authenticated}:${ownerId}`;
  const [rewardName, setRewardName] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<string>("THB");
  const [memberId, setMemberId] = useState("");
  const [tick, setTick] = useState({ key: "", on: false });
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [localReceiptWarning, setLocalReceiptWarning] = useState<string | null>(
    null,
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<RestoredRewardConfirmation>(
    () =>
      restoreRewardConfirmation(
        confirmationSessionKey,
        ownerId,
        clientReady && authenticated,
      ),
  );
  if (confirmation.sessionKey !== confirmationSessionKey) {
    setConfirmation(
      restoreRewardConfirmation(
        confirmationSessionKey,
        ownerId,
        clientReady && authenticated,
      ),
    );
  }
  const confirmedCommand = confirmation.command;

  const entry = { rewardName, amount, currency, memberId };
  const entryKey = `${rewardName}\u0000${amount}\u0000${currency}\u0000${memberId}`;
  const ticked = tick.on && tick.key === entryKey;
  const problems = rewardEntryProblems(entry);
  const canGive =
    authenticated && clientReady && ticked && !problems && !isSubmitting;

  const member = memberIdHint(memberId);
  const memberState =
    ticked && problems?.member
      ? "invalid"
      : member.state === "invalid"
        ? "invalid"
        : "default";
  const memberHelp = ticked && problems?.member ? problems.member : member.help;
  const memberTone = memberState === "invalid" ? "muted" : member.helpTone;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ticked || isSubmitting) return;

    setSubmitError(null);
    setSubmitSuccess(null);
    setLocalReceiptWarning(null);

    const payload = normalizedRewardEntry(entry);
    if (!payload) return;
    if (!authenticated) {
      setSubmitError("You must be signed in to give a reward.");
      return;
    }

    setIsSubmitting(true);
    let apiSuccess = false;
    let shouldRecordAttempt = false;
    let errorMessage: string | undefined;

    try {
      const result = await withRewardGrantCommandLock(async () => {
        const command = stageDurableRewardGrantCommand(
          window.localStorage,
          ownerId,
          payload,
        );
        if (command.status === "confirmed") {
          return { command, newlyConfirmed: false } as const;
        }

        setConfirmation({
          sessionKey: confirmationSessionKey,
          command: null,
          error: null,
        });
        shouldRecordAttempt = true;
        let response: unknown;
        try {
          response = await apiClient.createConversionReward(
            payload,
            command.key,
            command.ownerId,
          );
        } catch (error) {
          if (isDefiniteRewardGrantRefusal(error)) {
            discardPendingDurableRewardGrantCommand(
              window.localStorage,
              command,
            );
          }
          throw error;
        }
        const confirmed = confirmDurableRewardGrantCommand(
          window.localStorage,
          command,
          response,
        );
        apiSuccess = true;
        return { command: confirmed, newlyConfirmed: true } as const;
      });
      apiSuccess = true;
      setConfirmation({
        sessionKey: confirmationSessionKey,
        command: result.command,
        error: null,
      });
      setSubmitSuccess(
        result.newlyConfirmed
          ? "Reward granted as an approved conversion. The server receipt is retained below until you acknowledge it."
          : "This exact reward is already confirmed. It was not sent again.",
      );
      setTick({ key: entryKey, on: false });
    } catch (error) {
      errorMessage = getApiErrorMessage(error, "Failed to create reward");
      setSubmitError(errorMessage);
    }

    if (shouldRecordAttempt) {
      try {
        const record = buildRewardTransactionRecord({
          rewardName: payload.reward_type,
          rewardAmount: payload.reward_amount,
          rewardCurrency: payload.reward_currency,
          rewardUser: payload.user,
          formStatus: apiSuccess ? "Given" : "Unknown",
          apiSuccess,
          errorMessage,
        });
        appendRewardTransaction(ownerId, record);
        setHighlightId(record.id);
        setRefreshToken((value) => value + 1);
      } catch {
        setLocalReceiptWarning(
          apiSuccess
            ? "The local activity table could not be updated. The authoritative server confirmation remains saved below."
            : "The failed attempt could not be added to the local activity table.",
        );
      }
    }

    setIsSubmitting(false);
  };

  const handleAcknowledge = () => {
    if (!confirmedCommand) return;
    setSubmitError(null);
    try {
      acknowledgeDurableRewardGrantCommand(
        window.localStorage,
        confirmedCommand,
      );
      setConfirmation({
        sessionKey: confirmationSessionKey,
        command: null,
        error: null,
      });
      setSubmitSuccess(null);
      setLocalReceiptWarning(null);
      setTick({ key: "", on: false });
      setRewardName("");
      setAmount("");
      setCurrency("THB");
      setMemberId("");
    } catch (error) {
      setSubmitError(
        getApiErrorMessage(error, "Could not acknowledge the saved receipt"),
      );
    }
  };

  return (
    <>
      <section
        className="border-ggc-line bg-ggc-surface rounded-ggc-xl flex flex-col gap-4 border px-5 py-5"
        aria-labelledby="give-reward-heading"
      >
        <div className="flex flex-col gap-0.5">
          <h2
            id="give-reward-heading"
            className="text-ggc-section-title text-ggc-ink m-0 font-bold"
          >
            Give a reward
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            One member, by member ID. The name is what the conversion stores.
          </p>
        </div>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={handleSubmit}
        >
          <FormField
            label="Member ID"
            mono
            autoComplete="off"
            spellCheck={false}
            placeholder="24-character member ID"
            value={memberId}
            state={memberState}
            help={memberHelp}
            helpTone={memberTone}
            live={memberState === "invalid"}
            onChange={(event) => setMemberId(event.target.value)}
          />
          <div className="flex flex-wrap gap-3">
            <FormField
              as="select"
              className="min-w-[140px] flex-[1_1_160px]"
              label="Currency"
              value={currency}
              options={REWARD_CURRENCIES.map((code) => ({
                value: code,
                label: code,
              }))}
              state={ticked && problems?.currency ? "invalid" : "default"}
              help={ticked ? problems?.currency : undefined}
              onChange={(event) => setCurrency(event.target.value)}
            />
            <FormField
              className="min-w-[220px] flex-[1.4_1_240px]"
              label="Amount"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={amount}
              state={
                problems?.amount && (amount.trim() !== "" || ticked)
                  ? "invalid"
                  : "default"
              }
              help={
                problems?.amount && (amount.trim() !== "" || ticked)
                  ? problems.amount
                  : "A number above 0, up to 2 decimals, no commas."
              }
              live={Boolean(
                problems?.amount && (amount.trim() !== "" || ticked),
              )}
              onChange={(event) => setAmount(event.target.value)}
            />
            <FormField
              className="min-w-[220px] flex-[2_1_280px]"
              label="Reward name"
              autoComplete="off"
              placeholder="Quest 202602"
              value={rewardName}
              state={ticked && problems?.name ? "invalid" : "default"}
              help={
                ticked && problems?.name
                  ? problems.name
                  : "The name stored on the conversion, for example Quest 202602."
              }
              live={Boolean(ticked && problems?.name)}
              onChange={(event) => setRewardName(event.target.value)}
            />
          </div>
          <FormField
            className="max-w-[280px]"
            label="Given by"
            readOnly
            value={givenBy}
            help={
              authenticated
                ? "The signed-in admin. The conversion stores this admin's id, not this name."
                : "Sign in to give a reward."
            }
          />
          {(submitError ?? confirmation.error) ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {submitError ?? confirmation.error}
            </p>
          ) : null}
          {submitSuccess ? (
            <Notice tone="confirmation">{submitSuccess}</Notice>
          ) : null}
          {localReceiptWarning ? (
            <Notice tone="rule">{localReceiptWarning}</Notice>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <label className="flex flex-[1_1_360px] cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={ticked}
                disabled={!authenticated || isSubmitting}
                onChange={(event) =>
                  setTick({ key: entryKey, on: event.target.checked })
                }
              />
              <span className="font-ggc text-ggc-body text-ggc-ink">
                {REWARD_CHECK_TEXT}
              </span>
            </label>
            <Button type="submit" variant="primary" disabled={!canGive}>
              {isSubmitting ? "Giving…" : "Give reward"}
            </Button>
          </div>
        </form>
        {confirmedCommand ? (
          <div className="flex flex-col items-start gap-3">
            <KeyValueList
              title="Confirmed server receipt"
              labelWidth={170}
              parts={[
                {
                  items: [
                    {
                      label: "Idempotency key",
                      value: confirmedCommand.key,
                      mono: true,
                      copy: {
                        text: confirmedCommand.key,
                        label: "Copy idempotency key",
                      },
                    },
                    ...(confirmedCommand.receipt.conversionId
                      ? [
                          {
                            label: "Conversion ID",
                            value: confirmedCommand.receipt.conversionId,
                            mono: true,
                            copy: {
                              text: confirmedCommand.receipt.conversionId,
                              label: "Copy conversion ID",
                            },
                          },
                        ]
                      : []),
                    ...(confirmedCommand.receipt.providerConversionId
                      ? [
                          {
                            label: "Provider conversion ID",
                            value:
                              confirmedCommand.receipt.providerConversionId,
                            mono: true,
                            copy: {
                              text: confirmedCommand.receipt
                                .providerConversionId,
                              label: "Copy provider conversion ID",
                            },
                          },
                        ]
                      : []),
                    {
                      label: "Confirmed at",
                      value: formatDateTimeLine(
                        confirmedCommand.receipt.confirmedAt,
                      ),
                    },
                  ],
                },
              ]}
            />
            <Button variant="secondary" onClick={handleAcknowledge}>
              Acknowledge receipt and start another reward
            </Button>
          </div>
        ) : null}
      </section>
      <BrowserReceipts
        ownerId={ownerId}
        clientReady={clientReady}
        refreshToken={refreshToken}
        highlightId={highlightId}
      />
      <GivenRewards refreshToken={refreshToken} />
    </>
  );
}

export default function RewardsPage() {
  const { data: session, status } = useSession();
  const ownerId = session?.user?.id ?? "";
  const adminName =
    session?.user?.name?.trim() || session?.user?.email?.trim() || "";
  const authenticated = status === "authenticated" && ownerId.length > 0;
  const givenBy = authenticated
    ? adminName
      ? `${adminName} (you)`
      : "You"
    : "Not signed in";

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      <PageHeader
        title="Rewards and compensation"
        icon="gift"
        tile="plus"
        subtitle="Give one reward to one member. It becomes an approved conversion immediately."
      />
      <Notice tone="rule">{RULES}</Notice>
      {status === "loading" ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0" aria-busy="true">
          Loading…
        </p>
      ) : (
        <RewardsEditor
          key={ownerId}
          ownerId={ownerId}
          authenticated={authenticated}
          givenBy={givenBy}
        />
      )}
    </div>
  );
}
