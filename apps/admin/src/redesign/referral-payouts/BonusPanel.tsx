"use client";

import { useQuery } from "@tanstack/react-query";

import { getReferralReceipt } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  ReferralReceipt,
  ReferralReceiptLine,
} from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import { memberLinks } from "../member/memberLinks";
import { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import IdCopy from "../ui/IdCopy";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import {
  QUERY_ROOT,
  lineNote,
  percentList,
  rateWords,
  slotsWords,
} from "./referralPayoutsModel";

/** The row a View opened: enough to title the panel before its read answers. */
export type OpenBonus = {
  /** The row's own key, so the list marks it. */
  key: string;
  conversionId: string;
  inviterId: string;
  inviterName: string;
  friendId: string;
  friendName: string;
};

/** The receipt prints every amount in THB, as the classic receipt does. */
const THB = "THB";

const FOOTNOTE =
  "Bonuses are cut to 2 decimals, never rounded. The friend's own cashback is not touched; the bonus comes out of GoGoCash's fee.";

function nameOf(name: string, fallback: string): string {
  return name.trim() || fallback;
}

function idItem(label: string, id: string, copyLabel: string): KeyValueItem {
  return id
    ? { label, value: id, mono: true, copy: { text: id, label: copyLabel } }
    : { label, value: EMPTY_VALUE };
}

/** A 403: the server refused, and trying again cannot change its answer. */
function isRefusal(error: unknown): boolean {
  const status =
    (error as { response?: { status?: unknown } } | null)?.response?.status ??
    (error as { status?: unknown } | null)?.status;
  return status === 403;
}

const LINE_COLUMNS: readonly DataTableColumn<ReferralReceiptLine>[] = [
  {
    key: "purchase",
    header: "Purchase",
    width: "minmax(0, 1fr)",
    cell: (line) => (
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        {line.conversion_id ? (
          <IdCopy
            id={line.conversion_id}
            copyLabel={`Copy conversion ID ${line.conversion_id}`}
          />
        ) : (
          <span className="text-ggc-body text-ggc-ink-muted">
            {EMPTY_VALUE}
          </span>
        )}
        <span className="text-ggc-caption text-ggc-ink-faint">
          {lineNote(line)}
        </span>
      </span>
    ),
  },
  {
    key: "cashback",
    header: "Cashback",
    width: "96px",
    align: "end",
    cell: (line) => (
      <TextCell>
        {line.friend_received === null
          ? EMPTY_VALUE
          : formatMoney(line.friend_received, THB)}
      </TextCell>
    ),
  },
  {
    key: "bonus",
    header: "Bonus",
    width: "88px",
    align: "end",
    cell: (line) => <TextCell strong>{formatMoney(line.bonus, THB)}</TextCell>,
  },
];

function ReceiptBody({
  receipt,
  openedConversion,
  rate,
}: {
  receipt: ReferralReceipt;
  openedConversion: string;
  rate: number | null;
}) {
  const percents = receipt.lines.map((line) => line.percent);
  const { totals } = receipt;
  return (
    <>
      <KeyValueList
        title="Referral"
        labelWidth={170}
        parts={[
          {
            items: [
              {
                label: "Inviter",
                value: nameOf(receipt.inviter.name, "No username"),
              },
              idItem(
                "Inviter user ID",
                receipt.inviter.id,
                "Copy inviter user ID",
              ),
              {
                label: "Friend",
                value: nameOf(receipt.friend.name, "No username"),
              },
              idItem(
                "Friend user ID",
                receipt.friend.id,
                "Copy friend user ID",
              ),
              {
                label: "Friend joined",
                value: formatDateTimeLine(receipt.friend.createdAt),
              },
              { label: "Rate", value: rateWords(percents, rate) },
              {
                label: "This friend's purchases",
                value: slotsWords(totals.slots, receipt.maxConversions),
              },
            ],
          },
        ]}
      />
      {/* Drawn on board 1C; the receipt does not send these yet. */}
      <StateBlock variant="waiting">
        <KeyValueList
          labelWidth={170}
          parts={[
            {
              items: [
                { label: "Purchase window", value: EMPTY_VALUE },
                { label: "Brand and approval date", value: EMPTY_VALUE },
              ],
            },
          ]}
        />
      </StateBlock>
      <DetailPanelSection title="Purchases">
        {receipt.lines.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No bonus yet"
            text="The inviter earns from this friend's approved purchases."
          />
        ) : (
          <>
            <DataTable
              title="Purchases"
              columns={LINE_COLUMNS}
              rows={receipt.lines}
              rowKey={(line) => line.conversion_id}
              selectedKey={openedConversion || null}
              minWidth={360}
              density="compact"
            />
            <KeyValueList
              labelWidth={170}
              parts={[
                {
                  items: [
                    {
                      label: `Friend's cashback, ${totals.conversions} ${
                        totals.conversions === 1 ? "purchase" : "purchases"
                      }`,
                      value: formatMoney(totals.friendReceived, THB),
                    },
                    { label: "Rate", value: percentList(percents) },
                    {
                      label: "Paid to the inviter",
                      value: formatMoney(totals.earned, THB),
                    },
                  ],
                },
              ]}
            />
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              The sums count paid bonuses, a bonus taken back included.
            </p>
          </>
        )}
      </DetailPanelSection>
      <p className="text-ggc-caption text-ggc-ink-muted m-0">{FOOTNOTE}</p>
    </>
  );
}

