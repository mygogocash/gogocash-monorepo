"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";

import {
  getCreditScoreAudit,
  putCreditScoreOverride,
} from "@/lib/api/adminModulesApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { memberLinks } from "../member/memberLinks";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import ErrorLine from "../ui/ErrorLine";
import { focusLabeled } from "../ui/focusLabeled";
import FormField from "../ui/FormField";
import IdCopy from "../ui/IdCopy";
import KeyValueList from "../ui/KeyValueList";
import { memberWords } from "../ui/memberWords";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import { getScoreDetail, type ScoreDetail } from "./creditScoreApi";
import {
  CREDIT_QUERY_ROOT,
  GOGOPASS_BONUS_PERCENT,
  SCORE_REASONS,
  formatCount,
  historyLines,
  newScoreCheck,
  scoreParts,
  tierWords,
  type CreditRow,
  type ScoreAuditRow,
  type ScoringConfig,
} from "./creditScoreModel";

const VIEWER_NOTE = "Only an Admin or a Super Admin can change a score.";

/**
 * The API stores a GoGoPass member's score with a bonus on top of these parts
 * (`applyGoGoPassRatingBoost`), and the detail read does not send it yet
 * (#5294). Without these words a stored 720 over parts adding up to 600 reads
 * as an error an admin might "correct" (review M1 on #5252, round 3).
 */
const PARTS_NOTE = `Worked out from the member's activity today, before the GoGoPass bonus: a GoGoPass member's stored score gets ${GOGOPASS_BONUS_PERCENT}% on top. So the stored score can differ from these parts.`;

const BONUS_LABEL = `GoGoPass bonus · +${GOGOPASS_BONUS_PERCENT}%`;

/**
 * The API stores a changed score as typed and holds it (`override`, #4070
 * OD1): no GoGoPass bonus is added while it holds (review M1 on #5252,
 * round 3).
 */
const CHANGE_NOTE =
  "The new score is stored as typed, with no GoGoPass bonus added, and it stays until an admin changes it again.";

const REASON_OPTIONS = [
  { value: "", label: "Pick a reason" },
  ...SCORE_REASONS.map((reason) => ({ value: reason, label: reason })),
];

/**
 * The member's name in the panel and on its View button (D3, #3667): the
 * username, else the user ID, else "the member". Never the email.
 */
export function memberTitle(member: CreditRow): string {
  return memberWords(member.username, member.userId);
}

const SET_UP_WAIT = "Turns on once the scoring set-up loads.";

type Props = {
  /** The member open in the panel, as their row was when opened; null closes it. */
  member: CreditRow | null;
  /** The scoring set-up; null while it loads or when it could not load. */
  config: ScoringConfig | null;
  /** Change the score is an Admin's and up (`PUT .../:userId/override`). */
  canChange: boolean;
  onClose: () => void;
};

/**
 * Board 1C in the 440px side panel: score and tier, what the score is made
 * of, the History from the audit read (who changed it and why), and Change
 * the score. The panel itself never remounts, so it keeps the opener for the
 * focus it hands back.
 *
 * The top score is the set-up's `max_score`. Until the set-up loads the
 * panel claims none, and Change the score stays off: the API puts no upper
 * bound on a new score, so this check is the only one (review L3 on #5252).
 */
