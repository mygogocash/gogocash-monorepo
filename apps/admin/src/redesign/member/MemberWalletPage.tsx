"use client";

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { putMissingOrderSubmit } from "@/lib/api/adminModulesApi";
import type { McbWalletState } from "@/lib/cashbackTotals";

import Button, { ButtonLink } from "../ui/Button";
import { countWords } from "../ui/CountBadge";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import ErrorLine from "../ui/ErrorLine";
import StatusPill from "../ui/StatusPill";

import MemberConversions from "./MemberConversions";
import { DrillBlock, DrillHeader } from "./MemberDrill";
import MemberFreeze from "./MemberFreeze";
import MemberStat from "./MemberStat";
import type { MemberLinks } from "./memberLinks";
import type { MemberChip } from "./memberModel";
import {
  claimLines,
  conversionLines,
  walletStats,
  type ClaimLine,
  type ConversionInput,
} from "./memberWallet";
import {
  OPEN_CLAIMS,
  RESOLVED_CLAIMS,
  freezeLogQuery,
  memberClaimsQuery,
  memberDetailQuery,
  walletDetailQuery,
} from "./memberQueries";
import PageContainer from "../ui/PageContainer";

/** One claim's Submit, shared by its table row and its card (#5707). */
const submitKey = (claimId: string) => ["admin", "mo", "submit", claimId];

function ClaimAction({
  line,
  userId,
  listHref,
}: {
  line: ClaimLine;
  userId: string;
  listHref: string;
}) {
  const queryClient = useQueryClient();
  // The row and the card are two trees, so crossing 768px remounts this
  // button. The send is read from the query client by key, not from this
  // mount, so the new button stays off and a second PUT cannot go out.
  const sending = useIsMutating({ mutationKey: submitKey(line.id) }) > 0;
  const submit = useMutation({
    mutationKey: submitKey(line.id),
    mutationFn: () => putMissingOrderSubmit(line.id),
    // Returned, so the send stays running until the re-read lands and the
    // claim reads Submitted: no gap in which Submit is on again.
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: ["admin", "mo", "member", userId],
      }),
  });
  if (line.action === "open") {
    return (
      <ButtonLink href={line.href} variant="secondary" size="sm">
        Open
      </ButtonLink>
    );
  }
  // The API's own words: a 409 names the conversion that already tracks it.
  const replay = () => {
    if (!sending) submit.mutate();
  };
  return (
    <>
      <Button variant="primary" size="sm" disabled={sending} onClick={replay}>
        Submit to partner
      </Button>
      <ErrorLine
        error={submit.error}
        op="write"
        about="Could not submit this claim."
        onRetry={replay}
        onReload={replay}
        listHref={listHref}
      />
    </>
  );
}

function claimColumns(
  userId: string,
  listHref: string,
): readonly DataTableColumn<ClaimLine>[] {
  return [
    {
      key: "claimed",
      header: "Claimed",
      width: "170px",
      cell: (row) => (
        <TextCell sub={row.time || undefined}>{row.date}</TextCell>
      ),
    },
    {
      key: "order",
      header: "Order",
      width: "minmax(0, 1fr)",
      cell: (row) => (
        <TextCell strong sub={row.order}>
          {row.merchant}
        </TextCell>
      ),
    },
    {
      key: "amount",
      header: "Order amount",
      width: "130px",
      type: "money",
      cell: (row) => <TextCell>{row.amount}</TextCell>,
    },
    {
      key: "status",
      header: "Status",
      width: "120px",
      cell: (row) => (
        <StatusPill
          label={row.status.label}
          tone={row.status.tone}
          sub={row.status.sub ?? undefined}
        />
      ),
    },
    {
      key: "by",
      header: "Submitted by",
      width: "190px",
      cell: (row) =>
        row.by ? (
          <TextCell sub={row.by.when || undefined}>{row.by.name}</TextCell>
        ) : (
          <span className="text-ggc-body text-ggc-ink-faint">—</span>
        ),
    },
    {
      key: "action",
      header: "Action",
      width: "150px",
      cell: (row) => (
        <ClaimAction line={row} userId={userId} listHref={listHref} />
      ),
    },
  ];
}

