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
import ConfirmDialog from "../../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../../ui/DataTable";
import FilterBar from "../../ui/FilterBar";
import FormField from "../../ui/FormField";
import { focusFilterRow } from "../../ui/focusFilterRow";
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
 * server). A pick asks first and saves only on the confirm, so an arrow key
 * on the picker never moves a program by itself, and focus goes back to the
 * picker after the save (WCAG 3.2.2, 2.4.3). Customers get the Primary; when
 * it stops working, the next live program in the order takes over, once the
 * order is saved: an order not saved yet says so, with Save this order. A
 * country with no Primary yet offers Make primary on its live programs. The
 * All tab, and an API from before the order, keep the brand-wide pick
 * (`PUT .../main-link`).
 */
export default function ProgramsSection({
  page,
  canEdit,
  onMakeMain,
  onMove,
  onSaveOrder,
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
   * #4537: saves this country's order as shown (an order not saved yet).
   * Resolves after the save; throws with the API's error.
   */
  onSaveOrder?: () => Promise<void>;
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
  /** A pick waiting for its confirm: nothing is saved before it. */
  const [pending, setPending] = useState<{
    program: BrandProgramme;
    place: number;
  } | null>(null);
  const [pendingError, setPendingError] = useState<string | null>(null);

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
  // An order the page shows but no admin saved: it is not followed yet.
  const unsaved = Boolean(order && !order.saved && primaryId);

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
  const saveOrder = (save: () => Promise<void>) =>
    primary
      ? run(primary, save, "The order could not be saved.")
      : Promise.resolve();

  /** The confirm of a pick: the save, and the dialog closes only on success. */
  const confirmPending = async () => {
    if (!pending) return;
    const { program, place } = pending;
    setBusyId(program.offer_id);
    setPendingError(null);
    try {
      await onMove(program, place);
      // Closing hands focus back to the picker that asked (ConfirmDialog).
      setBusyId(null);
      setPending(null);
    } catch (e) {
      setBusyId(null);
      setPendingError(getApiErrorMessage(e, "The order could not be changed."));
    }
  };
  const cancelPending = () => {
    setPending(null);
    setPendingError(null);
  };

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
  /** The words of the confirm before a pick is saved. */
  const pendingWords = (() => {
    if (!pending) return null;
    const { program, place } = pending;
    const notSaved = unsaved
      ? " This also saves the order, so from now on the next live program takes over when the Primary stops working."
      : "";
    if (place === 0) {
      return {
        title: `Make ${program.name} primary in ${where}?`,
        consequence: `${where} customers get ${program.name}${
          primary ? ` instead of ${primary.name}` : ""
        }. The main link and Top Brands follow it.${notSaved}`,
        confirmLabel: `Make ${program.name} primary`,
      };
    }
    return {
      title: `Move ${program.name} to ${placeWord(place)} in ${where}?`,
      consequence: `${program.name} moves from ${placeWord(
        program.place ?? 0,
      )} to ${placeWord(place)}. Customers get it only when every live program above it stops working.${notSaved}`,
      confirmLabel: `Move to ${placeWord(place)}`,
    };
  })();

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
        onChange={(e) => {
          const to = Number(e.target.value);
          if (to === place) return;
          setError(null);
          setPendingError(null);
          setPending({ program: p, place: to });
        }}
      />
    );
  };

  const columns: DataTableColumn<BrandProgramme>[] = [
    {
      key: "program",
      header: "Program",
      // The offer ID and its copy button never wrap.
      width: "minmax(204px, 1.3fr)",
      pin: "start",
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
      width: "minmax(140px, 170px)",
      cell: (p) => {
        const { pill, sub } = programStatus(p.state, p.state_at);
        return <StatusPill status={pill} sub={sub} />;
      },
    },
    {
      key: "rate",
      header: "Customers see",
      width: "minmax(120px, 130px)",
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
      width: "minmax(120px, 150px)",
      // Hidden below 1440px so the order and Open stay in the frame at 1280.
      priority: "low",
      cell: (p) => (
        <TextCell sub={programApprovalSub(p)}>
          {countLabel(p.total_approval_days, "day", "days")}
        </TextCell>
      ),
    },
    {
      key: "country",
      header: "Country",
      width: "minmax(120px, 1fr)",
      cell: (p) => {
        // `main_in` is where it is in use; `primary_in` where it is the
        // Primary of the order (absent on an older API: the same list).
        const primaryIn = (p.primary_in ?? p.main_in).filter(
          (c) => c !== page.view,
        );
        const inUseIn = p.main_in.filter(
          (c) => c !== page.view && !primaryIn.includes(c),
        );
        const where = [
          primaryIn.length
            ? `Primary in ${joinNames(primaryIn.map(countryLabel))}`
            : "",
          inUseIn.length
            ? `In use in ${joinNames(inUseIn.map(countryLabel))}`
            : "",
        ].filter(Boolean);
        return (
          <TextCell
            sub={!p.is_main && where.length ? where.join(" · ") : undefined}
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
      pin: "end",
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
          No Primary in {joinNames(needsPick.map(countryLabel))} yet.{" "}
          {/* #4356: the pick is Super Admin only on the API. */}
          {canEdit
            ? "Pick one of the live programs with Make primary."
            : "Only a Super Admin can pick one."}
        </Notice>
      ) : null}
      {unsaved ? (
        <div className="flex flex-col items-start gap-2">
          <Notice tone="rule">
            This order in {where} is not saved yet, so it is not used: when the
            Primary stops working, the 2nd does not take over.{" "}
            {canEdit ? "Save it to use it." : "Only a Super Admin can save it."}
          </Notice>
          {canEdit && onSaveOrder ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busyId !== null}
              onClick={() => void saveOrder(onSaveOrder)}
            >
              Save this order
            </Button>
          ) : null}
        </div>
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
          action={
            filtered ? (
              <Button
                variant="secondary"
                onClick={(event) => {
                  setSearch("");
                  setStatus("");
                  setPartner("");
                  // The button goes with the empty box (#5812 review L2).
                  focusFilterRow(event.currentTarget);
                }}
              >
                Clear filters
              </Button>
            ) : undefined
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
          stacked={{
            title: (p) => `${p.name}, ${p.partner}`,
            status: "status",
            facts: ["rate", "approval", "country"],
            action: "actions",
          }}
        />
      )}
      <ConfirmDialog
        open={pending !== null}
        title={pendingWords?.title ?? ""}
        consequence={pendingWords?.consequence ?? ""}
        confirmLabel={pendingWords?.confirmLabel ?? ""}
        busy={busyId !== null}
        error={pendingError}
        onConfirm={() => void confirmPending()}
        onCancel={cancelPending}
      />
    </section>
  );
}
