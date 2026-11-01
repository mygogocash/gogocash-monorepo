"use client";

import { conversionDisplayName } from "@/lib/offerDisplay";

import { memberLinks } from "../member/memberLinks";
import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import IdCopy from "../ui/IdCopy";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StatusPill from "../ui/StatusPill";
import {
  conversionCategory,
  conversionCountry,
  conversionCurrency,
  conversionMemberId,
  conversionMemberName,
  conversionMoney,
  conversionOrderIds,
  conversionPartner,
  conversionStatusPill,
  WAITING_ON_SERVER,
  type ConversionRow,
} from "./conversionListModel";

/** The status in words, as the list and the panel both show it. */
export function ConversionStatus({ row }: { row: ConversionRow }) {
  const pill = conversionStatusPill(row);
  return pill.kind === "named" ? (
    <StatusPill status={pill.status} />
  ) : (
    <StatusPill label={pill.label} tone={pill.tone} />
  );
}

/** "Read again from the partner", for an admin the API lets do it. */
export type ReadAgain = {
  onRun: () => void;
  /** A re-read is running (for this conversion or another): one at a time. */
  pending: boolean;
  /** The server's words when the last try on this conversion failed. */
  error: string | null;
  /**
   * The re-read worked but this conversion could not be read back, so what
   * the panel shows may be older than what the partner sends now.
   */
  stale: string | null;
};

/** A date the list route does not send yet waits on the server, never a dash. */
function serverDate(
  label: string,
  value: ConversionRow["createdAt"],
): KeyValueItem {
  return value === undefined || value === null
    ? { label, value: WAITING_ON_SERVER, tone: "muted" }
    : { label, value: formatDateTimeLine(value) };
}

type Props = {
  row: ConversionRow | null;
  onClose: () => void;
  /** Null hides the button: a viewer or support admin is refused by the API. */
  readAgain: ReadAgain | null;
};

/**
 * Board 1B, One opened: the side panel (440px) for one conversion. Facts,
 * dates, the partner's order IDs and the money, read only. No control here
 * sets a status: the status is whatever the partner reports.
 */
export default function ConversionPanel({ row, onClose, readAgain }: Props) {
  if (!row) {
    return (
      <DetailPanel open={false} title="" onClose={onClose}>
        {null}
      </DetailPanel>
    );
  }
  const id = String(row.conversion_id);
  const currency = conversionCurrency(row);
  const memberId = conversionMemberId(row);
  const memberName = conversionMemberName(row);
  const partner = conversionPartner(row) ?? "Partner waiting on the server";
  const country = conversionCountry(row) ?? EMPTY_VALUE;

  const member: KeyValueItem[] = [];
  if (memberName) member.push({ label: "Name", value: memberName });
  member.push(
    memberId
      ? {
          label: "User ID",
          value: memberId,
          mono: true,
          copy: { text: memberId, label: `Copy user ID ${memberId}` },
        }
      : { label: "User ID", value: EMPTY_VALUE, tone: "muted" },
  );

  const cashback = conversionMoney(row.payoutNew, currency);
  const category = conversionCategory(row);
  const fromPartner: KeyValueItem[] = [
    ...conversionOrderIds(row).map((order) => ({
      label: order.label,
      value: order.value,
      mono: true,
      copy: { text: order.value, label: `Copy ${order.label} ${order.value}` },
    })),
    category
      ? { label: "Category", value: category }
      : { label: "Category", value: EMPTY_VALUE, tone: "muted" as const },
  ];

  return (
    <DetailPanel
      open
      density="roomy"
      title={conversionDisplayName(row)}
      status={<ConversionStatus row={row} />}
      meta={
        <span className="flex flex-col items-start gap-1">
          <IdCopy id={id} copyLabel={`Copy conversion ID ${id}`} />
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`${partner} · ${country}`}
          </span>
        </span>
      }
      onClose={onClose}
      closeLabel="Close conversion"
      recordId={id}
      footer={
        <>
          {readAgain?.error ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {`Could not read it again. ${readAgain.error}`}
            </p>
          ) : null}
          {readAgain?.stale ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {`Read again, but the latest could not be loaded, so this may be out of date. ${readAgain.stale}`}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {readAgain ? (
              <Button
                variant="secondary"
                icon="refresh"
                onClick={readAgain.onRun}
                disabled={readAgain.pending}
              >
                Read again from the partner
              </Button>
            ) : null}
            {memberId ? (
              <ButtonLink
                variant="secondary"
                icon="user"
                href={memberLinks(memberId, null, false).hub}
              >
                Open member
              </ButtonLink>
            ) : null}
          </div>
        </>
      }
    >
      <KeyValueList title="Member" parts={[{ items: member }]} />
      <KeyValueList
        title="Dates"
        parts={[
          {
            items: [
              {
                label: "Ordered",
                value: formatDateTimeLine(row.datetime_conversion),
              },
              serverDate("Created here", row.createdAt),
              serverDate("Last update", row.updatedAt),
            ],
          },
        ]}
      />
      <KeyValueList title="From the partner" parts={[{ items: fromPartner }]} />
      <section className="flex min-w-0 flex-col gap-2">
        <KeyValueList
          title="Money"
          parts={[
            {
              items: [
                {
                  label: "Sale amount",
                  value: conversionMoney(row.sale_amount, currency),
                },
                {
                  label: "Commission",
                  value: conversionMoney(row.payout, currency),
                },
                {
                  label: "Member's cashback",
                  value: cashback,
                  tone: cashback === EMPTY_VALUE ? "muted" : "accent",
                },
              ],
            },
          ]}
        />
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Commission is what the partner pays GoGoCash. Member&apos;s cashback
          is what the member&apos;s wallet gets for this order.
        </p>
      </section>
      <Notice tone="rule">
        No admin sets a status by hand. The status is what the partner reports;
        read it again to fetch the latest.
      </Notice>
    </DetailPanel>
  );
}
