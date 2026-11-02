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
      // there is none.
      cell: (row) => <MemberCell name={memberName(row)} id={row.userId} />,
    },
    {
      key: "tier",
      header: "Tier",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell>{row.tierName || EMPTY_VALUE}</TextCell>,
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
      cell: (row) => (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`View ${memberName(row) ?? row.userId}`}
          onClick={() => onView(row)}
        >
          View
        </Button>
      ),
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
      rowKey={(row) => row.userId}
      selectedKey={selectedId}
      minWidth={900}
      pager={pager}
      pagerPlacement="inside"
    />
  );
}
