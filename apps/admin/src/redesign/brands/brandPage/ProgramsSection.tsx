"use client";

import { useState } from "react";

import {
  ALL_TAB,
  countryLabel,
  formatRate,
} from "@/components/brand/brandPageDisplay";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { BrandPageView, BrandProgramme } from "@/types/brandPages";

import Button, { ButtonLink } from "../../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../../ui/DataTable";
import FilterBar from "../../ui/FilterBar";
import FormField from "../../ui/FormField";
import Notice from "../../ui/Notice";
import StatusPill from "../../ui/StatusPill";
import { countLabel } from "../brandsDisplay";
import { ErrorLine, SectionHead } from "../parts";
import StateBox from "../StateBox";
import {
  joinNames,
  placeWord,
  programApprovalSub,
  programCountries,
  programMaxCapLabel,
  programStatus,
  programsInOrder,
} from "./programDisplay";

type StatusFilter = "" | "live" | "waiting" | "paused" | "inactive";

function matchesStatus(program: BrandProgramme, filter: StatusFilter) {
  if (!filter) return true;
  if (filter === "live") return program.state === "live";
  if (filter === "waiting") return program.state === "pending_review";
  if (filter === "paused") return program.state === "hidden_by_partner";
  return (
    program.state === "inactive" ||
    program.state === "cashback_not_allowed" ||
    program.state === "rejected"
  );
}

const NOT_LIVE_TITLE = "Only a live program can be Primary";

/**
 * The brand page's programs on this tab: one partner tracking link per row,
 * its status with the reason, what members see, the approval days and where
 * it works, with Open and its place in the order.
 *
 * #4537 (canvas page 2A): "Main link" is now the Primary. On a country tab the
 * rows follow the country's order (Primary, 2nd, 3rd …) and every other
 * program has a picker that moves it (`PUT .../order`, superadmin on the
 * server). Customers get the Primary; when it stops working, the next live
 * program in the order takes over. A country with no Primary yet offers Make
 * primary on its live programs. The All tab, and an API from before the
 * order, keep the brand-wide pick (`PUT .../main-link`).
 */
