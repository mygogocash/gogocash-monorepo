"use client";

import { useState, type FormEvent } from "react";
import toast from "react-hot-toast";

import SecondaryButton from "@/components/ui/button/SecondaryButton";
import {
  useProgrammeRules,
  useRecordProgrammeRules,
  type ProgrammeRulesHistoryRow,
  type ProgrammeRulesView,
} from "@/lib/api/programmeRulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  CASHBACK_RULE_LABEL,
  allowedNeedsNote,
  bangkokToday,
  methodLabels,
  partnerTermsSummary,
  programmeRulesStatusLines,
} from "@/lib/programmeRules";

type MethodChoice = "" | "allowed" | "prohibited";

const TONE_CLASS = {
  ok: "border-green-300 bg-green-50 text-emerald-900 dark:border-green-800 dark:bg-green-950/30 dark:text-success-600",
  warn: "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-600",
  block:
    "border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-500",
} as const;

const FIELD_CLASS =
  "text-head-sm w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90";

/** Start the form from the last record, else from the partner text reading. */
function initialChoices(
  view: ProgrammeRulesView,
): Record<string, MethodChoice> {
  const source = view.current ?? view.partner_terms;
  const choices: Record<string, MethodChoice> = {};
  for (const method of view.methods) {
    choices[method.key] = source?.prohibited_methods.includes(method.key)
      ? "prohibited"
      : source?.allowed_methods.includes(method.key)
        ? "allowed"
        : "";
  }
  return choices;
}

