"use client";

import { useState } from "react";

import { ButtonLink } from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import { NOT_AVAILABLE, type LogoTone, type ShareRow } from "./dashboardModel";

// Fill, ink and the board's own light line per tone (Dashboard.dc.html LOGO).
// Four of the lines have no token yet, so they are the board's hex values.
// Those pastels glare on a dark tile, so dark mixes the tone's ink into its
// fill instead: at least 3:1, and still quieter than the letters (#5705).
const TONE: Record<LogoTone, string> = {
  warm: "border-ggc-notice-line bg-ggc-warning-soft text-ggc-warning",
  blue: "border-[#C9D8F5] dark:border-[color-mix(in_srgb,var(--color-ggc-info)_60%,var(--color-ggc-info-soft))] bg-ggc-info-soft text-ggc-info",
  violet:
    "border-[#DDD3F3] dark:border-[color-mix(in_srgb,var(--color-ggc-violet)_60%,var(--color-ggc-violet-soft))] bg-ggc-violet-soft text-ggc-violet",
  plus: "border-[#F5C7DC] dark:border-[color-mix(in_srgb,var(--color-ggc-plus)_60%,var(--color-ggc-plus-soft))] bg-ggc-plus-soft text-ggc-plus",
  gold: "border-[#EDDFA6] dark:border-[color-mix(in_srgb,var(--color-ggc-gold)_60%,var(--color-ggc-gold-soft))] bg-ggc-gold-soft text-ggc-gold",
  plain: "border-ggc-line bg-ggc-subtle text-ggc-ink-muted",
};

/** The brand's own logo, or its letters when it has none or it fails to load. */
function LogoTile({ logo }: { logo: ShareRow["logo"] }) {
  const [failed, setFailed] = useState(false);
  const showImage = logo.url !== null && !failed;
  return (
    <span
      aria-hidden="true"
      className={`rounded-ggc-md text-ggc-caption flex h-8 w-8 flex-[0_0_32px] items-center justify-center overflow-hidden border font-bold ${
        showImage ? "border-ggc-line bg-ggc-surface" : TONE[logo.tone]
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
      type: "money",
      // One line per currency (D22): amounts in different currencies are
      // never added together.
      cell: (row) =>
        row.payout.length === 0 ? (
          <span className="text-ggc-body text-ggc-ink-faint whitespace-nowrap">
            {NOT_AVAILABLE}
          </span>
        ) : (
          <span className="text-ggc-body text-ggc-ink flex flex-col whitespace-nowrap tabular-nums">
            {row.payout.map((line) => (
              <span key={line}>{line}</span>
            ))}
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
          density="compact"
          stacked={{
            title: (row) => `${first} ${row.name}`,
            // Two offers can share a shop name ("Unknown offer"); the offer
            // or the partner tells them apart.
            tieBreak: (row) => row.tieBreak ?? row.key,
            // The name cell is the title and a decorative logo.
            titleColumn: "name",
            facts: ["conversions", "share", "payout"],
          }}
          fill
        />
      ) : (
        <p className="rounded-ggc-xl border-ggc-line bg-ggc-surface text-ggc-body text-ggc-ink-muted m-0 border px-4 py-6">
          {emptyText}
        </p>
      )}
    </section>
  );
}
