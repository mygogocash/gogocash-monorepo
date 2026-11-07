"use client";

import { useState } from "react";

import { formatDate } from "@/lib/dateFormat";
import type { UserMembership } from "@/types/adminModules";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTablePagerProps,
} from "../ui/DataTable";
import MemberCell from "../ui/MemberCell";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  autoRenewWords,
  memberName,
  memberPeriodLine,
  memberStatusPill,
} from "./membershipModel";

type Props = {
  rows: readonly UserMembership[];
  selectedId: string | null;
  onView: (member: UserMembership) => void;
  pager: DataTablePagerProps;
};

function columns(
  onView: (member: UserMembership) => void,
  now: number,
): DataTableColumn<UserMembership>[] {
  return [
    {
      key: "member",
      header: "Member",
      width: "minmax(0, 1.4fr)",
      // D3: the username over the ID; the kit cell shows the ID alone when
      // there is none. An account that is gone (no user ref) is a dash.
      cell: (row) =>
        row.userId ? (
          <MemberCell name={memberName(row)} id={row.userId} />
        ) : (
          <TextCell>{EMPTY_VALUE}</TextCell>
        ),
    },
    {
      key: "tier",
      header: "Tier",
      width: "minmax(0, 1fr)",
      // The board draws "GoGoPass Plus · monthly"; the server sends no
      // billing period yet, so it shows greyed.
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-1">
          <TextCell>{row.tierName || EMPTY_VALUE}</TextCell>
          <StateBlock variant="waiting">
            <span className="text-ggc-caption text-ggc-ink-faint">
              {`Billing period ${EMPTY_VALUE}`}
            </span>
          </StateBlock>
        </div>
      ),
    },
    {
      key: "started",
      header: "Started",
      width: "140px",
      cell: (row) => (
        <TextCell sub={memberPeriodLine(row, now) || undefined}>
          {formatDate(row.startDate, EMPTY_VALUE)}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "110px",
      cell: (row) => <StatusPill {...memberStatusPill(row.status)} />,
    },
    {
      key: "renewal",
      header: "Renewal",
      width: "120px",
      cell: (row) => <TextCell>{autoRenewWords(row.autoRenew)}</TextCell>,
    },
    {
      key: "view",
      header: "View",
      hideHeader: true,
      width: "88px",
      align: "end",
      // No account, nothing to open: its payments and Open member need one.
      cell: (row) =>
        row.userId ? (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`View ${memberName(row) ?? row.userId}`}
            onClick={() => onView(row)}
          >
            View
          </Button>
        ) : null,
    },
  ];
}

/** Members on a paid tier (board 1A), newest first, 20 a page. */
export default function MembersTable({
  rows,
  selectedId,
  onView,
  pager,
}: Props) {
  // The clock is read once, so "Ends" and "Ended" do not flip on a re-render.
  const [now] = useState(() => Date.now());
  return (
    <DataTable
      title="Members on a paid tier"
      columns={columns(onView, now)}
      rows={rows}
      // One membership per user; rows whose account is gone share an empty
      // ID, so they are keyed by place.
      rowKey={(row) => row.userId || `no-account-${rows.indexOf(row)}`}
      selectedKey={selectedId}
      minWidth={900}
      stacked={{
        title: (row) =>
          row.userId
            ? `Membership of ${memberName(row) ?? row.userId}`
            : `Membership ${rows.indexOf(row) + 1} (account removed)`,
        status: "status",
        facts: ["tier", "started", "renewal"],
        action: "view",
      }}
      pager={pager}
      pagerPlacement="inside"
    />
  );
}
