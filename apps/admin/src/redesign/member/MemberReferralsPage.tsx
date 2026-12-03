"use client";

import { cutMoney2 } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import InviteQrMark from "@/components/referral/InviteQrMark";
import {
  getReferralReceipt,
  getUserReferralSummary,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { canDrawInviteQr, downloadInviteQrPng } from "@/lib/inviteQr";

import { formatMoney } from "../format";
import Button, { IconButton } from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import Dialog from "../ui/Dialog";
import { CopyButton } from "../ui/IdCopy";
import MemberCell from "../ui/MemberCell";
import { isRefusal, refusalWords } from "../ui/refusal";
import StatusPill from "../ui/StatusPill";

import { DrillBlock, DrillHeader, LoadError } from "./MemberDrill";
import MemberFilters from "./MemberFilters";
import type { MemberLinks } from "./memberLinks";
import type { MemberChip } from "./memberModel";
import {
  FRIEND_CONVERSION_OPTIONS,
  FRIEND_JOINED_PERIODS,
  friendLines,
  friendsQuery,
  inviteLink,
  type FriendLine,
} from "./memberReferrals";
import MemberReferralReceipt from "./MemberReferralReceipt";
import MemberRepairInviter from "./MemberRepairInviter";
import MemberStat from "./MemberStat";
import { useDebouncedState } from "./useDebounced";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import StateBlock from "../ui/StateBlock";
import PageContainer from "../ui/PageContainer";

const CARD =
  "border-ggc-line rounded-ggc-xl bg-ggc-surface flex min-w-0 flex-col gap-0.5 border px-4 py-3.5";

function friendColumns(
  open: (line: FriendLine) => void,
): readonly DataTableColumn<FriendLine>[] {
  return [
    {
      key: "friend",
      header: "Friend",
      width: "minmax(0, 1.3fr)",
      // D3: the friend's username over the ID; with none, the kit cell shows
      // the ID alone with "Copy user ID", never a dash for the name.
      cell: (row) => <MemberCell name={row.name} id={row.friendId} />,
    },
    {
      key: "joined",
      header: "Create ac.",
      width: "140px",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <StatusPill label="Done" tone="positive" />
          <span className="text-ggc-caption text-ggc-ink-faint">
            {row.joined}
          </span>
        </span>
      ),
    },
    {
      key: "conversions",
      header: "Conversions",
      width: "120px",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <span
            className={`text-ggc-body tabular-nums ${row.atCap ? "text-ggc-warning" : "text-ggc-ink"}`}
          >
            {row.conversions}
          </span>
          <span className="text-ggc-caption text-ggc-ink-faint">{row.of}</span>
        </span>
      ),
    },
    {
      key: "earn",
      header: "Earn",
      width: "120px",
      type: "money",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <span
            className={`text-ggc-body tabular-nums ${row.earnMuted ? "text-ggc-ink-muted" : "text-ggc-ink"}`}
          >
            {row.earn}
          </span>
          <span className="text-ggc-caption text-ggc-ink-faint">
            {row.pending ? `THB · ${row.pending} pending` : "THB"}
          </span>
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      width: "90px",
      cell: (row) => (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => open(row)}
          data-referral-view={row.friendId}
        >
          View
        </Button>
      ),
    },
  ];
}

/**
 * A label, its value and the 28px tool column (44px below 768px, the copy
 * button's phone size, #5707), as the profile cards draw it.
 */
function CardRow({
  label,
  children,
  tool,
}: {
  label: string;
  children: React.ReactNode;
  tool?: React.ReactNode;
}) {
  return (
    <div className="grid min-h-[30px] grid-cols-[120px_minmax(0,1fr)_28px] items-start gap-3 max-md:grid-cols-[120px_minmax(0,1fr)_44px]">
      <span className="text-ggc-body text-ggc-ink-muted pt-1">{label}</span>
      <span className="text-ggc-body text-ggc-ink flex min-w-0 flex-wrap items-center gap-1.5 pt-1">
        {children}
      </span>
      {tool ?? null}
    </div>
  );
}

const MONO = "font-ggc-mono text-ggc-id-body [overflow-wrap:anywhere]";

/**
 * Board 8A, "Referrals" (MemberC, referrals view): the invite and inviter,
 * the three figures, the friends this member invited (the server's own
 * referral rows, #2604), narrowed by Conversions, Joined and a name or user
 * id (#4067), and the inviter repair (#2608). View opens the friend's
 * referral receipt in the kit Dialog (#5457), 760px wide so its six columns
 * fit: focus moves in, Tab stays inside, Escape and the close icon close it, a
 * focus move behind it (Cmd/Ctrl+K) comes back, and focus goes back to View,
 * or to the friends search box when a search that landed while it was open
 * has taken View off the page. A read that failed is announced, with Try
 * again. A refusal (403) is the server's words with no Try again, in the
 * friends block and in the receipt (#5363).
 */
