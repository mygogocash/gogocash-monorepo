"use client";

import { useMutation } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type Ref,
} from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import type { BulkAttachTrackingCommitResponse } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import { EMPTY_VALUE } from "../format";
import { FrameIcon } from "../frame/frameIcons";
import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import { distinctTitles } from "../ui/distinctTitles";
import IdCopy from "../ui/IdCopy";
import Notice from "../ui/Notice";
import { NumberedSteps, type NumberedStep } from "../ui/ProgressSteps";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import { applyImpactFile, previewImpactFile } from "./bulkAttachApi";
import {
  appliedView,
  applyLabel,
  buildPreviewView,
  fileReadLine,
  leftOutLine,
  liveTickCaption,
  nothingToApplyLine,
  readImpactFile,
  tickedOutcome,
  type ImpactFile,
  type ImpactFileRow,
  type LineTone,
  type PreviewLine,
  type PreviewView,
} from "./bulkAttachModel";
import LiveAddressDialog from "./LiveAddressDialog";
import PageContainer from "../ui/PageContainer";

/**
 * Create brand, opened with the file's name (Decision 2). The form does not
 * read `name` yet; the link carries it so nothing changes here when it does.
 */
const createBrandHref = (name: string) =>
  `/brands/create-brand?name=${encodeURIComponent(name)}`;
const PAGE_SIZES = [25, 50, 100] as const;

/** Said after a failed apply that was not refused: the server may have saved part of it. */
const APPLY_LOST =
  "Some rows may already be saved, so the dry run runs again: check it before you apply.";

const TONE_CLASSES: Record<LineTone, string> = {
  link: "text-ggc-accent-strong",
  write: "text-ggc-ink",
  quiet: "text-ggc-ink-muted",
  attention: "text-ggc-warning",
};

const unit = (count: number, one: string, many: string) =>
  count === 1 ? one : many;

/** A rate frame's foot: flat rates leave the member rate to be set by hand. */
const manualFoot = (count: number) =>
  count > 0
    ? `${count} member ${unit(count, "rate", "rates")} to set by hand`
    : undefined;

/**
 * A refusal reads the same on a second try, so it gets no Try again: 403 (the
 * role) or 400 (the server's DTO refused the file as a whole).
 */
function isRoleOrFileRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { status } = error as { status?: unknown };
  return status === 400 || status === 403;
}

/**
 * Page 43 · Bulk attach Impact links (#4231), Partners › Tracking.
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=bulk-attach.
 *
 * Boards: 1A the file read, the dry run and Apply; 1B live shop addresses
 * would change (a tick, off by default); 1C applied; 1D wrong columns (named
 * before anything is sent); 1E nothing to apply. The dry run and the apply
 * are Super Admin on the server: other roles are told so, cannot choose a
 * file and never see Apply, and a refused dry run shows the server's words.
 */
