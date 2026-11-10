"use client";

import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { formatPhoneDisplay } from "@/utils/helper";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { memberDetailQuery } from "../member/memberQueries";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import ErrorLine from "../ui/ErrorLine";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  accountBalanceLines,
  accountName,
  accountPageHref,
  accountStatuses,
  accountSubtitle,
  linkedMemberOf,
  type McbLinkedMember,
  type McbRow,
} from "./myCashbackUsersModel";

const LIST_PATH = "/users/mycashback";

/** The status in words, as the list and the panel both show it. */
export function McbStatusPills({ row }: { row: McbRow }) {
  const pills = accountStatuses(row).map((status) => (
    <StatusPill key={status.key} label={status.label} tone={status.tone} />
  ));
  if (pills.length === 1) return pills[0];
  return <span className="inline-flex flex-wrap gap-1">{pills}</span>;
}

/**
 * A drawn part with no server read yet: greyed "Waiting on the server", never
 * hidden and never a made-up value. The group names what waits, so a screen
 * reader hears more than the kit's words alone.
 */
function Waiting({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={name}>
      <StateBlock variant="waiting">{children}</StateBlock>
    </div>
  );
}

type MemberDetail = Awaited<
  ReturnType<ReturnType<typeof memberDetailQuery>["queryFn"]>
>;

/**
 * The linked member: what today's View info page reads,
 * `POST /withdraw/list-check-admin/<mcbId>`, under the member page's own key;
 * the server resolves the member from the stored link. That read is heavy (the
 * member's withdrawals, payout methods and conversions) and writes a "Viewed
 * customer withdrawal summary" row each time, for a card that shows two
 * fields. So an answer in the shared cache is used as it is: opening the
 * account again, or after the member page read it, reads nothing until the
 * cache lets it go (30 minutes unused, the app client's `gcTime`). Try again
 * reads again; the member page itself always reads again. Only a linked
 * account reads at all.
 */
