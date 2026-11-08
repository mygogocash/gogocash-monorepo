"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { usePermissions } from "@/hooks/usePermissions";

import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import { CopyButton } from "../ui/IdCopy";
import Notice from "../ui/Notice";
import StatusPill from "../ui/StatusPill";
import {
  canDecideWithdrawals,
  canMarkWithdrawPaid,
} from "../withdraw/withdrawActions";
import WithdrawPanel from "../withdraw/WithdrawPanel";

import { DrillBlock, DrillHeader } from "./MemberDrill";
import MemberFilters from "./MemberFilters";
import type { MemberLinks } from "./memberLinks";
import type { MemberChip } from "./memberModel";
import { memberDetailQuery } from "./memberQueries";
import MemberStat from "./MemberStat";
import {
  filterRequests,
  payoutMethodLines,
  requestLines,
  withdrawStats,
  type PayoutMethodLine,
  type RequestFilter,
  type RequestLine,
} from "./memberWithdrawals";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import StateBlock from "../ui/StateBlock";
import PageContainer from "../ui/PageContainer";

const Muted = ({ children }: { children: string }) => (
  <span className="text-ggc-body text-ggc-ink-muted">{children}</span>
);

const Mono = ({ children }: { children: string }) =>
  children === "—" ? (
    <Muted>{children}</Muted>
  ) : (
    <span className="font-ggc-mono text-ggc-id-body text-ggc-ink [overflow-wrap:anywhere]">
      {children}
    </span>
  );

/** A value the admin types into the bank app, with its copy button. */
function Copyable({
  value,
  label,
  children,
}: {
  value: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      {children}
      {value && value !== "—" ? (
        <CopyButton value={value} label={label} />
      ) : null}
    </span>
  );
}

const METHOD_COLUMNS: readonly DataTableColumn<PayoutMethodLine>[] = [
  {
    key: "n",
    header: "#",
    width: "36px",
    cell: (row) => <Muted>{row.n}</Muted>,
  },
  {
    key: "bank",
    header: "Bank",
    width: "minmax(0, 1fr)",
    cell: (row) => (
      <Copyable value={row.bank} label="Copy bank name">
        <TextCell strong>{row.bank}</TextCell>
      </Copyable>
    ),
  },
  {
    key: "name",
    header: "Account name",
    width: "minmax(0, 1.2fr)",
    cell: (row) => (
      <Copyable value={row.name} label="Copy account name">
        <TextCell sub={row.thai || undefined}>{row.name}</TextCell>
      </Copyable>
    ),
  },
  {
    key: "number",
    header: "Account number",
    width: "170px",
    cell: (row) => (
      <Copyable value={row.number} label="Copy account number">
        <Mono>{row.number}</Mono>
      </Copyable>
    ),
  },
  {
    key: "method",
    header: "Method",
    width: "120px",
    cell: (row) => <TextCell>{row.method}</TextCell>,
  },
  {
    key: "default",
    header: "Default",
    width: "90px",
    cell: (row) =>
      row.isDefault ? (
        <StatusPill label="Default" tone="positive" icon="check" />
      ) : (
        <Muted>—</Muted>
      ),
  },
];