/** Board 4A, "Wallet and conversions" (MemberC, conversions view). */
export default function MemberWalletPage({
  userId,
  heading,
  chip,
  links,
  figures,
}: {
  userId: string;
  heading: string;
  chip: MemberChip;
  links: MemberLinks;
  figures: {
    totals: readonly { status: string; totalTHB?: number | null }[] | null;
    ggcNet: number | null;
    ggcPending: boolean;
    ggcError: boolean;
    mcb: McbWalletState;
  };
}) {
  const detailQ = useQuery(memberDetailQuery(userId));
  const walletQ = useQuery(walletDetailQuery(userId));
  const logQ = useQuery(freezeLogQuery(userId));
  const openQ = useQuery(memberClaimsQuery(userId, OPEN_CLAIMS));
  const resolvedQ = useQuery(memberClaimsQuery(userId, RESOLVED_CLAIMS));

  const status = walletQ.data?.wallet.status;
  const stats = walletStats({ ...figures, frozen: status === "frozen" });
  const claims = claimLines(openQ.data?.data ?? []);
  const conversions = conversionLines(
    (detailQ.data?.allConversions ?? []) as unknown as ConversionInput[],
    Number(detailQ.data?.fee?.system ?? 0),
    resolvedQ.data?.data ?? [],
  );

  return (
    <PageContainer width="wide" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Wallet and conversions"
        chip={chip}
      />
      <div className="flex flex-col gap-6">
        <DrillBlock title="Wallet" big>
          <div className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-3">
            <MemberStat
              icon="coins"
              label="Total earned cashback"
              value={stats.earned}
              sub="approved"
            />
            <MemberStat
              icon="wallet"
              label="GoGoCash withdrawable"
              value={stats.ggc.value}
              sub={stats.ggc.sub}
              tone="green"
            />
            <MemberStat
              icon="wallet"
              label="MyCashback wallet"
              value={stats.mcb.value}
              sub={stats.mcb.sub || undefined}
              inline={false}
              chevron
              breakdown={stats.mcb.breakdown}
              className="sm:row-span-2"
            />
            <MemberStat
              icon="clock"
              label="Pending"
              value={stats.pending}
              sub="waiting on partners"
              tone="amber"
            />
            <MemberStat
              icon="warning"
              label="Rejected"
              value={stats.rejected}
              sub="by partners"
              tone="red"
            />
          </div>
        </DrillBlock>
        <DrillBlock
          title="Missing conversion claims"
          chip={countWords({
            value: claims.length,
            unit: "open",
            loading: openQ.isPending,
            failed: openQ.isError,
          })}
          desc="Open claims only. Approved and rejected claims move to All conversions. The member is paid only after the partner pays GoGoCash; to make up for something, give compensation instead."
        >
          {openQ.isPending || openQ.isError ? (
            <>
              {openQ.isPending ? (
                <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
              ) : null}
              <ErrorLine
                error={openQ.isError ? openQ.error : null}
                op="read"
                about="Could not load this member's claims."
                onRetry={() => void openQ.refetch()}
                onReload={() => void openQ.refetch()}
                listHref={links.hub}
              />
            </>
          ) : claims.length === 0 ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              No open claims.
            </p>
          ) : (
            <DataTable
              title="Missing conversion claims"
              columns={claimColumns(userId, links.hub)}
              rows={claims}
              rowKey={(row) => row.id}
              minWidth={960}
              stacked={{
                title: (row) => `Claim ${row.merchant} ${row.order}`,
                status: "status",
                facts: ["claimed", "order", "amount", "by"],
                action: "action",
              }}
            />
          )}
        </DrillBlock>
        <hr className="border-ggc-line my-2 w-full border-0 border-t" />
        <MemberConversions lines={conversions} loading={detailQ.isLoading} />
        <hr className="border-ggc-line my-2 w-full border-0 border-t" />
        <MemberFreeze
          userId={userId}
          status={status}
          log={logQ.data?.data ?? []}
          listHref={links.hub}
        />
      </div>
    </PageContainer>
  );
}
