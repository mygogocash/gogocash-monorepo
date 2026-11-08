"use client";

import { useQuery } from "@tanstack/react-query";

import {
  getReferralPayouts,
  getReferralReceipt,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  ReferralPayoutRow,
  ReferralReceipt,
  ReferralReceiptLine,
} from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { memberLinks } from "../member/memberLinks";
import { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import IdCopy from "../ui/IdCopy";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import { memberWords } from "../ui/memberWords";
import { isRefusal, refusalWords } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import {
  QUERY_ROOT,
  THB,
  lineNote,
  money,
  panelMoney,
  percentList,
  rateWords,
  reasonWords,
  slotsNote,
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
  /** Set when a Not paid row was opened: the bonus owed, and why it was not paid. */
  owed?: { amount: number | null; reason: string };
};

/** One purchase on the receipt, with its currency from the friend's ledger ("" unknown). */
type PricedLine = ReferralReceiptLine & { code: string };

const FOOTNOTE =
  "Bonuses are cut to 2 decimals, never rounded. The friend's own cashback is not touched; the bonus comes out of GoGoCash's fee.";

/**
 * The ledger's own ceiling per read. A friend holds a handful of bonuses; the
 * search also matches the bonuses they earned as an inviter, so a heavy
 * inviter can push their own purchases past it. A purchase with no row then
 * reads "currency unknown", and the sums are not added up: never a guess.
 */
const FRIEND_LEDGER_LIMIT = 1000;

const NO_FRIEND_ID =
  "This bonus has no friend User ID on record, so the friend's bonuses cannot be read.";

/**
 * A member's username line (D3, #3667). None when the account has no
 * username: the user ID line under it then stands alone, never a placeholder.
 */
function nameItems(label: string, name: string): KeyValueItem[] {
  const shown = name.trim();
  return shown ? [{ label, value: shown }] : [];
}

function idItem(label: string, id: string, copyLabel: string): KeyValueItem {
  return id
    ? { label, value: id, mono: true, copy: { text: id, label: copyLabel } }
    : { label, value: EMPTY_VALUE };
}

/**
 * One purchase's cashback and bonus, each in the purchase's own code. The
 * engine credits a bonus in the friend's conversion currency, the one the
 * cashback was paid in. A purchase whose currency cannot be read prints its
 * amounts with no code, and says so under its conversion ID.
 */
const LINE_COLUMNS: readonly DataTableColumn<PricedLine>[] = [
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
          {line.code ? lineNote(line) : `${lineNote(line)} · currency unknown`}
        </span>
      </span>
    ),
  },
  {
    key: "cashback",
    header: "Cashback",
    width: "96px",
    type: "money",
    cell: (line) => (
      <TextCell>{money(line.friend_received, line.code)}</TextCell>
    ),
  },
  {
    key: "bonus",
    header: "Bonus",
    width: "88px",
    type: "money",
    cell: (line) => <TextCell strong>{money(line.bonus, line.code)}</TextCell>,
  },
];

/** Board 1B's row in the panel: the bonus owed, in THB, and why it was not paid. */
function OwedBlock({
  owed,
}: {
  owed: { amount: number | null; reason: string };
}) {
  const why = reasonWords(owed.reason);
  return (
    <KeyValueList
      title="Not paid"
      labelWidth={170}
      parts={[
        {
          items: [
            {
              label: "Bonus owed",
              value:
                owed.amount === null
                  ? "Could not be valued"
                  : money(owed.amount, THB),
              tone: owed.amount === null ? "muted" : undefined,
            },
            {
              label: "Why not paid",
              value: (
                <span className="flex flex-col gap-0.5">
                  <span>{why.label}</span>
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    {why.detail}
                  </span>
                </span>
              ),
            },
          ],
        },
      ]}
    />
  );
}