export default function BulkAttachPage() {
  const { apiRole, ready } = usePermissions();
  const mayApply = isSuperadminApiRole(apiRole);
  /** Nothing is read or sent until the role is known to be Super Admin. */
  const mayChoose = ready && mayApply;
  const inputRef = useRef<HTMLInputElement>(null);
  /** The button that chooses a file, wherever it is drawn (step 1 or 1E). */
  const chooserRef = useRef<HTMLButtonElement>(null);
  /** The file on screen: an apply that answers for an older file is dropped. */
  const rowsOnScreen = useRef<ImpactFileRow[] | null>(null);

  const [file, setFile] = useState<ImpactFile | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applied, setApplied] = useState<{
    answer: BulkAttachTrackingCommitResponse;
    rows: ImpactFileRow[];
  } | null>(null);

  const preview = useMutation({
    mutationFn: (rows: ImpactFileRow[]) => previewImpactFile(rows),
  });
  /**
   * 1B asks the dry run again with the tick on, so its button names what the
   * apply would then write: a live shop takes its new address in file order,
   * and a later row asking for the same address is skipped.
   */
  const ticked = useMutation({
    mutationFn: (rows: ImpactFileRow[]) => previewImpactFile(rows, true),
  });
  const apply = useMutation({
    mutationFn: (input: {
      rows: ImpactFileRow[];
      changeLiveAddresses: boolean;
    }) => applyImpactFile(input.rows, input.changeLiveAddresses),
    onSuccess: (answer, input) => {
      if (input.rows !== rowsOnScreen.current) return;
      setDialogOpen(false);
      setApplyError(null);
      setApplied({ answer, rows: input.rows });
    },
    onError: (error, input) => {
      if (input.rows !== rowsOnScreen.current) return;
      const reason = getApiErrorMessage(error, "The apply did not finish.");
      if (isRoleOrFileRefusal(error)) {
        setApplyError(reason);
        return;
      }
      // The apply runs row by row on the server, which can go on after the
      // page lost the answer. The old dry run may be wrong now, so Apply is
      // offered again only after a new one (a second click would commit again).
      setDialogOpen(false);
      setApplyError(`${reason} ${APPLY_LOST}`);
      ticked.reset();
      preview.mutate(input.rows);
    },
  });

  const rows = file?.kind === "read" ? file.rows : null;
  const view = useMemo<PreviewView | null>(
    () => (preview.data && rows ? buildPreviewView(preview.data, rows) : null),
    [preview.data, rows],
  );
  const nothingToApply = Boolean(view?.nothingToApply);
  const tickedView = useMemo(
    () =>
      // Reset with each new file, so its answer is always for these rows.
      view && rows && ticked.data
        ? tickedOutcome(view, buildPreviewView(ticked.data, rows))
        : null,
    [view, rows, ticked.data],
  );

  // 1D or 1E replaces the button that had focus, and so does the dry run a
  // failed apply runs again; focus goes to the button that chooses the next
  // file, not to the page's body.
  const rerunning = preview.isPending;
  useEffect(() => {
    if (!file) return;
    const active = document.activeElement;
    if (!active || active === document.body) chooserRef.current?.focus();
  }, [file, nothingToApply, rerunning]);

  function chooseFile() {
    if (mayChoose) inputRef.current?.click();
  }

  async function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    // Cleared so choosing the same file again still fires a change.
    event.target.value = "";
    if (!picked || !mayChoose) return;
    let read: ImpactFile;
    try {
      read = readImpactFile(picked.name, await picked.text());
    } catch {
      // A cloud file not on this device, or one moved after it was picked.
      read = {
        kind: "problem",
        name: picked.name,
        problem: `Could not read ${picked.name}. Choose it again.`,
      };
    }
    rowsOnScreen.current = read.kind === "read" ? read.rows : null;
    setFile(read);
    setApplied(null);
    setApplyError(null);
    setDialogOpen(false);
    preview.reset();
    ticked.reset();
    apply.reset();
    if (read.kind === "read") preview.mutate(read.rows);
  }

  function onApply() {
    if (!rows || !view) return;
    setApplyError(null);
    if (view.liveAddresses.length > 0) {
      setDialogOpen(true);
      // Asked once per file; a failed answer has Check again in the pop-up.
      if (ticked.variables !== rows) ticked.mutate(rows);
      return;
    }
    apply.mutate({ rows, changeLiveAddresses: false });
  }

  const baseLabel = view
    ? applyLabel({
        link: view.linkCount,
        rate: view.rateCount,
        address: view.addressCount,
      })
    : "";

  let body;
  if (applied) {
    body = (
      <AppliedSection
        answer={applied.answer}
        rows={applied.rows}
        onChooseAnother={chooseFile}
      />
    );
  } else if (view?.nothingToApply) {
    // Why nothing is saved, and each row's reason with its Create brand link.
    body = (
      <div className="flex flex-col gap-4">
        <StateBlock
          variant="empty"
          title="Nothing to apply"
          text={nothingToApplyLine(view)}
          action={
            <Button ref={chooserRef} variant="primary" onClick={chooseFile}>
              Choose another file
            </Button>
          }
        />
        <LinesTable title="Dry run" lines={view.lines} />
      </div>
    );
  } else {
    const read = file?.kind === "read";
    const steps: NumberedStep[] = [
      {
        title: "Choose the Impact file",
        sub: "A CSV with brand_name, and tracking_link, slug or default_rate. A link or a rate needs campaign_id.",
        state: read ? "done" : "current",
        content: (
          <FileStep
            file={file}
            onChoose={chooseFile}
            buttonRef={chooserRef}
            busy={apply.isPending}
            locked={!mayChoose}
          />
        ),
      },
      {
        title: "Check what will happen",
        sub: "A dry run: nothing is saved yet.",
        state: view ? "done" : read ? "current" : "todo",
        content: read ? (
          preview.isError ? (
            isRoleOrFileRefusal(preview.error) ? (
              <p role="alert" className="text-ggc-body text-ggc-danger m-0">
                {`Could not load the dry run. ${getApiErrorMessage(
                  preview.error,
                  "The server refused it.",
                )}`}
              </p>
            ) : (
              <StateBlock
                variant="error"
                what="the dry run"
                reason={getApiErrorMessage(
                  preview.error,
                  "the server did not answer.",
                )}
                onRetry={() => {
                  if (rows) preview.mutate(rows);
                }}
              />
            )
          ) : view ? (
            <DryRun view={view} />
          ) : (
            // The kit's loading blocks leave aria-busy to the page.
            <div aria-busy={preview.isPending || undefined}>
              <StateBlock
                variant="loading"
                shape="frames"
                count={3}
                label="Running the dry run"
              />
            </div>
          )
        ) : undefined,
      },
      {
        title: "Apply",
        state: view ? "current" : "todo",
        content: !view ? (
          // A failed apply runs the dry run again; its words stay meanwhile.
          applyError ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {applyError}
            </p>
          ) : undefined
        ) : (
          // The apply runs row by row on the server; step 3 says it is busy.
          <div
            className="flex flex-col gap-2"
            aria-busy={apply.isPending || undefined}
          >
            <div className="flex flex-wrap items-center gap-3">
              {mayChoose ? (
                <Button
                  variant="primary"
                  disabled={apply.isPending}
                  onClick={onApply}
                >
                  {apply.isPending
                    ? "Applying…"
                    : baseLabel ||
                      applyLabel({
                        link: 0,
                        rate: 0,
                        address: view.liveAddresses.length,
                      })}
                </Button>
              ) : ready ? (
                <span className="text-ggc-body text-ggc-ink-muted">
                  Only a Super Admin can apply these changes.
                </span>
              ) : null}
              <span className="text-ggc-body text-ggc-ink-muted">
                Skipped rows are left as they are.
              </span>
            </div>
            {applyError && !dialogOpen ? (
              <p role="alert" className="text-ggc-body text-ggc-danger m-0">
                {applyError}
              </p>
            ) : null}
          </div>
        ),
      },
    ];
    body = <NumberedSteps label="Bulk attach, steps" steps={steps} />;
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Bulk attach Impact links"
        icon="layers"
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        subtitle="Link many brands to their Impact campaigns at once from a CSV file. Check the dry run first; only matched rows are saved."
      />

      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv"
        aria-label="Impact CSV file"
        hidden
        onChange={(event) => void onFileChosen(event)}
      />

      {ready && !mayApply ? (
        <Notice tone="rule">
          Only a Super Admin can run the dry run and apply. Ask one to link
          these brands.
        </Notice>
      ) : null}

      {body}

      <LiveAddressDialog
        open={dialogOpen && view !== null}
        addresses={view?.liveAddresses ?? []}
        caption={view ? liveTickCaption(view) : ""}
        labelFor={(changeAddresses) =>
          changeAddresses ? (tickedView?.label ?? "") : baseLabel
        }
        check={{
          pending: ticked.isPending,
          error: ticked.isError
            ? getApiErrorMessage(ticked.error, "The server did not answer.")
            : null,
          note: tickedView?.note ?? "",
        }}
        onCheckAgain={() => {
          if (rows) ticked.mutate(rows);
        }}
        busy={apply.isPending}
        error={applyError}
        onConfirm={(changeLiveAddresses) => {
          if (!rows) return;
          setApplyError(null);
          apply.mutate({ rows, changeLiveAddresses });
        }}
        onCancel={() => {
          if (apply.isPending) return;
          setDialogOpen(false);
          setApplyError(null);
        }}
      />
    </PageContainer>
  );
}