function useLinkedMember(mcbId: string, linked: boolean) {
  return useQuery({
    ...memberDetailQuery(mcbId),
    enabled: linked && Boolean(mcbId),
    refetchOnMount: true,
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * D3 (#3667): the Member line is the username, a link to the member profile.
 * With none, only the User ID line shows, with "Copy user ID", as the kit's
 * member cell does; the footer's Open member still opens the profile.
 */
function linkedMemberItems(
  member: McbLinkedMember,
  href: string,
): KeyValueItem[] {
  const name: KeyValueItem[] = member.name
    ? [
        {
          label: "Member",
          value: (
            <ButtonLink variant="text" href={href}>
              {member.name}
            </ButtonLink>
          ),
        },
      ]
    : [];
  return [
    ...name,
    {
      label: "User ID",
      value: member.id,
      mono: true,
      copy: {
        text: member.id,
        label: member.name ? `Copy user ID of ${member.name}` : "Copy user ID",
      },
    },
  ];
}

/** The linked member card. The member's username opens the member profile. */
function LinkedMember({
  detailQ,
  href,
}: {
  detailQ: UseQueryResult<MemberDetail>;
  href: string;
}) {
  let body: ReactNode;
  if (detailQ.isError || !detailQ.data) {
    body = (
      <>
        {detailQ.data || detailQ.isError ? null : (
          <StateBlock
            variant="loading"
            shape="lines"
            count={2}
            label="Loading the linked member"
          />
        )}
        <ErrorLine
          error={detailQ.isError ? detailQ.error : null}
          op="read"
          about="Could not load the linked member."
          onRetry={() => void detailQ.refetch()}
          onReload={() => void detailQ.refetch()}
          listHref={LIST_PATH}
        />
      </>
    );
  } else {
    const member = linkedMemberOf(detailQ.data);
    // The caption sits only beside the link it describes: never above the
    // grey lines, the error, the "no member" words or a member with no
    // username, where nothing opens.
    body = member ? (
      <>
        {member.name ? (
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            Opens the member profile.
          </p>
        ) : null}
        <KeyValueList parts={[{ items: linkedMemberItems(member, href) }]} />
      </>
    ) : (
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        The server finds no GoGoCash member linked to this account now.
      </p>
    );
  }

  return (
    <div
      role="group"
      aria-label="Linked member"
      className="flex flex-col gap-2"
    >
      {body}
    </div>
  );
}

type Props = {
  row: McbRow | null;
  onClose: () => void;
  /** Footer "Copy MyCashback ID": the page copies it and says so. */
  onCopyId: (id: string) => void;
};

/**
 * Board 1B, One account opened: the 440px side panel for one MyCashback
 * account. Read only: its facts, the balance per currency, the linked member
 * and the withdrawals. Open member (or Open account, when no member links to
 * it) goes where today's View info goes, which shows the member, the
 * MyCashback wallet and the withdrawals. What no read gives for this one
 * account (what it can withdraw in GoGoCash, its own withdrawals) waits on the
 * server.
 */
export default function MyCashbackAccountPanel({
  row,
  onClose,
  onCopyId,
}: Props) {
  const linked = row?.hasLinkedGoGoCashUser === true;
  const detailQ = useLinkedMember(row?._id ?? "", linked);
  if (!row) {
    return (
      <DetailPanel open={false} title="" onClose={onClose}>
        {null}
      </DetailPanel>
    );
  }
  const id = row._id;
  const name = accountName(row);
  const href = accountPageHref(id);
  // The list's link flag says Linked, but the read is the authority on who it
  // finds now: when it finds no member, the card says so and the footer opens
  // the account, never a member that is not there.
  const opensMember =
    linked && (!detailQ.data || linkedMemberOf(detailQ.data) !== null);
  const phone = formatPhoneDisplay(row.phoneNumber) || EMPTY_VALUE;
  const email = typeof row.email === "string" && row.email.trim();

  const facts: KeyValueItem[] = [
    {
      label: "MyCashback ID",
      value: id,
      mono: true,
      copy: { text: id, label: `Copy MyCashback ID ${id}` },
    },
    { label: "Name", value: name },
    email
      ? { label: "Email", value: email }
      : { label: "Email", value: EMPTY_VALUE, tone: "muted" },
    {
      label: "Phone",
      value: phone,
      tone: phone === EMPTY_VALUE ? "muted" : undefined,
    },
    { label: "Status", value: <McbStatusPills row={row} /> },
    row.createdAt
      ? { label: "Registered", value: formatDateTimeLine(row.createdAt) }
      : { label: "Registered", value: EMPTY_VALUE, tone: "muted" },
  ];

  const balances = accountBalanceLines(row);
  const balanceItems: KeyValueItem[] =
    balances.length > 0
      ? balances.map((line) => ({ label: line.label, value: line.amount }))
      : [{ label: "Balance", value: EMPTY_VALUE, tone: "muted" }];
  balanceItems.push({
    label: "Can be withdrawn in GoGoCash",
    value: <Waiting name="Can be withdrawn in GoGoCash">{EMPTY_VALUE}</Waiting>,
  });

  return (
    <DetailPanel
      open
      density="roomy"
      title={name}
      meta={
        <span className="text-ggc-caption text-ggc-ink-faint">
          {accountSubtitle(row)}
        </span>
      }
      onClose={onClose}
      closeLabel="Close MyCashback account"
      recordId={id}
      footer={
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" icon="copy" onClick={() => onCopyId(id)}>
            Copy MyCashback ID
          </Button>
          <ButtonLink variant="secondary" icon="user" href={href}>
            {opensMember ? "Open member" : "Open account"}
          </ButtonLink>
        </div>
      }
    >
      <KeyValueList parts={[{ items: facts }]} />
      <KeyValueList title="Balance" parts={[{ items: balanceItems }]} />
      <DetailPanelSection title="Linked member">
        {linked ? (
          <LinkedMember detailQ={detailQ} href={href} />
        ) : (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            No GoGoCash member is linked to this account.
          </p>
        )}
      </DetailPanelSection>
      <DetailPanelSection title="Withdrawals from this account">
        <Waiting name="Withdrawals from this account">
          <KeyValueList
            parts={[{ items: [{ label: "Withdrawal", value: EMPTY_VALUE }] }]}
          />
        </Waiting>
      </DetailPanelSection>
    </DetailPanel>
  );
}
