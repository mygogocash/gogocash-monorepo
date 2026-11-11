"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { AdminOpsRoutingResponse } from "@gogocash/contracts";

import { fetchAdminOpsRouting } from "@/lib/adminEmailsApi";

import PageHeader from "../PageHeader";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import ErrorLine from "../ui/ErrorLine";
import IdCopy from "../ui/IdCopy";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import {
  alertAbout,
  alertTitle,
  formatCopiedRoles,
  pageSlice,
  roleWord,
} from "./alertRoutingModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";
import ProblemReportEmailCard from "./ProblemReportEmailCard";

type AlertRow = AdminOpsRoutingResponse["events"][number];

const COLUMNS: readonly DataTableColumn<AlertRow>[] = [
  {
    key: "alert",
    header: "Alert",
    width: "minmax(0, 1.3fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink font-medium">
        {alertTitle(row.key)}
      </span>
    ),
  },
  {
    key: "about",
    header: "What it is about",
    width: "minmax(220px, 1fr)",
    cell: (row) => (
      <IdCopy
        id={alertAbout(row.key)}
        copyLabel={`Copy event key ${row.key}`}
      />
    ),
  },
  {
    key: "roles",
    header: "Copied roles",
    width: "minmax(160px, 0.9fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink">
        {formatCopiedRoles(row.roles)}
      </span>
    ),
  },
];

/**
 * Alert routing (redesign tab 78, #4270). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=alert-routing on `/notifications?tab=ops`.
 *
 * Read only: who gets each alert lives on the server (D1). The shared mailbox
 * address is never returned or shown — only whether it is configured.
 *
 * The one setting here is the problem report email (#5710 E7,
 * `ProblemReportEmailCard`): where Send to Super Admin goes. Head office
 * changes it; everyone else reads it or only whether it is set.
 */
export default function AlertRoutingPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const routingQuery = useQuery({
    queryKey: ["admin", "emails", "ops-routing"] as const,
    queryFn: fetchAdminOpsRouting,
  });

  const events = routingQuery.data?.events ?? [];
  const adminEmails = routingQuery.data?.admin_emails ?? [];
  const mailboxConfigured =
    routingQuery.data?.shared_mailbox_configured ?? false;

  const rows = useMemo(
    () => pageSlice(events, page, pageSize),
    [events, page, pageSize],
  );

  const hasData = routingQuery.data != null;
  const waiting =
    !hasData && (routingQuery.isPending || routingQuery.isLoading);
  const failed = routingQuery.isError;
  let body = null;
  if (waiting) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={6}
        label="Loading alert routing"
      />
    );
  } else if (hasData) {
    body = (
      <>
        <Notice tone="rule">
          Shared mailbox stays in environment config and is never shown here.
          Role copies use the admin emails on file. Who gets each alert is set
          on the server, so the alert list is read only. The problem report
          email above is the one setting you can change here.
        </Notice>

        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Team mailbox:{" "}
          <span className="text-ggc-ink font-medium">
            {mailboxConfigured ? "Configured" : "Missing"}
          </span>
        </p>

        <section
          aria-labelledby="alert-routing-admins"
          className="flex flex-col gap-2"
        >
          <h2
            id="alert-routing-admins"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Admins who get copies
          </h2>
          {adminEmails.length === 0 ? (
            <Notice tone="rule">
              No admin emails on file. Super Admin and admin-tier addresses are
              missing, so role copies cannot go out until they are added.
            </Notice>
          ) : (
            <ul className="border-ggc-line rounded-ggc-xl m-0 flex list-none flex-col gap-0 overflow-hidden border p-0">
              {adminEmails.map((row) => (
                <li
                  key={`${row.role}:${row.email}`}
                  className="border-ggc-line flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b px-4 py-3 last:border-b-0"
                >
                  <span className="text-ggc-body text-ggc-ink font-medium">
                    {row.email}
                  </span>
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    {roleWord(row.role)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* The cards below 768px sit one level under this heading, not under
            "Admins who get copies" (review round 1, L2). */}
        <h2 className="sr-only">Alerts</h2>
        <DataTable
          title="Alerts"
          columns={COLUMNS}
          rows={rows}
          rowKey={(row) => row.key}
          density="list"
          stacked={{
            title: (row) => alertTitle(row.key),
            // Two keys can share a title ("Failed"); the key tells them apart.
            tieBreak: (row) => row.key,
            // The Alert cell is the title alone.
            titleColumn: "alert",
            facts: ["about", "roles"],
          }}
          pager={{
            page,
            pageSize: pageSize,
            total: events.length,
            onPageChange: setPage,
            onPageSizeChange: (size: number) => {
              setPageSize(size);
              setPage(1);
            },
          }}
        />
      </>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Alert routing"
        icon="bellAlert"
        subtitle="Which team alerts go out by email, and which admins get a copy. Changes are made on the server."
      />
      <ProblemReportEmailCard />
      {/* Stays mounted for the page's life. A failed read is passed through
          even when the cached list is still on screen, and the list stays under it. */}
      <ErrorLine
        error={failed ? routingQuery.error : null}
        op="read"
        about="Could not load alert routing."
        onRetry={() => void routingQuery.refetch()}
        onReload={() => void routingQuery.refetch()}
        listHref="/notifications?tab=ops"
      />
      {body}
    </PageContainer>
  );
}
