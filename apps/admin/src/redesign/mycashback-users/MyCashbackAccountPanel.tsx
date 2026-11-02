"use client";

import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { formatPhoneDisplay } from "@/utils/helper";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { memberDetailQuery } from "../member/memberQueries";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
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
  type McbRow,
} from "./myCashbackUsersModel";

const NO_ANSWER = "The server did not answer. Try again in a moment.";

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

/**
 * The linked member card. It reads what today's View info page reads,
 * `POST /withdraw/list-check-admin/<mcbId>`, under the member page's own key:
 * the server resolves the member from the stored link. The member's name
 * opens the member profile.
 */
function LinkedMember({ mcbId, href }: { mcbId: string; href: string }) {
  const detailQ = useQuery({
    ...memberDetailQuery(mcbId),
    // Opening the panel again within a minute reuses the answer; the member
    // page itself always reads again.
    refetchOnMount: true,
    staleTime: 60_000,
    retry: false,
  });

  let body: ReactNode;
  if (detailQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="the linked member"
        reason={getApiErrorMessage(detailQ.error, NO_ANSWER)}
        onRetry={() => void detailQ.refetch()}
      />
    );
  } else if (!detailQ.data) {
    body = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={2}
        label="Loading the linked member"
      />
    );
  } else {
    const member = linkedMemberOf(detailQ.data);
    body = member ? (
      <KeyValueList
        parts={[
          {
            items: [
              {
                label: "Member",
                value: (
                  <ButtonLink variant="text" href={href}>
                    {member.name}
                  </ButtonLink>
                ),
              },
              {
                label: "User ID",
                value: member.id,
                mono: true,
                copy: { text: member.id, label: `Copy user ID ${member.id}` },
              },
            ],
          },
        ]}
      />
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
      <p className="text-ggc-caption text-ggc-ink-muted m-0">
        Opens the member profile.
      </p>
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
  if (!row) {
    return (
      <DetailPanel open={false} title="" onClose={onClose}>
        {null}
      </DetailPanel>
    );
  }
  const id = row._id;
  const name = accountName(row);
  const linked = row.hasLinkedGoGoCashUser === true;
  const href = accountPageHref(id);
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
      ? balances.map((line) => ({ label: line.currency, value: line.text }))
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
      status={<McbStatusPills row={row} />}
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
            {linked ? "Open member" : "Open account"}
          </ButtonLink>
        </div>
      }
    >
      <KeyValueList parts={[{ items: facts }]} />
      <KeyValueList title="Balance" parts={[{ items: balanceItems }]} />
      <DetailPanelSection title="Linked member">
        {linked ? (
          <LinkedMember mcbId={id} href={href} />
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
