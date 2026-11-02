"use client";

import type {
  AdminV2StrandedAccount,
  AdminV2StrandedAccountsResponse,
} from "@gogocash/contracts";
import { useMemo, useState, type ReactNode } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import IdCopy from "../ui/IdCopy";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import WhoOwnsItDialog from "./WhoOwnsItDialog";
import {
  accountLabel,
  contestedFrames,
  countLine,
  isRefusal,
  largestBalanceFirst,
  listLine,
  maskedEmail,
  maskedPhone,
  mayLinkContested,
  serverWords,
  thbText,
} from "./contestedModel";
import { useStrandedAccounts } from "./useContestedData";

const SUBTITLE =
  "MyCashback accounts with a balance that no member is linked to. Link one only when you have verified who owns it, for example from the MyCashback registration email.";

const NOT_ALLOWED =
  "Seeing who claims an account and linking it need head-office access and withdrawal approval.";

const MUTED = "text-ggc-body text-ggc-ink-muted m-0";

/**
 * MyCashback contested, redesign page 14 (#4197), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=contested on /users/mycashback/contested.
 *
 * Boards: 1A the two frames and the accounts, largest balance first, with a
 * pager; 1B to 1D in WhoOwnsItDialog; 1E loading; 1F nothing waiting; 1G
 * could not load. Same API as the classic panel (#2889): the list, then the
 * preview and the adjudication. Every role reads the list, so a refusal
 * shows the server's words; only a head-office admin with withdrawal
 * approval gets "See who claims it" and Link.
 */
export default function ContestedPage() {
  const { isHq, apiRole, can } = usePermissions();
  const mayLink = mayLinkContested(isHq, apiRole, can);
  const query = useStrandedAccounts();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [opened, setOpened] = useState<AdminV2StrandedAccount | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const list = query.data;
  const sorted = useMemo(() => largestBalanceFirst(list?.rows ?? []), [list]);

  function open(row: AdminV2StrandedAccount) {
    // The pop-up is modal: while it is open no other account can replace it.
    if (opened !== null) return;
    setDone(null);
    setOpened(row);
  }

  let body: ReactNode;
  if (query.isError) {
    body = isRefusal(query.error) ? (
      <p className={MUTED}>{serverWords(query.error)}</p>
    ) : (
      <StateBlock
        variant="error"
        what="MyCashback accounts"
        reason={serverWords(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (query.isPending || !list) {
    body = (
      <>
        <StateBlock
          variant="loading"
          shape="frames"
          count={2}
          label="Loading account counts"
        />
        <StateBlock
          variant="loading"
          shape="rows"
          count={5}
          label="Loading MyCashback accounts"
        />
      </>
    );
  } else if (list.rows.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="Nothing waiting"
        text="No MyCashback account with a balance is waiting for an owner."
      />
    );
  } else {
    body = (
      <>
        {mayLink ? null : <p className={MUTED}>{NOT_ALLOWED}</p>}
        <SummaryFrames totals={contestedFrames(list)} />
        <AccountsSection
          headingId="contested-list-heading"
          heading="Accounts"
          title="MyCashback accounts"
          list={list}
          rows={sorted}
          line={listLine(list)}
          mayLink={mayLink}
          openedId={opened?.account_id ?? null}
          onOpen={open}
          page={page}
          pageSize={pageSize}
          onPage={setPage}
          onPageSize={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      </>
    );
  }

  // While the pop-up is open the page behind it is inert: nothing on it can
  // be focused or pressed, so no other account can replace the pop-up.
  return (
    <div
      inert={mayLink && opened !== null}
      className="relative flex min-w-0 flex-col gap-6"
    >
      <PageHeader
        title="MyCashback contested"
        icon="warning"
        tile="warning"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {done ? <Notice tone="confirmation">{done}</Notice> : null}
      {body}
      {mayLink && opened ? (
        <WhoOwnsItDialog
          key={opened.account_id}
          account={opened}
          onClose={() => setOpened(null)}
          onLinked={(message) => {
            setDone(message);
            setOpened(null);
            void query.refetch();
          }}
          onAnswered={() => void query.refetch()}
        />
      ) : null}
    </div>
  );
}

/** A heading with its count, the order line and the accounts table with its pager. */
function AccountsSection({
  headingId,
  heading,
  title,
  list,
  rows,
  line,
  mayLink,
  openedId,
  onOpen,
  page,
  pageSize,
  onPage,
  onPageSize,
}: {
  headingId: string;
  heading: string;
  title: string;
  list: Pick<AdminV2StrandedAccountsResponse, "rows" | "total" | "truncated">;
  rows: readonly AdminV2StrandedAccount[];
  line: string;
  mayLink: boolean;
  openedId: string | null;
  onOpen: (row: AdminV2StrandedAccount) => void;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * pageSize, current * pageSize);
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          id={headingId}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          {heading}
        </h2>
        <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
          {countLine(list)}
        </span>
      </div>
      <p className={MUTED}>{line}</p>
      <DataTable
        title={title}
        columns={accountColumns(mayLink, onOpen)}
        rows={pageRows}
        rowKey={(row) => row.account_id}
        selectedKey={openedId}
        minWidth={880}
        pager={{
          page: current,
          pageSize,
          total: rows.length,
          onPageChange: onPage,
          onPageSizeChange: onPageSize,
        }}
      />
    </section>
  );
}

function accountColumns(
  mayLink: boolean,
  onOpen: (row: AdminV2StrandedAccount) => void,
): DataTableColumn<AdminV2StrandedAccount>[] {
  const columns: DataTableColumn<AdminV2StrandedAccount>[] = [
    {
      key: "account",
      header: "Account",
      width: "240px",
      cell: (row) => (
        <IdCopy
          id={accountLabel(row)}
          copyLabel={`Copy account ${accountLabel(row)}`}
          size="id-body"
        />
      ),
    },
    {
      key: "phone",
      header: "Phone",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell>{maskedPhone(row.phone)}</TextCell>,
    },
    {
      key: "email",
      header: "Email",
      width: "minmax(0, 1.4fr)",
      cell: (row) => <TextCell>{maskedEmail(row.email)}</TextCell>,
    },
    {
      key: "balance",
      header: "Balance",
      width: "150px",
      cell: (row) => <TextCell strong>{thbText(row.balance_thb)}</TextCell>,
    },
  ];
  if (!mayLink) return columns;
  return [
    ...columns,
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "170px",
      align: "end",
      cell: (row) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`See who claims it, account ${accountLabel(row)}`}
          onClick={() => onOpen(row)}
        >
          See who claims it
        </Button>
      ),
    },
  ];
}
