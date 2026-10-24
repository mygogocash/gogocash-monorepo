"use client";

import { useState } from "react";

import { ButtonLink } from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import { NOT_AVAILABLE, type LogoTone, type ShareRow } from "./dashboardModel";

const TONE: Record<LogoTone, string> = {
  warm: "bg-ggc-warning-soft text-ggc-warning",
  blue: "bg-ggc-info-soft text-ggc-info",
  violet: "bg-ggc-violet-soft text-ggc-violet",
  plus: "bg-ggc-plus-soft text-ggc-plus",
  gold: "bg-ggc-gold-soft text-ggc-gold",
  plain: "bg-ggc-subtle text-ggc-ink-muted",
};

/** The brand's own logo, or its letters when it has none or it fails to load. */
function LogoTile({ logo }: { logo: ShareRow["logo"] }) {
  const [failed, setFailed] = useState(false);
  const showImage = logo.url !== null && !failed;
  return (
    <span
      aria-hidden="true"
      className={`rounded-ggc-md border-ggc-line text-ggc-caption flex h-8 w-8 flex-[0_0_32px] items-center justify-center overflow-hidden border font-bold ${
        showImage ? "bg-ggc-surface" : TONE[logo.tone]
      }`}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element -- brand logos are partner CDN URLs, not optimisable assets
        <img
          src={logo.url ?? undefined}
          alt=""
          className="h-full w-full object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        logo.initials
      )}
    </span>
  );
}

type Props = {
  title: string;
  /** The first column's header: "Brand" or "Partner". */
  first: string;
  rows: readonly ShareRow[];
  emptyText: string;
  /** "View all" target; omitted when the admin cannot open it. */
  viewAllHref?: string;
};

/**
 * Top brands / By partner (board 1A, layout A): name with its logo tile,
 * conversions, share of all conversions with a bar, and total payout.
 */
export default function ShareTable({
  title,
  first,
  rows,
  emptyText,
  viewAllHref,
}: Props) {
  const columns: DataTableColumn<ShareRow>[] = [
    {
      key: "name",
      header: first,
      width: "minmax(0, 1.7fr)",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2.5">
          <LogoTile logo={row.logo} />
          <span className="text-ggc-body text-ggc-ink font-bold [overflow-wrap:anywhere]">
            {row.name}
          </span>
        </span>
      ),
    },
    {
      key: "conversions",
      header: "Conversions",
      width: "84px",
      cell: (row) => (
        <span className="text-ggc-body text-ggc-ink tabular-nums">
          {row.conversions}
        </span>
      ),
    },
    {
      key: "share",
      header: "Share",
      width: "minmax(0, 0.9fr)",
      cell: (row) => (
        <span className="flex w-full min-w-0 items-center gap-2">
          <span className="text-ggc-body text-ggc-ink w-9 shrink-0 tabular-nums">
            {row.share}
          </span>
          <span
            aria-hidden="true"
            className="rounded-ggc-pill bg-ggc-subtle h-1.5 flex-auto overflow-hidden"
          >
            <span
              className="rounded-ggc-pill bg-ggc-accent block h-full"
              style={{ width: `${row.sharePct}%` }}
            />
          </span>
        </span>
      ),
    },
    {
      key: "payout",
      header: "Total payout",
      width: "minmax(116px, max-content)",
      cell: (row) => (
        <span
          className={`text-ggc-body whitespace-nowrap tabular-nums ${
            row.payout === null ? "text-ggc-ink-faint" : "text-ggc-ink"
          }`}
        >
          {row.payout ?? NOT_AVAILABLE}
        </span>
      ),
    },
  ];

  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-8 items-center gap-2">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 flex-auto font-bold">
          {title}
        </h2>
        {viewAllHref ? (
          <ButtonLink
            href={viewAllHref}
            variant="text"
            trailingIcon="chevronRight"
            aria-label={`View all: ${title}`}
          >
            View all
          </ButtonLink>
        ) : null}
      </div>
      {rows.length > 0 ? (
        <DataTable
          title={title}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.key}
          minWidth={380}
        />
      ) : (
        <p className="rounded-ggc-xl border-ggc-line bg-ggc-surface text-ggc-body text-ggc-ink-muted m-0 border px-4 py-6">
          {emptyText}
        </p>
      )}
    </section>
  );
}
