"use client";

import type { NotificationCampaignEmailRow } from "@gogocash/contracts";
import { useState } from "react";

import { marketDisplayName } from "@/lib/marketFilter";

import { EMPTY_VALUE } from "../format";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import StateBlock from "../ui/StateBlock";
import {
  MEMBER_EMAILS_PAGE_SIZE,
  maskEmail,
  serverWords,
} from "./campaignsModel";
import { useMemberEmails } from "./useCampaignsData";

const COLUMNS: DataTableColumn<NotificationCampaignEmailRow>[] = [
  {
    key: "email",
    header: "Email",
    width: "minmax(0, 1.6fr)",
    cell: (row) => <TextCell>{maskEmail(row.email)}</TextCell>,
  },
  {
    key: "market",
    header: "Market",
    width: "100px",
    cell: (row) => <TextCell>{row.market ?? EMPTY_VALUE}</TextCell>,
  },
  {
    key: "country",
    header: "Country",
    width: "100px",
    cell: (row) => <TextCell>{row.country ?? EMPTY_VALUE}</TextCell>,
  },
  {
    key: "tier",
    header: "Membership tier",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell>{row.membership_tier ?? EMPTY_VALUE}</TextCell>,
  },
];

/**
 * Board 1E, Member emails (#4239): Super Admin only on this page, mounted
 * only while one has it open. Every answered read is one access-log entry
 * on the API (admin-emails.controller.ts), so the read is never cached,
 * prefetched or retried. The API sends each address in full
 * (admin-emails.service.ts); the page masks it. No copy, no export.
 */
export default function MemberEmails({ market }: { market: string }) {
  const [page, setPage] = useState(1);
  const query = useMemberEmails(market, page);
  const where = marketDisplayName(market);
  const list = query.data;

  let body;
  if (query.isError) {
    body = (
      <StateBlock
        variant="error"
        what="member emails"
        reason={serverWords(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (query.isPending || !list) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading member emails"
      />
    );
  } else if (list.members.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title={`No member emails we can send to in ${where}`}
        text="Only verified addresses with email turned on show here."
      />
    );
  } else {
    body = (
      <DataTable
        title="Member emails"
        columns={COLUMNS}
        rows={list.members}
        rowKey={(row) => row.id}
        minWidth={640}
        pager={{
          page,
          pageSize: MEMBER_EMAILS_PAGE_SIZE,
          total: list.pagination.total,
          onPageChange: setPage,
        }}
      />
    );
  }

  return (
    <section
      aria-labelledby="member-emails-heading"
      className="flex min-w-0 flex-col gap-3"
    >
      <h2
        id="member-emails-heading"
        className="text-ggc-card-title text-ggc-ink m-0 font-bold"
      >
        Member emails
      </h2>
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        {`Verified addresses with email turned on in ${where}. Super Admin only. Each opening is written to the access log; addresses are masked and there is no export.`}
      </p>
      {body}
    </section>
  );
}
