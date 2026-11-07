"use client";

import type { NotificationCampaignEmailRow } from "@gogocash/contracts";
import { useRef, useState } from "react";

import { marketDisplayName } from "@/lib/marketFilter";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import StateBlock from "../ui/StateBlock";
import { maskEmail, serverWords } from "./campaignsModel";
import { useMemberEmails } from "./useCampaignsData";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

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
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const query = useMemberEmails(market, page, pageSize);
  const where = marketDisplayName(market);
  const list = query.data;
  const headingRef = useRef<HTMLHeadingElement>(null);

  // A page read swaps the table, its pager too, for the loading block, so
  // focus goes to the board's heading, never the page body.
  function goToPage(next: number) {
    setPage(next);
    headingRef.current?.focus();
  }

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
    // Masked addresses repeat (s***@gmail.com), so a card's heading also
    // says where the member sits in the whole list, across pages (#5707).
    const first = (page - 1) * pageSize + 1;
    const place = new Map(list.members.map((row, i) => [row.id, first + i]));
    body = (
      <DataTable
        title="Member emails"
        columns={COLUMNS}
        rows={list.members}
        rowKey={(row) => row.id}
        minWidth={640}
        stacked={{
          title: (row) =>
            `Member ${place.get(row.id)}, ${maskEmail(row.email)}`,
          // The masked address too, so no More details repeats the heading.
          facts: ["email", "market", "country", "tier"],
        }}
        pager={{
          page,
          pageSize,
          total: list.pagination.total,
          onPageChange: goToPage,
          onPageSizeChange: (size: number) => {
            setPageSize(size);
            goToPage(1);
          },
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
        ref={headingRef}
        id="member-emails-heading"
        tabIndex={-1}
        className="text-ggc-card-title text-ggc-ink m-0 font-bold"
      >
        Member emails
      </h2>
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        {`Verified addresses with email turned on in ${where}. Super Admin only. Each opening is written to the access log; addresses are masked and there is no export.`}
      </p>
      {body}
      {page > 1 && (query.isError || list?.members.length === 0) ? (
        <div>
          <Button variant="secondary" onClick={() => goToPage(1)}>
            Back to the first page
          </Button>
        </div>
      ) : null}
    </section>
  );
}
