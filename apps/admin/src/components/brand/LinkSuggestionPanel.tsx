import type {
  BrandProgramme,
  LinkSuggestion,
  LinkSuggestionCandidate,
  LinkSuggestionReason,
} from "@/types/brandPages";

import { formatRate } from "./brandPageDisplay";

const REASONS: Record<LinkSuggestionReason, string> = {
  highest_rate: "Highest rate among the links that can be used.",
  close_call_shorter_approval:
    "Rates are within 0.1 point, so the shorter total approval wins.",
  tie: "Same rate and same approval; picked by name.",
  only_eligible_link: "The only link here that can be suggested.",
  no_eligible_link:
    "No link can be suggested: none is live, answered “Partner allows cashback” Yes, has a member rate and working taps.",
  rates_not_comparable:
    "No link is suggested: these links come from different partners, or one pays a fixed amount, so their rates cannot be ranked.",
};

const LEFT_OUT: Record<
  NonNullable<LinkSuggestionCandidate["excluded_reason"]>,
  string
> = {
  cashback_not_allowed: "partner does not allow cashback",
  not_live: "switched off or hidden",
  cashback_unanswered:
    "“Partner allows cashback” not answered (answer it on the programme)",
  no_member_rate: "no member rate set (Cashback % or a product-type rate)",
  taps_failing: "taps keep failing",
  partner_not_listing: "partner no longer lists it",
};