function ReceiptBody({
  receipt,
  ledger,
  friendId,
  openedConversion,
  rate,
  owed,
}: {
  receipt: ReferralReceipt;
  /** The friend's own ledger rows, for each purchase's currency; null when that read failed. */
  ledger: readonly ReferralPayoutRow[] | null;
  /** The User ID the ledger was searched by. */
  friendId: string;
  openedConversion: string;
  rate: number | null;
  owed: boolean;
}) {
  const percents = receipt.lines.map((line) => line.percent);
  const { totals } = receipt;
  const { codes, sumsCode, note } = panelMoney(receipt.lines, ledger, friendId);
  const lines: PricedLine[] = receipt.lines.map((line, index) => ({
    ...line,
    code: codes[index],
  }));
  const sums: KeyValueItem[] = [
    {
      label: `Friend's cashback, ${totals.conversions} ${
        totals.conversions === 1 ? "purchase" : "purchases"
      }`,
      value:
        sumsCode === null
          ? EMPTY_VALUE
          : money(totals.friendReceived, sumsCode),
    },
    { label: "Rate", value: percentList(percents) },
    {
      label: "Paid to the inviter",
      value: sumsCode === null ? EMPTY_VALUE : money(totals.earned, sumsCode),
    },
  ];
  const limitNote = slotsNote(receipt.maxConversions);
  return (
    <>
      <KeyValueList
        title="Referral"
        labelWidth={170}
        parts={[
          {
            items: [
              ...nameItems("Inviter", receipt.inviter.name),
              idItem(
                "Inviter user ID",
                receipt.inviter.id,
                "Copy inviter user ID",
              ),
              ...nameItems("Friend", receipt.friend.name),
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
                value: limitNote ? (
                  <span className="flex flex-col gap-0.5">
                    <span>
                      {slotsWords(totals.slots, receipt.maxConversions)}
                    </span>
                    <span className="text-ggc-caption text-ggc-ink-muted">
                      {limitNote}
                    </span>
                  </span>
                ) : (
                  slotsWords(totals.slots, receipt.maxConversions)
                ),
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
          owed ? (
            <StateBlock
              variant="empty"
              title="No bonus paid yet"
              text="The bonus above is owed: the nightly payout could not send it."
            />
          ) : (
            <StateBlock
              variant="empty"
              title="No bonus yet"
              text="The inviter earns from this friend's approved purchases."
            />
          )
        ) : (
          <>
            {note ? (
              <p className="text-ggc-caption text-ggc-ink-muted m-0">{note}</p>
            ) : null}
            <DataTable
              title="Purchases"
              columns={LINE_COLUMNS}
              rows={lines}
              rowKey={(line) => line.conversion_id}
              selectedKey={openedConversion || null}
              minWidth={360}
              density="compact"
            />
            {sumsCode === null ? (
              // R102: amounts in more than one currency, or in one that cannot
              // be read, are never added up.
              <StateBlock variant="waiting">
                <KeyValueList labelWidth={170} parts={[{ items: sums }]} />
              </StateBlock>
            ) : (
              <>
                <KeyValueList labelWidth={170} parts={[{ items: sums }]} />
                <p className="text-ggc-caption text-ggc-ink-muted m-0">
                  The sums count paid bonuses, a bonus taken back included.
                </p>
              </>
            )}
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
  // R102: the receipt sends no currency per purchase, so each purchase takes
  // the currency of the friend's own ledger row: every period and state, the
  // friend's User ID as the search (viewer, Thailand only, like the receipt).
  const ledgerQ = useQuery({
    queryKey: [...QUERY_ROOT, "friend-ledger", friendId],
    queryFn: () =>
      getReferralPayouts({
        page: 1,
        limit: FRIEND_LEDGER_LIMIT,
        search: friendId,
      }),
    enabled: friendId !== "",
    retry: false,
  });

  let body = null;
  if (bonus) {
    let receipt;
    if (!friendId) {
      // No friend to read: say so, never a loading block that never ends.
      receipt = (
        <p className="text-ggc-body text-ggc-ink-muted m-0">{NO_FRIEND_ID}</p>
      );
    } else if (receiptQ.isError) {
      receipt = isRefusal(receiptQ.error) ? (
        // A 403 with no words reads the plain no-permission line (#5363).
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {refusalWords(receiptQ.error)}
        </p>
      ) : (
        <StateBlock
          variant="error"
          what="this friend's bonuses"
          reason={getApiErrorMessage(
            receiptQ.error,
            "The server did not answer.",
          )}
          onRetry={() => void receiptQ.refetch()}
        />
      );
    } else if (!receiptQ.data || ledgerQ.isPending) {
      receipt = (
        <StateBlock
          variant="loading"
          shape="lines"
          count={6}
          label="Loading this friend's bonuses"
        />
      );
    } else {
      receipt = (
        <ReceiptBody
          receipt={receiptQ.data}
          // A failed currency read never fails the receipt: its amounts
          // carry no code and are not added up.
          ledger={ledgerQ.isError ? null : ledgerQ.data.data}
          friendId={friendId}
          openedConversion={bonus.conversionId}
          rate={rate}
          owed={bonus.owed !== undefined}
        />
      );
    }
    body = (
      <>
        {bonus.owed ? <OwedBlock owed={bonus.owed} /> : null}
        {receipt}
      </>
    );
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
      // D3 (#3667): the username, else the user ID, never a placeholder.
      title={`Bonus for ${memberWords(bonus?.friendName, bonus?.friendId)}'s purchases`}
      meta={
        bonus ? (
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`Invited by ${memberWords(bonus.inviterName, bonus.inviterId)}`}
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