export default function MemberScorePanel({
  member,
  config,
  canChange,
  onClose,
}: Props) {
  const maxScore = config?.maxScore ?? null;
  const userId = member?.userId ?? "";
  const username = member?.username?.trim() ?? "";
  const detailQ = useQuery({
    queryKey: [...CREDIT_QUERY_ROOT, "member", userId],
    queryFn: () => getScoreDetail(userId),
    enabled: userId !== "",
  });
  const auditQ = useQuery({
    queryKey: [...CREDIT_QUERY_ROOT, "audit", userId],
    queryFn: () => getCreditScoreAudit(userId),
    enabled: userId !== "",
  });

  const detail = detailQ.data ?? null;
  const score = detail?.score ?? member?.score ?? 0;
  const tier = detail?.tier ?? member?.tier ?? "";
  const updated = auditQ.data?.[0]?.timestamp || member?.updatedAt || null;
  const line = [
    `Credit score ${formatCount(score)}`,
    tierWords(tier),
    ...(updated ? [`updated ${formatDateTimeLine(updated)}`] : []),
  ].join(" · ");

  return (
    <DetailPanel
      open={member !== null}
      title={member ? memberTitle(member) : "Member"}
      meta={
        member ? (
          <span className="flex min-w-0 flex-col items-start gap-1">
            {/* D3 (#3667): the kit's words; with no username, "Copy user ID". */}
            <IdCopy
              id={member.userId}
              copyLabel={
                username ? `Copy user ID of ${username}` : "Copy user ID"
              }
            />
            <span className="text-ggc-body text-ggc-ink-muted tabular-nums">
              {line}
            </span>
          </span>
        ) : null
      }
      density="roomy"
      closeLabel="Close member"
      recordId={member?.userId}
      onClose={onClose}
      footer={
        member ? (
          <div className="flex justify-end">
            <ButtonLink
              variant="primary"
              href={memberLinks(member.userId, null, false).hub}
            >
              Open member
            </ButtonLink>
          </div>
        ) : undefined
      }
    >
      {member ? (
        <>
          <KeyValueList
            parts={[
              {
                items: [
                  {
                    label: "Score",
                    value:
                      maxScore === null
                        ? formatCount(score)
                        : `${formatCount(score)} of ${formatCount(maxScore)}`,
                  },
                  { label: "Tier", value: tierLine(tier, config) },
                ],
              },
            ]}
          />
          <PanelPart title="What the score is made of">
            <MadeOf detailQ={detailQ} config={config} />
          </PanelPart>
          <PanelPart title="History">
            <History auditQ={auditQ} />
          </PanelPart>
          {canChange ? (
            <PanelPart title="Change the score">
              {/* Keyed by member: a score, reason or answer typed for one
                  member never carries to the next one opened. */}
              <ChangeScore
                key={member.userId}
                userId={member.userId}
                currentScore={score}
                maxScore={maxScore}
              />
            </PanelPart>
          ) : (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {VIEWER_NOTE}
            </p>
          )}
        </>
      ) : null}
    </DetailPanel>
  );
}

/** "Gold (501 to 800)": the tier in words, and its range from the set-up when it has one. */
function tierLine(tier: string, config: ScoringConfig | null): string {
  const words = tierWords(tier);
  const band = config?.tiers.find(
    (item) => item.name.toLowerCase() === tier.trim().toLowerCase(),
  );
  return band
    ? `${words} (${formatCount(band.min)} to ${formatCount(band.max)})`
    : words;
}

