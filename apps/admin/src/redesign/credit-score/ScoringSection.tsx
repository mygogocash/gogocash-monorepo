"use client";

import {
  useMutation,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useCallback, useId, useRef, useState, type ChangeEvent } from "react";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import { focusLabeled } from "../ui/focusLabeled";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import { saveScoringConfig } from "./creditScoreApi";
import {
  CREDIT_QUERY_ROOT,
  GOGOPASS_BONUS_PERCENT,
  checkDraft,
  configBody,
  draftFrom,
  formatCount,
  savedNote,
  tierWords,
  type ScoringConfig,
  type ScoringDraft,
} from "./creditScoreModel";

/**
 * The API has no nightly run: a member's score and tier are worked out again
 * when they open their rating in the app (`getOrRefreshCustomerRating`), and
 * an admin's change keeps its score and tier until an admin changes it again
 * (#4070 OD1). The tier counts are of the tiers members hold, so after a
 * limit moves they count members by their old tier until then (review L2 on
 * #5252, round 3).
 */
const APPLY_NOTE =
  "New weights and tier limits apply the next time each member's score is worked out, which happens when they open their rating in the app. Until then each member keeps the score and tier they hold now, and the tier counts above count them there. A score an admin changed keeps its score and tier until an admin changes it again.";

/** The GoGoPass bonus the API adds on top of the weights (review M1 on #5252, round 3). */
function bonusLine(maxScore: number): string {
  return `A GoGoPass member's score gets ${GOGOPASS_BONUS_PERCENT}% on top, up to ${formatCount(maxScore)}.`;
}

type Changed = { weights: boolean; limits: boolean };

/** The body Save weights sent, kept so Reload sends that same body. */
type SaveAttempt = {
  body: ReturnType<typeof configBody>;
  changed: Changed;
};

const COUNT_WORDS: Record<number, string> = {
  2: "two",
  3: "three",
  4: "four",
  5: "five",
};

type Props = {
  configQ: UseQueryResult<ScoringConfig>;
  /** Save weights is the Super Admin's (`PUT /admin/credit-scores/config`). */
  canEdit: boolean;
  /**
   * A Super Admin who is not head office (#5326): the set-up is read only
   * here, and a note says why.
   */
  headOfficeOnly: boolean;
};

/** Why a Super Admin outside head office has no Edit (#5326). */
const HEAD_OFFICE_NOTE =
  "How a score is worked out is set by head office for every country, so it is read only here. You can still change a member's score.";

/**
 * "How a score is worked out": board 1A's one line with Edit, and board 1B's
 * edit mode with the running total, the tier limits and Save weights.
 */