function FileStep({
  file,
  onChoose,
  buttonRef,
  busy,
  locked,
}: {
  file: ImpactFile | null;
  onChoose: () => void;
  buttonRef: Ref<HTMLButtonElement>;
  /** An apply is running: the file cannot change under it. */
  busy: boolean;
  /** Not a Super Admin, or the role is still loading: no file is read. */
  locked: boolean;
}) {
  if (file?.kind === "problem") {
    return (
      <div className="flex flex-col items-start gap-3">
        <div
          role="alert"
          className="rounded-ggc-lg font-ggc text-ggc-body border-ggc-danger-strong bg-ggc-danger-soft text-ggc-danger-strong flex w-full gap-2.5 border px-3.5 py-2.5"
        >
          <FrameIcon name="warning" size={18} strokeWidth={2} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-bold">This file cannot be read</span>
            <span>{file.problem}</span>
          </span>
        </div>
        <Button
          ref={buttonRef}
          variant="primary"
          disabled={locked}
          onClick={onChoose}
        >
          Choose another file
        </Button>
      </div>
    );
  }
  return (
    <div className="rounded-ggc-xl border-ggc-line-strong bg-ggc-subtle font-ggc flex flex-wrap items-center gap-3 border border-dashed px-4 py-3.5">
      <FrameIcon name="doc" size={20} className="text-ggc-ink-muted" />
      {file?.kind === "read" ? (
        <>
          <span className="flex min-w-0 flex-[1_1_260px] flex-col gap-0.5">
            <span className="text-ggc-body text-ggc-ink font-medium [overflow-wrap:anywhere]">
              {file.name}
            </span>
            <span className="text-ggc-caption text-ggc-ink-faint">
              {fileReadLine(file)}
            </span>
            {file.noName.length > 0 ? (
              <span className="text-ggc-caption text-ggc-warning">
                {leftOutLine(file)}
              </span>
            ) : null}
          </span>
          <Button
            ref={buttonRef}
            variant="secondary"
            size="sm"
            disabled={busy || locked}
            onClick={onChoose}
          >
            Choose another file
          </Button>
        </>
      ) : (
        <>
          <span className="text-ggc-body text-ggc-ink-muted flex-[1_1_260px]">
            No file chosen yet.
          </span>
          <Button
            ref={buttonRef}
            variant="primary"
            disabled={locked}
            onClick={onChoose}
          >
            Choose a CSV file
          </Button>
        </>
      )}
    </div>
  );
}