const CHECK_ERRORS: Record<string, string> = {
  provider_request_failed: "partner did not answer",
  provider_not_configured: "partner not set up",
  save_failed: "result not saved",
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * "28 Sep 2026" in Bangkok time (UTC+7, no daylight saving), like the rest of
 * the ops tooling. Built by hand so the month name never varies with the ICU
 * build ("Sep" vs "Sept").
 */
function day(value: string | null): string | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return null;
  const d = new Date(t + BANGKOK_OFFSET_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function approval(c: LinkSuggestionCandidate): string {
  return `${c.total_approval_days} days approval${
    c.approval_is_default ? " (default)" : ""
  }`;
}

/** The rate as the app shows it: a percent, or a fixed amount ("USD 6.37"). */
function shownRate(c: LinkSuggestionCandidate): string {
  return typeof c.rate === "number"
    ? formatRate(c.rate)
    : (c.member_rate ?? formatRate(null));
}

function candidateNotes(c: LinkSuggestionCandidate): string[] {
  const notes: string[] = [];
  const check = c.last_rate_check;
  const lastOk = day(check.last_success_at);
  if (check.state === "failed") {
    const why = check.error ? (CHECK_ERRORS[check.error] ?? check.error) : "";
    notes.push(
      `Last rate check failed${why ? ` (${why})` : ""}${
        lastOk ? `; last good check ${lastOk}` : ""
      }`,
    );
  } else if (check.state === "never") {
    notes.push("Rate never checked by the daily refresh");
  } else if (lastOk) {
    notes.push(`Rate checked ${lastOk}`);
  }
  if (c.recent_tap_failures > 0) {
    const last = day(c.last_tap_failure_at);
    notes.push(
      `${c.recent_tap_failures} failed tap${
        c.recent_tap_failures === 1 ? "" : "s"
      } in a row${last ? `, last ${last}` : ""}`,
    );
  }
  return notes;
}

function CandidateRow({
  candidate,
  suggested,
}: {
  candidate: LinkSuggestionCandidate;
  suggested: boolean;
}) {
  const status = suggested
    ? "Suggested"
    : candidate.eligible
      ? "Can be used"
      : `Left out: ${LEFT_OUT[candidate.excluded_reason ?? "not_live"]}`;
  const notes = candidateNotes(candidate);
  return (
    <li
      data-candidate
      className="flex flex-col gap-0.5 border-t border-gray-200 py-2 first:border-t-0 dark:border-gray-800"
    >
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span
          data-candidate-name
          className={`font-medium ${
            candidate.eligible
              ? "text-gray-900 dark:text-white"
              : "text-gray-600 dark:text-gray-400"
          }`}
        >
          {candidate.name}
        </span>
        <span className="text-gray-600 dark:text-gray-400">
          {candidate.partner} · {shownRate(candidate)} · {approval(candidate)}
        </span>
      </div>
      <span
        className={
          suggested
            ? "font-semibold text-gray-900 dark:text-white"
            : candidate.eligible
              ? "text-gray-800 dark:text-gray-300"
              : "text-gray-600 dark:text-gray-400"
        }
      >
        {status}
      </span>
      {notes.length ? (
        <span className="text-amber-700 dark:text-amber-600">
          {notes.join(" · ")}
        </span>
      ) : null}
    </li>
  );
}

function SuggestionBox({
  suggestion,
  programmes,
  canPickMainLink,
}: {
  suggestion: LinkSuggestion;
  programmes: BrandProgramme[];
  canPickMainLink: boolean;
}) {
  const pick = suggestion.candidates.find(
    (c) => c.offer_id === suggestion.suggested_offer_id,
  );
  const currentName =
    suggestion.current_main_offer_id &&
    (suggestion.candidates.find(
      (c) => c.offer_id === suggestion.current_main_offer_id,
    )?.name ??
      programmes.find((p) => p.offer_id === suggestion.current_main_offer_id)
        ?.name);
  const country = suggestion.country;
  const status = !pick
    ? null
    : suggestion.matches_main
      ? "Already the main link."
      : currentName
        ? `Main link now: ${currentName}.`
        : `No main link for ${country} yet.`;

  return (
    <div
      data-link-suggestion
      className="text-head-sm border-success-200 bg-success-50/40 dark:border-success-500/30 dark:bg-success-500/5 rounded-xl border px-4 py-3"
    >
      <h5 className="font-semibold text-gray-900 dark:text-white">
        Suggested main link · {country}
      </h5>
      {pick ? (
        <p className="mt-1 text-gray-800 dark:text-gray-300">
          <b className="font-semibold text-gray-900 dark:text-white">
            {pick.name}
          </b>{" "}
          <span>
            ({pick.partner}) · {shownRate(pick)} · {approval(pick)}
          </span>
        </p>
      ) : null}
      <p className="mt-1 text-gray-800 dark:text-gray-300">
        {REASONS[suggestion.reason]} {status}
      </p>
      {pick && !suggestion.matches_main ? (
        <p className="mt-1 text-gray-600 dark:text-gray-400">
          {canPickMainLink
            ? "Nothing changes until an admin uses “Make main link”."
            : "Nothing changes until a Super Admin makes it the main link."}
        </p>
      ) : null}
      {!suggestion.rates_comparable ? (
        <p className="mt-1 text-amber-700 dark:text-amber-600">
          Partners report rates differently (some after our fee, some before),
          and a fixed amount has no percent to compare.{" "}
          {canPickMainLink
            ? "Check each partner page, then pick one with “Make main link”."
            : "Check each partner page, then ask a Super Admin to pick the main link."}
        </p>
      ) : null}
      <details className="mt-2">
        <summary className="cursor-pointer text-gray-800 dark:text-gray-300">
          Compared links ({suggestion.candidates.length})
        </summary>
        <ul className="mt-1">
          {suggestion.candidates.map((c) => (
            <CandidateRow
              key={c.offer_id}
              candidate={c}
              suggested={c.offer_id === suggestion.suggested_offer_id}
            />
          ))}
        </ul>
        <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
          Rate = the member rate the app shows on each link: its Cashback %, or
          its best product-type rate when the Cashback % is 0. There is no
          separate main direct-order rate yet, so a category or boosted rate can
          count. Links from different partners, or a fixed amount beside a
          percent, are not ranked. Checked by the 05:00 daily refresh.
        </p>
      </details>
    </div>
  );
}

/**
 * The suggested main link per country (#2879, suggest only). It is advice:
 * a Super Admin still switches with “Make main link”, which is saved and
 * logged.
 */
export default function LinkSuggestionPanel({
  suggestions,
  programmes,
  canPickMainLink,
}: {
  suggestions: LinkSuggestion[];
  programmes: BrandProgramme[];
  canPickMainLink: boolean;
}) {
  if (!suggestions.length) return null;
  return (
    <div className="mt-4 flex flex-col gap-2.5">
      {suggestions.map((s) => (
        <SuggestionBox
          key={s.country}
          suggestion={s}
          programmes={programmes}
          canPickMainLink={canPickMainLink}
        />
      ))}
    </div>
  );
}