export default function ScoringSection({
  configQ,
  canEdit,
  headOfficeOnly,
}: Props) {
  const headingId = useId();
  const [draft, setDraft] = useState<ScoringDraft | null>(null);
  /** The last save's confirmation, until the next Edit. */
  const [saved, setSaved] = useState<string | null>(null);
  // Cancel and Save weights unmount the form; focus goes back to Edit, not
  // the page body (review L3 on #5252).
  const returnFocus = useRef(false);
  const editRef = useCallback((node: HTMLButtonElement | null) => {
    if (node && returnFocus.current) {
      returnFocus.current = false;
      node.focus();
    }
  }, []);
  function closeEdit() {
    returnFocus.current = true;
    setDraft(null);
  }

  let body;
  if (configQ.isPending || configQ.isError) {
    body = (
      <>
        {configQ.isError ? null : (
          <StateBlock
            variant="loading"
            shape="lines"
            count={1}
            label="Loading how a score is worked out"
          />
        )}
        <ErrorLine
          error={configQ.isError ? configQ.error : null}
          op="read"
          about="Could not load how a score is worked out."
          onRetry={() => void configQ.refetch()}
          onReload={() => void configQ.refetch()}
          listHref="/credit-score"
        />
      </>
    );
  } else if (draft) {
    body = (
      <EditWeights
        config={configQ.data}
        draft={draft}
        onDraft={setDraft}
        onCancel={closeEdit}
        onSaved={(changed) => {
          closeEdit();
          setSaved(savedNote(changed));
        }}
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          {configQ.data.weights.map((weight) => (
            <span
              key={weight.key}
              className="text-ggc-body text-ggc-ink-muted tabular-nums"
            >
              <span>{weight.label}</span>{" "}
              <b className="text-ggc-ink">{`${formatCount(weight.percent)}%`}</b>
            </span>
          ))}
          {canEdit ? (
            <Button
              ref={editRef}
              variant="secondary"
              size="sm"
              className="ml-auto"
              onClick={() => {
                setSaved(null);
                setDraft(draftFrom(configQ.data));
              }}
            >
              Edit
            </Button>
          ) : null}
        </div>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {bonusLine(configQ.data.maxScore)}
        </p>
        {headOfficeOnly && !canEdit ? (
          <Notice tone="rule">{HEAD_OFFICE_NOTE}</Notice>
        ) : null}
        {saved ? <Notice tone="confirmation">{saved}</Notice> : null}
      </div>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex min-w-0 flex-col gap-3 border px-5 py-4"
    >
      <h2 id={headingId} className="text-ggc-body text-ggc-ink m-0 font-bold">
        How a score is worked out
      </h2>
      {body}
    </section>
  );
}

function EditWeights({
  config,
  draft,
  onDraft,
  onCancel,
  onSaved,
}: {
  config: ScoringConfig;
  draft: ScoringDraft;
  onDraft: (draft: ScoringDraft) => void;
  onCancel: () => void;
  /** What the save changed, for the confirmation's words. */
  onSaved: (changed: Changed) => void;
}) {
  const queryClient = useQueryClient();
  const pendingSave = useRef<SaveAttempt | null>(null);
  const check = checkDraft(config, draft);
  const save = useMutation({
    // The body is taken when Save weights is pressed; the fields stay off
    // while the save runs, so Reload sends that same body.
    mutationFn: (attempted: SaveAttempt) => saveScoringConfig(attempted.body),
    onSuccess: (_answer, attempted) => {
      void queryClient.invalidateQueries({
        queryKey: [...CREDIT_QUERY_ROOT, "config"],
      });
      onSaved(attempted.changed);
    },
  });
  const fields = Object.fromEntries(
    config.weights.map((weight) => [weight.key, `${weight.label} (%)`]),
  );
  function sendSave() {
    const attempted: SaveAttempt = {
      body: configBody(config, draft),
      changed: {
        weights: check.weightsDirty,
        limits: check.limitsDirty,
      },
    };
    pendingSave.current = attempted;
    save.mutate(attempted);
  }
  function replaySave() {
    const attempted = pendingSave.current;
    if (!attempted || save.isPending) return;
    save.mutate(attempted);
  }

  const total = check.totalHundredths;
  // Untouched weights are not judged: a stored 1/3 each reads 99.99%.
  const whole = total === 10_000 || !check.weightsDirty;
  const totalText =
    total === null ? EMPTY_VALUE : `${formatCount(total / 100)}%`;
  const countWord =
    COUNT_WORDS[config.weights.length] ?? String(config.weights.length);
  const lastTier = config.tiers.length - 1;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Edit mode. Save turns on when the weights add up to 100%.
      </p>
      <div className="flex flex-wrap items-start gap-3">
        {config.weights.map((weight) => {
          const error = check.weightErrors[weight.key];
          return (
            <FormField
              key={weight.key}
              label={`${weight.label} (%)`}
              type="number"
              inputMode="decimal"
              min={0}
              max={100}
              step="any"
              className="w-[180px]"
              value={draft.weights[weight.key] ?? ""}
              state={error ? "invalid" : "default"}
              help={error}
              disabled={save.isPending}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                onDraft({
                  ...draft,
                  weights: {
                    ...draft.weights,
                    [weight.key]: event.target.value,
                  },
                })
              }
            />
          );
        })}
        <div aria-live="polite" className="flex flex-col gap-1 pt-7">
          <span
            className={`text-ggc-body font-bold tabular-nums ${
              whole ? "text-ggc-ink" : "text-ggc-danger"
            }`}
          >
            {`${totalText} of 100%`}
          </span>
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`The ${countWord} must add up to 100%`}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        {config.tiers.map((tier, index) => {
          const label = `${tierWords(tier.name)} up to`;
          if (index === lastTier) {
            return (
              <FormField
                key={tier.name}
                label={label}
                type="number"
                className="w-[160px]"
                value={String(config.maxScore)}
                readOnly
                help="The top score"
              />
            );
          }
          const error = check.limitErrors[index];
          return (
            <FormField
              key={tier.name}
              label={label}
              type="number"
              inputMode="numeric"
              min={0}
              max={config.maxScore}
              step={1}
              className="w-[160px]"
              value={draft.limits[index] ?? ""}
              state={error ? "invalid" : "default"}
              help={error ?? undefined}
              disabled={save.isPending}
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                const limits = [...draft.limits];
                limits[index] = event.target.value;
                onDraft({ ...draft, limits });
              }}
            />
          );
        })}
      </div>
      <p className="rounded-ggc-lg border-ggc-line bg-ggc-subtle text-ggc-body text-ggc-ink-muted m-0 border px-3.5 py-3">
        {APPLY_NOTE}
      </p>
      <ErrorLine
        error={save.error}
        op="write"
        about="Could not save these scoring weights."
        fields={fields}
        onFixField={(field) => {
          const label = fields[field];
          if (label) focusLabeled(label);
        }}
        onRetry={replaySave}
        onReload={replaySave}
        onCheck={() => {
          void queryClient.invalidateQueries({
            queryKey: [...CREDIT_QUERY_ROOT, "config"],
          });
        }}
        listHref="/credit-score"
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={save.isPending}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button disabled={!check.canSave || save.isPending} onClick={sendSave}>
          Save weights
        </Button>
      </div>
    </div>
  );
}