function DryRun({ view }: { view: PreviewView }) {
  const totals = useMemo<SummaryTotal[]>(
    () => [
      {
        label: "Will link",
        value: view.linkCount,
        unit: unit(view.linkCount, "brand", "brands"),
      },
      {
        label: "Will update the rate",
        value: view.rateCount,
        unit: unit(view.rateCount, "brand", "brands"),
        foot: manualFoot(view.manualRateCount),
      },
      {
        label: "Skipped",
        value: view.skipped.total,
        unit: unit(view.skipped.total, "row", "rows"),
        foot: view.skippedLine || undefined,
      },
    ],
    [view],
  );
  return (
    <div className="flex flex-col gap-4">
      <SummaryFrames totals={totals} />
      <LinesTable title="Dry run" lines={view.lines} />
    </div>
  );
}

function LinesTable({
  title,
  lines,
}: {
  title: string;
  lines: readonly PreviewLine[];
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const paged = lines.length > PAGE_SIZES[0];
  const visible = paged
    ? lines.slice((page - 1) * pageSize, page * pageSize)
    : lines;
  return (
    <div className="flex flex-col gap-2">
      <DataTable
        title={title}
        columns={COLUMNS}
        rows={visible}
        rowKey={(line) => String(line.rowIndex)}
        minWidth={880}
        density="list"
        stacked={lineStacked(lines)}
        pager={
          paged
            ? {
                page,
                pageSize,
                total: lines.length,
                pageSizeOptions: PAGE_SIZES,
                onPageChange: setPage,
                onPageSizeChange: (size) => {
                  setPageSize(size);
                  setPage(1);
                },
              }
            : undefined
        }
      />
      {/* The boards name each Impact campaign; the dry run sends only its ID. */}
      <div role="group" aria-label="Impact campaign names">
        <StateBlock variant="waiting">
          <span className="text-ggc-caption text-ggc-ink-muted">
            Impact campaign names
          </span>
        </StateBlock>
      </div>
    </div>
  );
}

/**
 * Below 768px a dry-run row is a card (#5707 S12): headed by the name in the
 * file, with whether a brand was found, the campaign, the rate and what
 * happens (Create brand stays in that cell). Nothing on a row is a button, so
 * no card action. A name the file has on more than one row also gives the
 * row's place among the rows sent ("Zalora, entry 3 in the file"), so two
 * cards never share a heading.
 */
function lineStacked(
  lines: readonly PreviewLine[],
): DataTableStacked<PreviewLine> {
  return {
    title: distinctTitles(
      lines,
      (line) => line.name,
      (line) => `entry ${line.rowIndex + 1} in the file`,
    ),
    facts: ["brand", "campaign", "rate", "what"],
  };
}

const COLUMNS: DataTableColumn<PreviewLine>[] = [
  {
    key: "name",
    header: "Name in the file",
    width: "minmax(0, 0.9fr)",
    cell: (line) => <TextCell>{line.name}</TextCell>,
  },
  {
    key: "brand",
    header: "Brand found",
    width: "minmax(0, 0.9fr)",
    cell: (line) =>
      line.brandFound === null ? (
        <TextCell>{EMPTY_VALUE}</TextCell>
      ) : line.brandFound ? (
        <TextCell>{line.name}</TextCell>
      ) : (
        <span className="text-ggc-body text-ggc-ink-muted">None</span>
      ),
  },
  {
    key: "campaign",
    header: "Impact campaign",
    width: "minmax(0, 1fr)",
    cell: (line) =>
      line.campaignId > 0 ? (
        <IdCopy
          id={String(line.campaignId)}
          copyLabel={`Copy campaign ID ${line.campaignId}`}
        />
      ) : (
        <TextCell>{EMPTY_VALUE}</TextCell>
      ),
  },
  {
    key: "rate",
    header: "Rate",
    width: "110px",
    align: "end",
    cell: (line) => <TextCell strong>{line.rate}</TextCell>,
  },
  {
    key: "what",
    header: "What happens",
    width: "minmax(0, 1.3fr)",
    cell: (line) => (
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span
          className={`text-ggc-body font-medium [overflow-wrap:anywhere] ${TONE_CLASSES[line.tone]}`}
        >
          {line.words}
        </span>
        {line.note ? (
          <span className="text-ggc-caption text-ggc-ink-faint">
            {line.note}
          </span>
        ) : null}
        {line.createBrand ? (
          <ButtonLink
            href={createBrandHref(line.name)}
            variant="text"
            aria-label={`Create brand ${line.name}`}
          >
            Create brand
          </ButtonLink>
        ) : null}
      </span>
    ),
  },
];

function AppliedSection({
  answer,
  rows,
  onChooseAnother,
}: {
  answer: BulkAttachTrackingCommitResponse;
  rows: readonly ImpactFileRow[];
  onChooseAnother: () => void;
}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const result = useMemo(() => appliedView(answer, rows), [answer, rows]);
  // Apply (the opener) is gone with the steps: focus lands on the result.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  const totals: SummaryTotal[] = [
    {
      label: "Linked",
      value: result.linked,
      unit: unit(result.linked, "brand", "brands"),
    },
    {
      label: "Rates updated",
      value: result.ratesUpdated,
      unit: unit(result.ratesUpdated, "brand", "brands"),
      foot: manualFoot(result.manualRates.length),
    },
    {
      label: "Skipped",
      value: result.skipped.length,
      unit: unit(result.skipped.length, "row", "rows"),
      foot:
        result.skipped.length > 0 ? "Listed below with the reason" : undefined,
    },
  ];
  const addresses =
    result.addressesChanged > 0
      ? `Changed ${result.addressesChanged} shop ${unit(result.addressesChanged, "address", "addresses")}. `
      : "";
  // Every row the apply tried failed or was skipped: no success is claimed.
  const saved =
    result.linked + result.ratesUpdated + result.addressesChanged > 0;
  return (
    <section className="flex flex-col gap-4" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center gap-3">
        <h2
          ref={headingRef}
          id={headingId}
          tabIndex={-1}
          className="text-ggc-card-title text-ggc-ink m-0 flex-[1_1_280px] font-bold outline-none"
        >
          {saved ? "Applied" : "Nothing was saved"}
        </h2>
        <Button variant="secondary" size="header" onClick={onChooseAnother}>
          Choose another file
        </Button>
      </div>
      <SummaryFrames totals={totals} />
      {saved ? (
        <Notice tone="confirmation">
          {`${addresses}Saved in Platform activity. Linked brands show on Brands now.`}
        </Notice>
      ) : null}
      {result.manualRates.length > 0 ? (
        // The server writes a flat rate as the partner's amount only
        // ("flat – manual"): members keep the old cashback until it is set.
        <Notice tone="rule">
          <p className="font-ggc text-ggc-body text-ggc-ink m-0 font-medium">
            {`Member rate not changed for ${result.manualRates.length} ${unit(result.manualRates.length, "brand", "brands")}`}
          </p>
          <p className="font-ggc text-ggc-caption text-ggc-ink mt-1 mb-0">
            A flat rate is an amount, so the member rate stays as it was. Set it
            by hand on each brand.
          </p>
          <ul className="font-ggc text-ggc-caption text-ggc-ink mt-1 mb-0 list-disc space-y-1 pl-5">
            {result.manualRates.map((name, index) => (
              <li key={`${index}-${name}`}>{name}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {result.errors.length > 0 ? (
        <Notice tone="rule">
          <p className="font-ggc text-ggc-body text-ggc-ink m-0 font-medium">
            {`${result.errors.length} ${unit(result.errors.length, "row was", "rows were")} not saved`}
          </p>
          <ul className="font-ggc text-ggc-caption text-ggc-ink mt-1 mb-0 list-disc space-y-1 pl-5">
            {result.errors.map((error) => (
              <li key={`${error.rowIndex}-${error.reason}`}>
                {`${error.name}: ${error.reason}`}
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {result.skipped.length > 0 ? (
        <LinesTable title="Skipped rows" lines={result.skipped} />
      ) : null}
    </section>
  );
}
