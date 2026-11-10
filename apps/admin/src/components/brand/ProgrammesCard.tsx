"use client";

import { useState } from "react";

import Badge from "@/components/ui/badge/Badge";
import { ControlButton, ControlLink } from "@/components/ui/control/Control";
import {
  CONTROL_BASE,
  controlHeight,
  controlPadding,
  controlRole,
  controlText,
} from "@/components/ui/control/controlTokens";
import type { BrandPageView, BrandProgramme } from "@/types/brandPages";

import { ALL_TAB, countryLabel, formatRate } from "./brandPageDisplay";
import {
  CARD_CLASS,
  CardDescription,
  CardTitle,
  Chip,
  saveErrorMessage,
} from "./brandPageUi";
import LinkSuggestionPanel from "./LinkSuggestionPanel";
import ProgrammeStateTag from "./ProgrammeStateTag";

function Fact({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "warning";
}) {
  return (
    <span className="text-head-sm text-gray-600 dark:text-gray-400">
      {label}{" "}
      <b
        className={
          tone === "warning"
            ? "font-medium text-amber-700 dark:text-amber-600"
            : "font-medium text-gray-900 dark:text-white"
        }
      >
        {value}
      </b>
    </span>
  );
}

function ProgrammeRow({
  programme,
  view,
  canMakeMain,
  suggested,
  busy,
  onMakeMain,
}: {
  programme: BrandProgramme;
  view: string;
  canMakeMain: boolean;
  /** The suggested main link for this tab's country (#2879). */
  suggested: boolean;
  busy: boolean;
  onMakeMain: () => void;
}) {
  const muted = programme.state !== "live";
  const box = programme.is_main
    ? "border-2 border-brand-500 bg-brand-50 dark:border-brand-400 dark:bg-brand-500/10"
    : "border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.02]";
  const approval = `${programme.total_approval_days} days${
    programme.approval_is_default ? " (default)" : ""
  }`;
  const mainLabel =
    view === ALL_TAB ? "Main link · every country" : `Main link · ${view}`;
  const mainElsewhere = programme.main_in.filter((c) => c !== view);
  return (
    <div
      data-programme
      className={`flex flex-col gap-3 rounded-xl px-5 py-4 sm:flex-row sm:items-center sm:justify-between ${box}`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-programme-name
            className={`text-head-sm font-semibold ${
              muted
                ? "text-gray-400 dark:text-gray-400"
                : "text-gray-900 dark:text-white"
            }`}
          >
            {programme.name}
          </span>
          {programme.is_main ? (
            <Badge size="sm" color="primary">
              {mainLabel}
            </Badge>
          ) : (
            <ProgrammeStateTag state={programme.state} />
          )}
          {suggested ? (
            <Badge size="sm" color="success">
              Suggested
            </Badge>
          ) : null}
          {programme.is_worldwide ? (
            <Badge size="sm" color="primary">
              Worldwide
            </Badge>
          ) : null}
          {!programme.is_main && mainElsewhere.length ? (
            <Badge size="sm" color="light">
              Main in {mainElsewhere.join(", ")}
            </Badge>
          ) : null}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <Chip>{programme.partner}</Chip>
          <Fact
            label="Highest rate"
            value={
              programme.highest_rate == null
                ? "needs check"
                : formatRate(programme.highest_rate)
            }
            tone={programme.highest_rate == null ? "warning" : undefined}
          />
          <Fact label="Total approval" value={approval} />
          {programme.is_worldwide ? null : (
            <Fact
              label="Countries"
              value={programme.countries.join(", ") || "—"}
            />
          )}
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        <ControlLink
          href={`/brands/${programme.offer_id}?country=${view}`}
          size="S"
        >
          Open programme<span className="sr-only"> {programme.name}</span>
        </ControlLink>
        {canMakeMain ? (
          <ControlButton
            role="secondary"
            size="S"
            disabled={busy}
            onClick={onMakeMain}
          >
            Make main link<span className="sr-only"> {programme.name}</span>
          </ControlButton>
        ) : null}
      </div>
    </div>
  );
}

function CountryTabs({
  page,
  onPick,
}: {
  page: BrandPageView;
  onPick: (code: string) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Country"
      className="mt-4 flex flex-wrap gap-2"
    >
      {page.tabs.map((tab) => {
        const selected = tab.code === page.view;
        return (
          <button
            key={tab.code}
            type="button"
            role="tab"
            aria-selected={selected}
            title={countryLabel(tab.code)}
            onClick={() => onPick(tab.code)}
            className={`${CONTROL_BASE} ${controlHeight("S")} ${controlPadding("S")} ${controlText("S")} ${controlRole(selected ? "primary" : "secondary")} gap-1.5`}
          >
            {tab.code === ALL_TAB ? "All" : tab.code}
            <span className="rounded-full bg-black/10 px-1.5 dark:bg-white/10">
              {tab.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Every link of the brand, from any partner, with a tab per country. On a
 * country tab the coloured row is that country's main link; worldwide links
 * come next. Inactive links can never be the main link.
 */
export default function ProgrammesCard({
  page,
  onMakeMain,
  onPickTab,
  canPickMainLink,
}: {
  page: BrandPageView;
  onMakeMain: (offerId: string) => Promise<void>;
  onPickTab: (code: string) => void;
  /** #2890: setting the main link is Super Admin only on the API. */
  canPickMainLink: boolean;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isAll = page.view === ALL_TAB;
  const suggestions = page.link_suggestions ?? [];
  // Rows are marked on a country tab only; the All tab lists every country.
  const suggestedId = isAll
    ? null
    : (suggestions.find((s) => s.country === page.view)?.suggested_offer_id ??
      null);
  const needsPick = isAll
    ? page.countries_without_main
    : page.countries_without_main.filter((c) => c === page.view);
  // #2890: the API says, per programme, whether this admin's markets let
  // Make main link save it (`can_make_main`). An older API without it
  // leaves the role gate alone, as before.
  const choices = page.programmes.filter(
    (p) => p.state === "live" && !p.is_main,
  );
  const outsideMarkets =
    canPickMainLink &&
    choices.length > 0 &&
    choices.every((p) => p.can_make_main === false);

  const makeMain = async (offerId: string) => {
    setBusyId(offerId);
    setError(null);
    try {
      await onMakeMain(offerId);
    } catch (e) {
      setError(saveErrorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className={CARD_CLASS}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>Programmes ({page.link_total})</CardTitle>
          <CardDescription>
            Every tracking link for {page.brand.name}. Pick a country to see
            what customers there get. The coloured one is that country&apos;s
            main link and sits on top; worldwide links come next.
            {isAll
              ? " A main link picked here is used in every country it works in."
              : ""}
          </CardDescription>
        </div>
        <ControlButton
          role="secondary"
          disabled
          title="Adding a programme to a brand comes with the grouping tool."
        >
          + Add programme
        </ControlButton>
      </div>

      <CountryTabs page={page} onPick={onPickTab} />

      {!isAll ? (
        <p className="text-head-sm mt-4 text-gray-800 dark:text-gray-300">
          <b className="font-semibold text-gray-900 dark:text-white">
            {countryLabel(page.view)} customers see{" "}
            {formatRate(page.customer_rate)}
          </b>{" "}
          <span className="text-gray-600 dark:text-gray-400">
            ·{" "}
            {page.main_link
              ? `from ${page.view}'s main link`
              : `until ${page.view}'s main link is chosen`}
          </span>
        </p>
      ) : null}

      <LinkSuggestionPanel
        suggestions={suggestions}
        programmes={page.programmes}
        canPickMainLink={canPickMainLink}
      />

      {needsPick.length ? (
        <p className="text-head-sm mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-600">
          {!canPickMainLink
            ? `No main link for ${needsPick.join(", ")} yet. Only a Super Admin can pick one. Until then the app keeps showing each link as its own card, like today.`
            : outsideMarkets
              ? `No main link for ${needsPick.join(", ")} yet. Picking one would change links outside your markets, so ask head office to pick it. Until then the app keeps showing each link as its own card, like today.`
              : `No main link for ${needsPick.join(", ")} yet. Pick one with “Make main link”. Until then the app keeps showing each link as its own card, like today.`}
        </p>
      ) : null}
      {error ? (
        <p className="text-head-sm mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex flex-col gap-2.5">
        {page.programmes.map((p) => (
          <ProgrammeRow
            key={p.offer_id}
            programme={p}
            view={page.view}
            canMakeMain={
              canPickMainLink &&
              p.can_make_main !== false &&
              p.state === "live" &&
              !p.is_main
            }
            suggested={p.offer_id === suggestedId}
            busy={busyId !== null}
            onMakeMain={() => void makeMain(p.offer_id)}
          />
        ))}
      </div>
    </section>
  );
}