function RecordRulesForm({
  view,
  offerId,
  onDone,
}: {
  view: ProgrammeRulesView;
  offerId: string;
  onDone: () => void;
}) {
  const record = useRecordProgrammeRules(offerId);
  const [choices, setChoices] = useState(() => initialChoices(view));
  // No default, like "Partner allows cashback": the operator answers.
  const [cashback, setCashback] = useState<"" | "allowed" | "prohibited">("");
  const [sourceUrl, setSourceUrl] = useState(view.current?.source_url ?? "");
  const [checkedOn, setCheckedOn] = useState(bangkokToday());
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const needsNote = cashback === "allowed" && allowedNeedsNote(view);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!cashback) {
      setError("Choose whether the partner allows cashback.");
      return;
    }
    const keys = (choice: MethodChoice) =>
      Object.entries(choices)
        .filter(([, value]) => value === choice)
        .map(([key]) => key);
    try {
      await record.mutateAsync({
        allowed_methods: keys("allowed"),
        prohibited_methods: keys("prohibited"),
        cashback,
        source_url: sourceUrl.trim(),
        checked_on: checkedOn,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      toast.success("Programme rules recorded.");
      onDone();
    } catch (failure) {
      setError(getApiErrorMessage(failure));
    }
  };

  return (
    <form
      onSubmit={submit}
      aria-label="Record programme rules"
      className="space-y-4 rounded-lg border border-gray-200 p-3 dark:border-gray-800"
    >
      <fieldset className="min-w-0">
        <legend className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
          Partner allows cashback
        </legend>
        <div className="mt-2 flex flex-wrap gap-4">
          {(["allowed", "prohibited"] as const).map((value) => (
            <label
              key={value}
              className="text-head-sm flex items-center gap-2 text-gray-800 dark:text-gray-300"
            >
              <input
                type="radio"
                name={`programme-rules-cashback-${offerId}`}
                checked={cashback === value}
                onChange={() => setCashback(value)}
              />
              {CASHBACK_RULE_LABEL[value]}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="min-w-0">
        <legend className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
          Promotion methods in the partner&apos;s terms
        </legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {view.methods.map((method) => (
            <label
              key={method.key}
              className="text-head-sm flex items-center justify-between gap-3 text-gray-800 dark:text-gray-300"
            >
              <span>{method.label}</span>
              <select
                aria-label={method.label}
                value={choices[method.key] ?? ""}
                onChange={(event) =>
                  setChoices((prev) => ({
                    ...prev,
                    [method.key]: event.target.value as MethodChoice,
                  }))
                }
                className="rounded-md border border-gray-300 bg-white px-2 py-1 dark:border-gray-600 dark:bg-gray-900"
              >
                <option value="">Not stated</option>
                <option value="allowed">Allowed</option>
                <option value="prohibited">Prohibited</option>
              </select>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-head-sm block text-gray-800 dark:text-gray-300">
          Link to the partner&apos;s terms
          <input
            type="url"
            required
            placeholder="https://"
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
            className={`mt-1 ${FIELD_CLASS}`}
          />
        </label>
        <label className="text-head-sm block text-gray-800 dark:text-gray-300">
          Checked on
          <input
            type="date"
            required
            max={bangkokToday()}
            value={checkedOn}
            onChange={(event) => setCheckedOn(event.target.value)}
            className={`mt-1 ${FIELD_CLASS}`}
          />
        </label>
      </div>

      <label className="text-head-sm block text-gray-800 dark:text-gray-300">
        Note{needsNote ? " (required)" : " (optional)"}
        <textarea
          rows={2}
          maxLength={500}
          required={needsNote}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          className={`mt-1 ${FIELD_CLASS}`}
        />
        {needsNote ? (
          <span className="text-head-sm-desc mt-1 block text-amber-700 dark:text-amber-600">
            The partner&apos;s text reads as prohibiting cashback. Say what
            shows it is allowed (for example the account manager&apos;s written
            answer).
          </span>
        ) : null}
      </label>

      {error ? (
        <p
          role="alert"
          className="text-head-sm rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300"
        >
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <SecondaryButton
          type="submit"
          variant="blue"
          disabled={record.isPending}
        >
          {record.isPending ? "Saving…" : "Save rules"}
        </SecondaryButton>
        <SecondaryButton onClick={onDone} disabled={record.isPending}>
          Cancel
        </SecondaryButton>
      </div>
    </form>
  );
}

/** One line of the record history, newest first. */
function historyLine(row: ProgrammeRulesHistoryRow): string {
  const cashback = `cashback ${CASHBACK_RULE_LABEL[row.cashback].toLowerCase()}`;
  if (row.kind === "operator") {
    const by = row.recorded_by_label ? ` by ${row.recorded_by_label}` : "";
    const differs = row.contradicts_partner_terms
      ? " (differs from the partner text)"
      : "";
    const note = row.note ? ` · ${row.note}` : "";
    return `Recorded ${row.checked_on ?? ""}${by}: ${cashback}${differs}${note}`;
  }
  const what = row.sequence === 1 ? "first seen" : "changed";
  return `Partner terms ${what} ${row.recorded_at?.slice(0, 10) ?? ""}: ${cashback}`;
}

/**
 * #3130 slice D: a programme's dated promotion rules on its brand page.
 *
 * Shows whether it may go live (the server's answer), what the partner's own
 * text appears to say, and the record history. A Super Admin records the
 * rules from the partner's terms; each save adds a new dated record and never
 * replaces one. The API enforces the role, the market and the go-live rule.
 */
export function ProgrammeRulesPanel({
  offerId,
}: {
  offerId: string | undefined;
}) {
  const rules = useProgrammeRules(offerId);
  const [recording, setRecording] = useState(false);
  const view = rules.data;
  if (!offerId || rules.isLoading) return null;
  if (rules.isError) {
    return (
      <p className="text-head-sm text-gray-600 dark:text-gray-400">
        Programme rules could not be loaded. {getApiErrorMessage(rules.error)}
      </p>
    );
  }
  if (!view) return null;

  const summary = partnerTermsSummary(view);
  return (
    <section
      aria-label="Programme rules"
      className="min-w-0 space-y-3"
      data-testid="programme-rules-panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h5 className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
            Programme rules
          </h5>
          <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
            The promotion methods the partner allows, from its terms. Needed
            before this programme can go live; re-check monthly.
          </p>
        </div>
        {!recording ? (
          <SecondaryButton onClick={() => setRecording(true)}>
            {view.current ? "Record a re-check" : "Record rules"}
          </SecondaryButton>
        ) : null}
      </div>

      <div className="space-y-2">
        {programmeRulesStatusLines(view).map((line) => (
          <p
            key={line.text}
            role="status"
            className={`text-head-sm rounded-lg border px-3 py-2 ${TONE_CLASS[line.tone]}`}
          >
            {line.text}
          </p>
        ))}
      </div>

      {view.current ? (
        <dl className="text-head-sm grid gap-1 text-gray-800 sm:grid-cols-[auto_1fr] sm:gap-x-4 dark:text-gray-300">
          <dt className="font-medium">Prohibited</dt>
          <dd>
            {methodLabels(view.current.prohibited_methods, view.methods) ||
              "None recorded"}
          </dd>
          <dt className="font-medium">Allowed</dt>
          <dd>
            {methodLabels(view.current.allowed_methods, view.methods) ||
              "None recorded"}
          </dd>
          <dt className="font-medium">Source</dt>
          <dd className="min-w-0 break-all">
            <a
              href={view.current.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-700 dark:text-brand-400 underline"
            >
              {view.current.source_url}
            </a>
          </dd>
        </dl>
      ) : null}

      {summary ? (
        <details className="text-head-sm text-gray-800 dark:text-gray-300">
          <summary className="cursor-pointer">{summary}</summary>
          {view.partner_terms?.text ? (
            <pre className="text-head-sm-desc mt-2 max-h-60 overflow-auto rounded-lg bg-gray-50 p-3 whitespace-pre-wrap dark:bg-white/[0.03]">
              {view.partner_terms.text}
            </pre>
          ) : null}
        </details>
      ) : null}

      {recording ? (
        <RecordRulesForm
          view={view}
          offerId={offerId}
          onDone={() => setRecording(false)}
        />
      ) : null}

      {view.history.length > 0 ? (
        <details className="text-head-sm text-gray-800 dark:text-gray-300">
          <summary className="cursor-pointer">
            History ({view.history.length})
          </summary>
          <ol className="mt-2 space-y-1">
            {view.history.map((row) => (
              <li key={`${row.kind}-${row.sequence}`}>{historyLine(row)}</li>
            ))}
          </ol>
        </details>
      ) : null}
    </section>
  );
}
