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
import Notice from "../../ui/Notice";
import StatusPill from "../../ui/StatusPill";
import { countLabel } from "../brandsDisplay";
import { ErrorLine, SectionHead } from "../parts";
import StateBox from "../StateBox";
import {
  joinNames,
  programApprovalSub,
  programCountries,
  programMaxCapLabel,
  programStatus,
  sortPrograms,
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

/**
 * The brand page's programs on this tab: one partner tracking link per row,
 * its status with the reason, what members see, the approval days and where
 * it works, with Open and the main link. "Make main link" saves at once
 * (`PUT /admin/brand-pages/:brand/:country/main-link`, superadmin on the
 * server, the same as today's page).
 */
export default function ProgramsSection({
  page,
  onMakeMain,
  onAddProgram,
}: {
  page: BrandPageView;
  /** Resolves after the save; throws with the API's error. */
  onMakeMain: (program: BrandProgramme) => Promise<void>;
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
  const partners = [...new Set(page.programmes.map((p) => p.partner))].sort(
    (a, b) => a.localeCompare(b),
  );
  const q = search.trim().toLowerCase();
  const shown = sortPrograms(page.programmes).filter(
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

  const makeMain = async (program: BrandProgramme) => {
    setBusyId(program.offer_id);
    setError(null);
    try {
      await onMakeMain(program);
    } catch (e) {
      setError(getApiErrorMessage(e, "The main link could not be changed."));
    } finally {
      setBusyId(null);
    }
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
                ? `Main link in ${joinNames(elsewhere.map(countryLabel))}`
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
          {p.is_main ? (
            <StatusPill status="Main link" />
          ) : (
            <Button
              size="sm"
              disabled={p.state !== "live" || busyId !== null}
              title={
                p.state === "live"
                  ? undefined
                  : "Only a live program can be the main link"
              }
              onClick={() => void makeMain(p)}
            >
              Make main link<span className="sr-only"> {p.name}</span>
            </Button>
          )}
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
        description={`A program is one partner's tracking link. Live means the partner approved GoGoCash and allows cashback. One live program per country is the main link.${
          isAll
            ? " A main link picked on this tab is used in every country it works in."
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
          No main link in {joinNames(needsPick.map(countryLabel))} yet. Pick one
          of the live programs with Make main link.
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
