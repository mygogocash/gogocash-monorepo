"use client";

import type { ReactNode } from "react";

import { formatPhoneDisplay } from "@/utils/helper";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  accountBalanceLines,
  accountName,
  accountStatus,
  accountSubtitle,
  type McbRow,
} from "./myCashbackUsersModel";

/** The status in words, as the list and the panel both show it. */
export function McbStatusPill({ row }: { row: McbRow }) {
  const status = accountStatus(row);
  return <StatusPill label={status.label} tone={status.tone} />;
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

type Props = {
  row: McbRow | null;
  onClose: () => void;
  /** Footer "Copy MyCashback ID": the page copies it and says so. */
  onCopyId: (id: string) => void;
};

/**
 * Board 1B, One account opened: the 440px side panel for one MyCashback
 * account. Read only: its facts, the balance per currency, the linked member
 * and the withdrawals. What the list read does not carry (what can be
 * withdrawn in GoGoCash, which member links to it, its withdrawals) waits on
 * the server.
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
    { label: "Status", value: <McbStatusPill row={row} /> },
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
      status={<McbStatusPill row={row} />}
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
          {linked ? (
            <Waiting name="Open member">
              <Button variant="secondary" icon="user" disabled>
                Open member
              </Button>
            </Waiting>
          ) : null}
        </div>
      }
    >
      <KeyValueList parts={[{ items: facts }]} />
      <KeyValueList title="Balance" parts={[{ items: balanceItems }]} />
      <DetailPanelSection title="Linked member">
        {linked ? (
          <>
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              Opens the member profile.
            </p>
            <Waiting name="Linked member">
              <KeyValueList
                parts={[
                  {
                    items: [
                      { label: "Member", value: EMPTY_VALUE },
                      { label: "User ID", value: EMPTY_VALUE },
                    ],
                  },
                ]}
              />
            </Waiting>
          </>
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