/** One titled part of the panel body, named by its heading. */
function PanelPart({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-2.5"
    >
      <h3
        id={headingId}
        className="text-ggc-card-title text-ggc-ink m-0 font-bold"
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

function MadeOf({
  detailQ,
  config,
}: {
  detailQ: UseQueryResult<ScoreDetail | null>;
  config: ScoringConfig | null;
}) {
  if (detailQ.isPending || detailQ.isError) {
    return (
      <>
        {detailQ.isError ? null : (
          <StateBlock
            variant="loading"
            shape="lines"
            label="Loading what the score is made of"
          />
        )}
        <ErrorLine
          error={detailQ.isError ? detailQ.error : null}
          op="read"
          about="Could not load what the score is made of."
          onRetry={() => void detailQ.refetch()}
          onReload={() => void detailQ.refetch()}
          listHref="/credit-score"
        />
      </>
    );
  }
  const parts =
    config && detailQ.data ? scoreParts(config, detailQ.data.breakdown) : null;
  if (!parts) {
    return <StateBlock variant="notYet" label="What the score is made of" />;
  }
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {parts.map((part) => (
        <PartLine
          key={part.key}
          label={`${part.label} · ${formatCount(part.percent)}%`}
          points={formatCount(part.points)}
          share={part.share}
        />
      ))}
      {/* The bonus is part of a GoGoPass member's stored score, but the read
          does not send it (#5294): drawn greyed, never left out. */}
      <StateBlock variant="waiting">
        <PartLine label={BONUS_LABEL} points={EMPTY_VALUE} share={0} />
      </StateBlock>
      <p className="text-ggc-caption text-ggc-ink-faint m-0">{PARTS_NOTE}</p>
    </div>
  );
}

/** One part of the score: its name and weight, its points, and how full it is. */
function PartLine({
  label,
  points,
  share,
}: {
  label: string;
  points: string;
  /** 0 to 1. */
  share: number;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-ggc-body text-ggc-ink flex justify-between gap-3 tabular-nums">
        <span>{label}</span>
        <span className="font-bold">{points}</span>
      </div>
      <span
        aria-hidden="true"
        className="rounded-ggc-pill bg-ggc-subtle block h-2 overflow-hidden"
      >
        <span
          className="bg-ggc-accent block h-full"
          style={{ width: `${share * 100}%` }}
        />
      </span>
    </div>
  );
}

function History({ auditQ }: { auditQ: UseQueryResult<ScoreAuditRow[]> }) {
  if (auditQ.isPending || auditQ.isError) {
    return (
      <>
        {auditQ.isError ? null : (
          <StateBlock
            variant="loading"
            shape="lines"
            label="Loading the history"
          />
        )}
        <ErrorLine
          error={auditQ.isError ? auditQ.error : null}
          op="read"
          about="Could not load the history."
          onRetry={() => void auditQ.refetch()}
          onReload={() => void auditQ.refetch()}
          listHref="/credit-score"
        />
      </>
    );
  }
  const lines = historyLines(auditQ.data);
  if (lines.length === 0) {
    return (
      <p className="text-ggc-body text-ggc-ink-muted m-0">No changes yet.</p>
    );
  }
  // Its own list, not KeyValueList: that keys rows by label, and two changes
  // in the same minute share one.
  return (
    <ol className="m-0 flex list-none flex-col p-0">
      {lines.map((entry) => (
        <li
          key={entry.key}
          className="border-ggc-line text-ggc-body grid grid-cols-[140px_minmax(0,1fr)] gap-3 border-t py-2 tabular-nums"
        >
          <span className="text-ggc-ink-muted">
            {formatDateTimeLine(entry.when)}
          </span>
          <span className="text-ggc-ink min-w-0 [overflow-wrap:anywhere]">
            {entry.text}
          </span>
        </li>
      ))}
    </ol>
  );
}

function ChangeScore({
  userId,
  currentScore,
  maxScore,
}: {
  userId: string;
  currentScore: number;
  /** The set-up's top score; null until it loads, which keeps the form off. */
  maxScore: number | null;
}) {
  const queryClient = useQueryClient();
  const [scoreText, setScoreText] = useState("");
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const pendingChange = useRef<ScoreChange | null>(null);
  const off = maxScore === null;
  const check = off
    ? { value: null, error: null }
    : newScoreCheck(scoreText, maxScore);

  const change = useMutation({
    mutationFn: (body: ScoreChange) => putCreditScoreOverride(userId, body),
    onSuccess: (_answer, body) => {
      setDone(
        `Score changed from ${formatCount(currentScore)} to ${formatCount(body.newScore)}.`,
      );
      setScoreText("");
      setReason("");
      void queryClient.invalidateQueries({ queryKey: CREDIT_QUERY_ROOT });
    },
  });
  function sendChange(body: ScoreChange) {
    pendingChange.current = body;
    change.mutate(body);
  }
  function replayChange() {
    const body = pendingChange.current;
    if (!body || change.isPending) return;
    change.mutate(body);
  }

  const ready =
    !off && check.value !== null && reason !== "" && !change.isPending;
  // Change score turns off while it runs, which drops focus. The confirmation
  // (a change clears both fields) or the refusal takes it once, when it
  // appears (review L3 on #5252, and L4 of round 2).
  const focusOnShow = useCallback((node: HTMLElement | null) => {
    node?.focus();
  }, []);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-3">
        <FormField
          label="New score"
          type="number"
          inputMode="numeric"
          min={0}
          max={maxScore ?? undefined}
          step={1}
          className="w-[140px]"
          value={scoreText}
          state={check.error ? "invalid" : "default"}
          help={
            off
              ? SET_UP_WAIT
              : (check.error ?? `From 0 to ${formatCount(maxScore)}.`)
          }
          disabled={off || change.isPending}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            setDone(null);
            setScoreText(event.target.value);
          }}
        />
        <FormField
          as="select"
          label="Reason"
          className="w-[220px]"
          options={REASON_OPTIONS}
          value={reason}
          disabled={off || change.isPending}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            setDone(null);
            setReason(event.target.value);
          }}
        />
      </div>
      <p className="text-ggc-caption text-ggc-ink-muted m-0">{CHANGE_NOTE}</p>
      {/* The override stores no note yet (#5293), so the drawn note waits. */}
      <StateBlock variant="waiting">
        <FormField
          as="textarea"
          label="Note (saved with the change)"
          placeholder="What happened, and the ticket number"
          rows={2}
          value=""
          readOnly
        />
      </StateBlock>
      <ErrorLine
        error={change.error}
        op="write"
        about="Could not change this score."
        fields={CHANGE_FIELDS}
        onFixField={(field) => {
          const label = CHANGE_FIELDS[field as keyof typeof CHANGE_FIELDS];
          if (label) focusLabeled(label);
        }}
        onRetry={replayChange}
        onReload={replayChange}
        onCheck={() => {
          void queryClient.invalidateQueries({ queryKey: CREDIT_QUERY_ROOT });
        }}
        listHref="/credit-score"
      />
      {done ? (
        <Notice ref={focusOnShow} tabIndex={-1} tone="confirmation">
          {done}
        </Notice>
      ) : null}
      <div>
        <Button
          disabled={!ready}
          onClick={() => {
            if (!ready || check.value === null) return;
            sendChange({ newScore: check.value, reason });
          }}
        >
          Change score
        </Button>
      </div>
    </div>
  );
}

type ScoreChange = { newScore: number; reason: string };

const CHANGE_FIELDS = {
  newScore: "New score",
  reason: "Reason",
} as const;
