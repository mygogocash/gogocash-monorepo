"use client";

import { useMutation } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState, type ChangeEvent } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import type {
  BulkAttachTrackingCommitResponse,
  BulkAttachTrackingRow,
} from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import { EMPTY_VALUE } from "../format";
import { FrameIcon } from "../frame/frameIcons";
import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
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
  readImpactFile,
  type ImpactFile,
  type LineTone,
  type PreviewLine,
  type PreviewView,
} from "./bulkAttachModel";
import LiveAddressDialog from "./LiveAddressDialog";

const CREATE_BRAND_HREF = "/brands/create-brand";
const PAGE_SIZES = [25, 50, 100] as const;

const TONE_CLASSES: Record<LineTone, string> = {
  link: "text-ggc-accent-strong",
  write: "text-ggc-ink",
  quiet: "text-ggc-ink-muted",
  attention: "text-ggc-warning",
};

const unit = (count: number, one: string, many: string) =>
  count === 1 ? one : many;

/**
 * Page 43 · Bulk attach Impact links (#4231), Partners › Tracking.
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=bulk-attach.
 *
 * Boards: 1A the file read, the dry run and Apply; 1B live shop addresses
 * would change (a tick, off by default); 1C applied; 1D wrong columns (named
 * before anything is sent); 1E nothing to apply. The dry run and the apply
 * are Super Admin on the server; other roles never see Apply, and a refused
 * dry run shows the server's words.
 */
export default function BulkAttachPage() {
  const { apiRole } = usePermissions();
  const mayApply = isSuperadminApiRole(apiRole);
  const inputRef = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<ImpactFile | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applied, setApplied] = useState<{
    answer: BulkAttachTrackingCommitResponse;
    rows: BulkAttachTrackingRow[];
  } | null>(null);

  const preview = useMutation({
    mutationFn: (rows: BulkAttachTrackingRow[]) => previewImpactFile(rows),
  });
  const apply = useMutation({
    mutationFn: (input: {
      rows: BulkAttachTrackingRow[];
      changeLiveAddresses: boolean;
    }) => applyImpactFile(input.rows, input.changeLiveAddresses),
    onSuccess: (answer, input) => {
      setDialogOpen(false);
      setApplyError(null);
      setApplied({ answer, rows: input.rows });
    },
    onError: (error) => {
      setApplyError(getApiErrorMessage(error, "The apply did not finish."));
    },
  });

  const rows = file?.kind === "read" ? file.rows : null;
  const view = useMemo<PreviewView | null>(
    () => (preview.data && rows ? buildPreviewView(preview.data, rows) : null),
    [preview.data, rows],
  );

  function chooseFile() {
    inputRef.current?.click();
  }

  async function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    // Cleared so choosing the same file again still fires a change.
    event.target.value = "";
    if (!picked) return;
    const read = readImpactFile(picked.name, await picked.text());
    setFile(read);
    setApplied(null);
    setApplyError(null);
    setDialogOpen(false);
    preview.reset();
    apply.reset();
    if (read.kind === "read") preview.mutate(read.rows);
  }

  function onApply() {
    if (!rows || !view) return;
    setApplyError(null);
    if (view.liveAddresses.length > 0) {
      setDialogOpen(true);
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
    body = (
      <StateBlock
        variant="empty"
        title="Nothing to apply"
        text="Every row in the file is already linked with the same rate, or has no brand with the exact name."
        action={
          <Button variant="primary" onClick={chooseFile}>
            Choose another file
          </Button>
        }
      />
    );
  } else {
    const read = file?.kind === "read";
    const steps: NumberedStep[] = [
      {
        title: "Choose the Impact file",
        sub: "A CSV with a brand_name column, and tracking_link, slug or default_rate.",
        state: read ? "done" : "current",
        content: <FileStep file={file} onChoose={chooseFile} />,
      },
      {
        title: "Check what will happen",
        sub: "A dry run: nothing is saved yet.",
        state: view ? "done" : read ? "current" : "todo",
        content: read ? (
          preview.isError ? (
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
          ) : view ? (
            <DryRun view={view} />
          ) : (
            <StateBlock
              variant="loading"
              shape="frames"
              count={3}
              label="Running the dry run"
            />
          )
        ) : undefined,
      },
      {
        title: "Apply",
        state: view ? "current" : "todo",
        content: view ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              {mayApply ? (
                <Button
                  variant="primary"
                  disabled={apply.isPending}
                  onClick={onApply}
                >
                  {baseLabel ||
                    applyLabel({
                      link: 0,
                      rate: 0,
                      address: view.liveAddresses.length,
                    })}
                </Button>
              ) : (
                <span className="text-ggc-body text-ggc-ink-muted">
                  Only a Super Admin can apply these changes.
                </span>
              )}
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
        ) : undefined,
      },
    ];
    body = <NumberedSteps label="Bulk attach, steps" steps={steps} />;
  }

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-6">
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

      {body}

      <LiveAddressDialog
        open={dialogOpen && view !== null}
        addresses={view?.liveAddresses ?? []}
        labelFor={(changeAddresses) =>
          view
            ? applyLabel({
                link: view.linkCount,
                rate: view.rateCount,
                address:
                  view.addressCount +
                  (changeAddresses ? view.liveAddresses.length : 0),
              })
            : ""
        }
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
    </div>
  );
}

function FileStep({
  file,
  onChoose,
}: {
  file: ImpactFile | null;
  onChoose: () => void;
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
        <Button variant="primary" onClick={onChoose}>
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
          </span>
          <Button variant="secondary" size="sm" onClick={onChoose}>
            Choose another file
          </Button>
        </>
      ) : (
        <>
          <span className="text-ggc-body text-ggc-ink-muted flex-[1_1_260px]">
            No file chosen yet.
          </span>
          <Button variant="primary" onClick={onChoose}>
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
    <DataTable
      title={title}
      columns={COLUMNS}
      rows={visible}
      rowKey={(line) => String(line.rowIndex)}
      minWidth={880}
      density="list"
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
  );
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
            href={CREATE_BRAND_HREF}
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
  rows: readonly BulkAttachTrackingRow[];
  onChooseAnother: () => void;
}) {
  const headingId = useId();
  const result = useMemo(() => appliedView(answer, rows), [answer, rows]);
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
  return (
    <section className="flex flex-col gap-4" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center gap-3">
        <h2
          id={headingId}
          className="text-ggc-card-title text-ggc-ink m-0 flex-[1_1_280px] font-bold"
        >
          Applied
        </h2>
        <Button variant="secondary" size="header" onClick={onChooseAnother}>
          Choose another file
        </Button>
      </div>
      <SummaryFrames totals={totals} />
      <Notice tone="confirmation">
        {`${addresses}Saved in Platform activity. Linked brands show on Brands now.`}
      </Notice>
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