function requestColumns(
  open: (line: RequestLine) => void,
): readonly DataTableColumn<RequestLine>[] {
  return [
    {
      key: "n",
      header: "#",
      width: "36px",
      cell: (row) => <Muted>{row.n}</Muted>,
    },
    {
      key: "wallet",
      header: "Wallet",
      // Fits "GGC + MCB" on one line.
      width: "90px",
      cell: (row) => <TextCell strong>{row.wallet}</TextCell>,
    },
    {
      key: "requested",
      header: "Requested amount",
      width: "120px",
      type: "money",
      cell: (row) => <TextCell>{row.requested}</TextCell>,
    },
    {
      key: "net",
      header: "Net amount",
      width: "120px",
      type: "money",
      cell: (row) => <TextCell strong>{row.net}</TextCell>,
    },
    {
      key: "status",
      header: "Status",
      width: "150px",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <StatusPill {...row.pill} />
          {row.statusNote ? (
            <span className="text-ggc-caption text-ggc-ink-faint [overflow-wrap:anywhere]">
              {row.statusNote}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "method",
      header: "Method",
      width: "110px",
      cell: (row) => <TextCell>{row.method}</TextCell>,
    },
    {
      key: "details",
      header: "Details",
      width: "minmax(0, 1.6fr)",
      cell: (row) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          {row.details.map((detail, index) => (
            <Copyable
              key={detail.copyLabel}
              value={detail.value}
              label={detail.copyLabel}
            >
              {/* One font and size under the bank (owner, 25 Oct 2026). */}
              <TextCell strong={index === 0}>{detail.value}</TextCell>
            </Copyable>
          ))}
        </span>
      ),
    },
    {
      key: "slip",
      header: "Slip file",
      width: "90px",
      cell: (row) =>
        row.slip === "N/A" ? (
          <Muted>{row.slip}</Muted>
        ) : (
          <TextCell>{row.slip}</TextCell>
        ),
    },
    {
      key: "date",
      header: "Date",
      width: "140px",
      cell: (row) => (
        <TextCell sub={row.time || undefined}>{row.date}</TextCell>
      ),
    },
    {
      key: "action",
      header: "Action",
      width: "80px",
      cell: (row) => (
        <Button
          variant={row.action === "Update" ? "primary" : "secondary"}
          size="sm"
          onClick={() => open(row)}
        >
          {row.action}
        </Button>
      ),
    },
  ];
}

const NO_FILTER: RequestFilter = {
  status: "",
  wallet: "",
  method: "",
  search: "",
};
const unique = (values: readonly string[]) => [...new Set(values)];

/** Board 5A, "Withdrawals" (MemberC, withdrawals view). */
export default function MemberWithdrawalsPage({
  userId,
  heading,
  chip,
  links,
}: {
  userId: string;
  heading: string;
  chip: MemberChip;
  links: MemberLinks;
}) {
  const queryClient = useQueryClient();
  const { apiRole, can } = usePermissions();
  const detailQ = useQuery(memberDetailQuery(userId));
  const [filter, setFilter] = useState<RequestFilter>(NO_FILTER);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [openId, setOpenId] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const detail = detailQ.data;
  const rows = detail?.withdrawList ?? [];
  const stats = withdrawStats(rows);
  const methods = payoutMethodLines(detail?.withdrawMethods ?? []);
  const lines = requestLines(rows, {
    _id: detail?.user?._id ?? userId,
    username: detail?.user?.username,
    email: detail?.user?.email,
  });
  const shown = filterRequests(lines, filter);
  const pages = Math.max(1, Math.ceil(shown.length / pageSize));
  const current = Math.min(page, pages);
  const opened = lines.find((line) => line.id === openId) ?? null;
  const set = (key: keyof RequestFilter) => (value: string) => {
    setFilter((was) => ({ ...was, [key]: value }));
    setPage(1);
  };

  return (
    <PageContainer width="wide" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Withdrawals"
        chip={chip}
      />
      <div className="flex flex-col gap-6">
        {done ? <Notice tone="confirmation">{done}</Notice> : null}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] items-stretch gap-3">
          <MemberStat
            icon="clock"
            label="Requested withdraw"
            value={stats.requested.value}
            sub={stats.requested.sub}
            tone="amber"
            inline={false}
          />
          <MemberStat
            icon="warning"
            label="Rejected"
            value={stats.rejected.value}
            sub={stats.rejected.sub}
            tone="red"
            inline={false}
          />
          <MemberStat
            icon="refresh"
            label="Returned"
            value={stats.returned.value}
            sub={stats.returned.sub}
            inline={false}
          />
          <MemberStat
            icon="wallet"
            label="Total withdrawn"
            value={stats.withdrawn.value}
            sub={stats.withdrawn.sub}
            inline={false}
          />
        </div>
        <DrillBlock title="Payout methods" chip={`${methods.length} saved`}>
          {methods.length === 0 ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              No payout method saved.
            </p>
          ) : (
            <DataTable
              title="Payout methods"
              columns={METHOD_COLUMNS}
              rows={methods}
              rowKey={(row) => row.id}
              minWidth={860}
              stacked={{
                title: (row) => `Payout method ${row.n}`,
                status: "default",
                facts: ["bank", "name", "number", "method"],
              }}
            />
          )}
        </DrillBlock>
        <DrillBlock
          title="Withdrawal requests"
          chip={`${lines.length} total`}
          desc="Update and View open the withdrawal review panel."
        >
          <MemberFilters
            searchLabel="Search withdrawal requests"
            placeholder="Bank, account number, amount…"
            search={filter.search}
            onSearch={set("search")}
            selects={[
              {
                label: "Status",
                all: "All statuses",
                value: filter.status,
                options: unique(lines.map((line) => line.pill.label)),
                onChange: set("status"),
              },
              {
                label: "Wallet",
                all: "GGC and MCB",
                value: filter.wallet,
                options: ["GGC", "MCB"],
                onChange: set("wallet"),
              },
              {
                label: "Method",
                all: "All methods",
                value: filter.method,
                options: unique(lines.map((line) => line.method)),
                onChange: set("method"),
              },
            ]}
          />
          {detailQ.isLoading ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
          ) : shown.length === 0 ? (
            lines.length === 0 ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                No withdrawal requests yet.
              </p>
            ) : (
              <StateBlock
                variant="empty"
                title="No requests match these filters."
                onClearFilters={() => {
                  setFilter(NO_FILTER);
                  setPage(1);
                }}
              />
            )
          ) : (
            <DataTable
              title="Withdrawal requests"
              columns={requestColumns((line) => {
                setDone(null);
                setOpenId(line.id);
              })}
              rows={shown.slice((current - 1) * pageSize, current * pageSize)}
              rowKey={(row) => row.id}
              selectedKey={openId}
              minWidth={1220}
              stacked={{
                title: (row) => `Withdrawal request ${row.n}`,
                status: "status",
                facts: ["wallet", "requested", "net", "date"],
                action: "action",
              }}
              pager={{
                page: current,
                pageSize,
                total: shown.length,
                onPageChange: setPage,
                onPageSizeChange: (size) => {
                  setPageSize(size);
                  setPage(1);
                },
              }}
            />
          )}
        </DrillBlock>
      </div>
      {opened ? (
        <DetailPanelDock>
          <WithdrawPanel
            key={opened.id}
            row={opened.row}
            canDecide={canDecideWithdrawals(apiRole, can)}
            canMarkPaid={canMarkWithdrawPaid(apiRole, can)}
            onClose={() => setOpenId(null)}
            onDone={(text) => {
              setOpenId(null);
              setDone(text);
              void queryClient.invalidateQueries({
                queryKey: ["getWithdrawDetail", userId],
              });
            }}
          />
        </DetailPanelDock>
      ) : null}
    </PageContainer>
  );
}