/**
 * Board 1C: one friend's bonuses in the 440px side panel, from
 * GET /admin/referrals/:friendId/receipt (viewer). Read only.
 */
export default function BonusPanel({
  bonus,
  rate,
  onClose,
}: {
  bonus: OpenBonus | null;
  /** The live rate, shown before the friend has any bonus. */
  rate: number | null;
  onClose: () => void;
}) {
  const friendId = bonus?.friendId ?? "";
  const receiptQ = useQuery({
    queryKey: [...QUERY_ROOT, "receipt", friendId],
    queryFn: () => getReferralReceipt(friendId),
    enabled: friendId !== "",
    retry: false,
  });

  let body = null;
  if (bonus) {
    if (receiptQ.isError) {
      const words = getApiErrorMessage(
        receiptQ.error,
        "The server did not answer.",
      );
      body = isRefusal(receiptQ.error) ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">{words}</p>
      ) : (
        <StateBlock
          variant="error"
          what="this friend's bonuses"
          reason={words}
          onRetry={() => void receiptQ.refetch()}
        />
      );
    } else if (!receiptQ.data) {
      body = (
        <StateBlock
          variant="loading"
          shape="lines"
          count={6}
          label="Loading this friend's bonuses"
        />
      );
    } else {
      body = (
        <ReceiptBody
          receipt={receiptQ.data}
          openedConversion={bonus.conversionId}
          rate={rate}
        />
      );
    }
  }

  const links = bonus ? (
    <div className="flex flex-wrap gap-2">
      {bonus.inviterId ? (
        <ButtonLink
          variant="secondary"
          icon="user"
          href={memberLinks(bonus.inviterId, null, false).hub}
        >
          Open inviter
        </ButtonLink>
      ) : null}
      {bonus.friendId ? (
        <ButtonLink
          variant="secondary"
          icon="user"
          href={memberLinks(bonus.friendId, null, false).hub}
        >
          Open friend
        </ButtonLink>
      ) : null}
      {bonus.conversionId ? (
        <ButtonLink
          variant="secondary"
          icon="receipt"
          href={`/conversion?key=conversion_id&search=${encodeURIComponent(
            bonus.conversionId,
          )}`}
        >
          Open conversion
        </ButtonLink>
      ) : null}
    </div>
  ) : null;

  return (
    <DetailPanel
      open={bonus !== null}
      title={`Bonus for ${nameOf(bonus?.friendName ?? "", "this friend")}'s purchases`}
      meta={
        bonus ? (
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`Invited by ${nameOf(bonus.inviterName, "a member with no username")}`}
          </span>
        ) : null
      }
      density="roomy"
      closeLabel="Close bonus"
      recordId={bonus?.key}
      onClose={onClose}
      footer={links}
    >
      {body}
    </DetailPanel>
  );
}