export default function ProgramsSection({
  page,
  canEdit,
  onMakeMain,
  onMove,
  onAddProgram,
}: {
  page: BrandPageView;
  /** Superadmin, as the server's saves: the others see the places in words. */
  canEdit: boolean;
  /** The main-link save (All tab). Resolves after the save; throws with the API's error. */
  onMakeMain: (program: BrandProgramme) => Promise<void>;
  /** #4537: the order save. Resolves after the save; throws with the API's error. */
  onMove: (program: BrandProgramme, place: number) => Promise<void>;
  /**
   * Superadmin-only (#3983). Opens the Add program panel. Omit for viewers
   * and other roles so the button never shows.
   */
  onAddProgram?: () => void;
}) {
  const [status, setStatus] = useState<StatusFilter>("");
  const [partner, setPartner] = useState("");
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isAll = page.view === ALL_TAB;
  const order = isAll ? null : (page.program_order ?? null);
  const where = countryLabel(page.view);
  const primaryId = order?.primary_offer_id ?? null;
  const primary = primaryId
    ? (page.programmes.find((p) => p.offer_id === primaryId) ?? null)
    : null;
  const partners = [...new Set(page.programmes.map((p) => p.partner))].sort(
    (a, b) => a.localeCompare(b),
  );
  const q = search.trim().toLowerCase();
  const shown = programsInOrder(page.programmes).filter(
    (p) =>
      matchesStatus(p, status) &&
      (!partner || p.partner === partner) &&
      (!q ||
        p.name.toLowerCase().includes(q) ||
        p.offer_id.toLowerCase().includes(q)),
  );
  const needsPick = isAll
    ? page.countries_without_main
    : page.countries_without_main.filter((c) => c === page.view);

  const run = async (
    program: BrandProgramme,
    save: () => Promise<void>,
    fallback: string,
  ) => {
    setBusyId(program.offer_id);
    setError(null);
    try {
      await save();
    } catch (e) {
      setError(getApiErrorMessage(e, fallback));
    } finally {
      setBusyId(null);
    }
  };
  const makeMain = (program: BrandProgramme) =>
    run(
      program,
      () => onMakeMain(program),
      "The Primary could not be changed.",
    );
  const move = (program: BrandProgramme, place: number) =>
    run(
      program,
      () => onMove(program, place),
      "The order could not be changed.",
    );

  const makePrimaryButton = (
    p: BrandProgramme,
    save: (p: BrandProgramme) => Promise<void>,
  ) => (
    <Button
      size="sm"
      disabled={p.state !== "live" || busyId !== null}
      title={p.state === "live" ? undefined : NOT_LIVE_TITLE}
      onClick={() => void save(p)}
    >
      Make primary<span className="sr-only"> {p.name}</span>
    </Button>
  );

  /** Why the Primary is not the program customers get, under its pill. */
  const primarySub = (p: BrandProgramme) => {
    if (p.is_main) return undefined;
    if (p.state !== "live") return "Not live · the next live one is used";
    if (p.taps_failing) return "Taps failing · the next live one is used";
    return "Not in use · the next live one is used";
  };
  /** A program further down that customers get because the Primary can't serve. */
  const inUseSub = (p: BrandProgramme) => {
    if (!p.is_main || p.offer_id === primaryId) return undefined;
    return primary && primary.state !== "live"
      ? "In use · Primary is not live"
      : "In use · the Primary is not working";
  };

  const orderCell = (p: BrandProgramme) => {
    // The All tab, or an API from before the order: the brand-wide pick.
    if (!order) {
      if (p.is_main) return <StatusPill label="Primary" tone="dark" />;
      return canEdit ? makePrimaryButton(p, makeMain) : null;
    }
    if (p.offer_id === primaryId) {
      return <StatusPill label="Primary" tone="dark" sub={primarySub(p)} />;
    }
    if (!primaryId) {
      return canEdit
        ? makePrimaryButton(p, (program) => move(program, 0))
        : null;
    }
    const place = p.place ?? 0;
    if (!canEdit) {
      return (
        <StatusPill label={placeWord(place)} tone="neutral" sub={inUseSub(p)} />
      );
    }
    return (
      <FormField
        as="select"
        label={`Place of ${p.name} in ${where}`}
        hideLabel
        className="w-28"
        value={String(place)}
        disabled={busyId !== null}
        title={p.state === "live" ? undefined : NOT_LIVE_TITLE}
        help={inUseSub(p)}
        options={page.programmes.map((_, i) => ({
          value: String(i),
          label: placeWord(i),
          disabled: i === 0 && p.state !== "live",
        }))}
        onChange={(e) => void move(p, Number(e.target.value))}
      />
    );
  };

  const columns: DataTableColumn<BrandProgramme>[] = [
    {
      key: "program",
      header: "Program",
      width: "minmax(0, 1.3fr)",
      cell: (p) => (
        <TextCell
          strong
          sub={p.partner}
          id={{ value: p.offer_id, copyLabel: `Copy offer ID ${p.offer_id}` }}
        >
          {p.name}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "170px",
      cell: (p) => {
        const { pill, sub } = programStatus(p.state, p.state_at);
        return <StatusPill status={pill} sub={sub} />;
      },
    },
    {
      key: "rate",
      header: "Customers see",
      width: "130px",
      cell: (p) =>
        p.highest_rate == null ? (
          <span className="text-ggc-ink-muted">
            <TextCell sub="No rate yet">—</TextCell>
          </span>
        ) : p.state === "live" ? (
          <TextCell strong sub={programMaxCapLabel(p)}>
            {formatRate(p.highest_rate)}
          </TextCell>
        ) : (
          <span className="text-ggc-ink-muted">
            <TextCell sub={programMaxCapLabel(p)}>
              {formatRate(p.highest_rate)}
            </TextCell>
          </span>
        ),
    },
    {
      key: "approval",
      header: "Approval",
      width: "150px",
      cell: (p) => (
        <TextCell sub={programApprovalSub(p)}>
          {countLabel(p.total_approval_days, "day", "days")}
        </TextCell>
      ),
    },
    {
      key: "country",
      header: "Country",
      width: "minmax(0, 1fr)",
      cell: (p) => {
        const elsewhere = p.main_in.filter((c) => c !== page.view);
        return (
          <TextCell
            sub={
              !p.is_main && elsewhere.length
                ? `Primary in ${joinNames(elsewhere.map(countryLabel))}`
                : undefined
            }
          >
            {programCountries(p)}
          </TextCell>
        );
      },
    },
    {
      key: "actions",
      header: "Actions",
      hideHeader: true,
      width: "236px",
      cell: (p) => (
        <span className="flex flex-wrap items-center gap-2">
          <ButtonLink
            href={`/brands/${p.offer_id}?country=${page.view}`}
            variant="secondary"
            size="sm"
          >
            Open<span className="sr-only"> {p.name}</span>
          </ButtonLink>
          {orderCell(p)}
        </span>
      ),
    },
  ];

  const filtered = Boolean(status || partner || q);
  return (
    <section
      aria-labelledby="brand-programs-title"
      className="flex flex-col gap-3"
    >
      <SectionHead
        id="brand-programs-title"
        title="Programs"
        chip={
          filtered
            ? `${shown.length} of ${page.programmes.length}`
            : countLabel(page.programmes.length, "program", "programs")
        }
        description={`A program is one partner's tracking link. Live means the partner approved GoGoCash and allows cashback. Customers get the Primary; when it stops working, the next live program in the order (2nd, 3rd and so on) takes over.${
          isAll
            ? " A Primary picked on this tab is used in every country it works in."
            : ""
        }`}
        actions={
          onAddProgram ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              aria-label="Add program"
              onClick={onAddProgram}
            >
              Add program
            </Button>
          ) : null
        }
      />
      {needsPick.length ? (
        <Notice tone="rule">
          No Primary in {joinNames(needsPick.map(countryLabel))} yet. Pick one
          of the live programs with Make primary.
        </Notice>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <FilterBar
        searchLabel="Search programs"
        searchPlaceholder="Program name or offer ID"
        searchValue={search}
        onSearchChange={setSearch}
        filters={[
          {
            label: "Status",
            value: status,
            options: [
              { value: "", label: "All statuses" },
              { value: "live", label: "Live" },
              { value: "waiting", label: "Waiting for review" },
              { value: "paused", label: "Paused" },
              { value: "inactive", label: "Inactive" },
            ],
            onChange: (value) => setStatus(value as StatusFilter),
          },
          {
            label: "Partner",
            value: partner,
            options: [
              { value: "", label: "All partners" },
              ...partners.map((name) => ({ value: name, label: name })),
            ],
            onChange: setPartner,
          },
        ]}
      />
      {shown.length === 0 ? (
        <StateBox
          icon="search"
          title={
            filtered
              ? "No programs match these filters"
              : `No programs in ${countryLabel(page.view)}`
          }
        >
          {filtered ? "Change the words or filters." : undefined}
        </StateBox>
      ) : (
        <DataTable
          title="Programs"
          columns={columns}
          rows={shown}
          rowKey={(p) => p.offer_id}
          minWidth={1000}
        />
      )}
    </section>
  );
}