export default function MemberReferralsPage({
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
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [searchInput, setSearchInput] = useState("");
  const [conversions, setConversions] = useState("");
  const [joined, setJoined] = useState("");
  const [openFriend, setOpenFriend] = useState<string | null>(null);
  const friendsTitleRef = useRef<HTMLHeadingElement>(null);
  const [search, settleSearch] = useDebouncedState(searchInput.trim());
  const params = friendsQuery(
    { search, conversions, joined },
    { page, limit: pageSize },
    // eslint-disable-next-line react-hooks/purity -- the joined-date filter is counted back from today
    new Date(),
  );
  const filtered = Boolean(search || conversions || joined);
  const summaryQ = useQuery({
    queryKey: ["admin", "ref", "user", userId, params],
    queryFn: () => getUserReferralSummary(userId, params),
  });
  const receiptQ = useQuery({
    queryKey: ["admin", "ref", "receipt", openFriend],
    queryFn: () => getReferralReceipt(openFriend ?? ""),
    enabled: Boolean(openFriend),
  });

  const summary = summaryQ.data;
  const invite = inviteLink(summary?.user.referralCode ?? "");
  const friends = friendLines(
    summary?.data ?? [],
    summary?.maxConversions ?? 0,
  );
  const totals = summary?.totals ?? {
    friends: 0,
    conversions: 0,
    earned: 0,
    pending: 0,
  };
  const total = summary?.total ?? 0;

  let friendsBody;
  if (summaryQ.isPending) {
    friendsBody = (
      <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
    );
  } else if (summaryQ.isError) {
    friendsBody = (
      <LoadError
        message="Could not load this member's referrals."
        error={summaryQ.error}
        onRetry={() => void summaryQ.refetch()}
      />
    );
  } else if (friends.length === 0) {
    friendsBody = filtered ? (
      <StateBlock
        variant="empty"
        title="No friends match the search or filters."
        onClearFilters={() => {
          setSearchInput("");
          // No read goes out with the old search a typing pause later.
          settleSearch("");
          setConversions("");
          setJoined("");
          setPage(1);
        }}
      />
    ) : (
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        This member has not invited anyone yet.
      </p>
    );
  } else {
    friendsBody = (
      <DataTable
        title="Invited friends"
        columns={friendColumns((line) => setOpenFriend(line.friendId))}
        rows={friends}
        rowKey={(row) => row.id}
        minWidth={720}
        stacked={{
          title: (row) => `Friend ${row.name || row.friendId}`,
          facts: ["joined", "conversions", "earn"],
          action: "actions",
        }}
        pager={{
          page,
          pageSize,
          total,
          // A page or size read swaps the table, pager too, for "Loading…",
          // so focus goes to the block's heading (#5812 review r2 L2).
          onPageChange: (next) => {
            setPage(next);
            friendsTitleRef.current?.focus();
          },
          onPageSizeChange: (size) => {
            setPageSize(size);
            setPage(1);
            friendsTitleRef.current?.focus();
          },
        }}
      />
    );
  }

  return (
    <PageContainer width="wide" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Referrals"
        chip={chip}
      />
      <div className="flex flex-col gap-6">
        <DrillBlock title="Invite">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] items-stretch gap-3">
            <div className={CARD}>
              <span className="text-ggc-body text-ggc-ink pb-1.5 font-bold">
                Their invite
              </span>
              <CardRow
                label="Invite link"
                tool={
                  invite ? (
                    <CopyButton
                      value={invite.full}
                      label="Copy invite link"
                      size={28}
                    />
                  ) : undefined
                }
              >
                <span className={MONO}>{invite?.shown ?? "—"}</span>
              </CardRow>
              <CardRow
                label="Invite code"
                tool={
                  summary?.user.referralCode ? (
                    <CopyButton
                      value={summary.user.referralCode}
                      label="Copy invite code"
                      size={28}
                    />
                  ) : undefined
                }
              >
                <span className={MONO}>
                  {summary?.user.referralCode || "—"}
                </span>
              </CardRow>
              {invite && canDrawInviteQr(invite.full) ? (
                <CardRow
                  label="QR code"
                  tool={
                    <IconButton
                      icon="download"
                      label="Download QR code"
                      size={28}
                      // A 44px touch target below 768px, like the copy
                      // buttons in the same column (#5707).
                      className="max-md:min-h-11 max-md:min-w-11"
                      onClick={() => {
                        void downloadInviteQrPng(
                          invite.full,
                          summary?.user.referralCode ?? "",
                        );
                      }}
                    />
                  }
                >
                  <InviteQrMark
                    inviteUrl={invite.full}
                    size={110}
                    className="border-ggc-line rounded-ggc-md border"
                  />
                </CardRow>
              ) : null}
            </div>
            <div className={CARD}>
              <span className="text-ggc-body text-ggc-ink pb-1.5 font-bold">
                Inviter
              </span>
              <CardRow
                label="Invited by"
                tool={
                  summary?.invitedBy ? (
                    <CopyButton
                      value={summary.invitedBy.id}
                      label="Copy inviter user ID"
                      size={28}
                    />
                  ) : undefined
                }
              >
                {summary?.invitedBy
                  ? [summary.invitedBy.username, summary.invitedBy.id]
                      .filter(Boolean)
                      .join(" · ")
                  : summary
                    ? "Nobody · joined on their own"
                    : "…"}
              </CardRow>
            </div>
          </div>
        </DrillBlock>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] items-stretch gap-3">
          <MemberStat
            icon="users"
            label="Friends"
            value={totals.friends.toLocaleString("en-US")}
            sub="users"
          />
          <MemberStat
            icon="swap"
            label="Conversions"
            value={totals.conversions.toLocaleString("en-US")}
            sub="earning"
          />
          <MemberStat
            icon="coins"
            label="Earned"
            value={formatMoney(cutMoney2(totals.earned).toFixed(2))}
            tone="green"
            sub={
              totals.pending > 0
                ? `${formatMoney(cutMoney2(totals.pending).toFixed(2))} pending`
                : undefined
            }
          />
        </div>
        <DrillBlock
          title="Invited friends"
          titleRef={friendsTitleRef}
          chip={`${totals.friends} ${totals.friends === 1 ? "friend" : "friends"}`}
          desc="View opens the referral receipt."
        >
          <MemberFilters
            searchLabel="Search invited friends"
            placeholder="Friend name or user ID…"
            search={searchInput}
            onSearch={(value) => {
              setSearchInput(value);
              setPage(1);
            }}
            more={false}
            selects={[
              {
                label: "Conversions",
                all: "All friends",
                value: conversions,
                options: FRIEND_CONVERSION_OPTIONS.map(
                  (option) => option.label,
                ),
                onChange: (value) => {
                  setConversions(value);
                  setPage(1);
                },
              },
              {
                label: "Joined",
                all: "All time",
                value: joined,
                options: FRIEND_JOINED_PERIODS,
                onChange: (value) => {
                  setJoined(value);
                  setPage(1);
                },
              },
            ]}
          />
          {friendsBody}
        </DrillBlock>
        <hr className="border-ggc-line my-2 w-full border-0 border-t" />
        <MemberRepairInviter userId={userId} />
      </div>
      {openFriend ? (
        <Dialog
          title="Referral receipt"
          width={760}
          closeLabel="Close referral receipt"
          onClose={() => setOpenFriend(null)}
          // The kit Dialog uses this when nothing had focus as it opened
          // (Safari does not focus a clicked button) or when the opener has
          // left the page (a search typed just before View lands while the
          // receipt is open). The friend's View when it is still drawn, else
          // the Invited friends heading: never the search box, where a mouse
          // close would leave a cursor and a focus ring (#5478).
          returnFocus={() =>
            document.querySelector<HTMLElement>(
              `[data-referral-view="${CSS.escape(openFriend)}"]`,
            ) ?? friendsTitleRef.current
          }
        >
          {/* Try again puts a read with no receipt back to pending, so
              "Loading…" shows while it runs and a second failure is a new alert.
              A refusal is the server's words with no Try again (#5363). */}
          {receiptQ.isError && isRefusal(receiptQ.error) ? (
            <p role="alert" className="text-ggc-body text-ggc-ink-muted m-0">
              {refusalWords(receiptQ.error)}
            </p>
          ) : receiptQ.isError ? (
            <div className="flex flex-col items-start gap-3">
              <div role="alert" className="flex flex-col gap-1">
                <p className="text-ggc-body text-ggc-danger m-0">
                  Could not load this referral&apos;s conversions.
                </p>
                <p className="text-ggc-body text-ggc-ink-muted m-0">
                  {getApiErrorMessage(receiptQ.error)}
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={(event) => {
                  // Try again goes while the receipt is read: focus waits on
                  // the pop-up, never the page.
                  event.currentTarget
                    .closest<HTMLElement>('[role="dialog"]')
                    ?.focus();
                  void receiptQ.refetch();
                }}
              >
                Try again
              </Button>
            </div>
          ) : receiptQ.data ? (
            <MemberReferralReceipt receipt={receiptQ.data} />
          ) : (
            <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
          )}
        </Dialog>
      ) : null}
    </PageContainer>
  );
}
