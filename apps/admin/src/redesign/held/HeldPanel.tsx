"use client";

import type { HeldConversionRow } from "@/lib/api/moneyOperationsApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import {
  evidenceWords,
  partnerCheckLine,
  partnerStatusWords,
  payoutText,
  reasonWords,
  releaseLine,
  shopName,
} from "./heldModel";

type Props = {
  /** The row open in the panel; null keeps the panel closed. */
  row: HeldConversionRow | null;
  onClose: () => void;
};

/**
 * Board 1B's side panel (#4202): the kit's 440px roomy DetailPanel with the
 * facts in the board's order, the click proof and what the partner says. The
 * drawn parts the server does not send yet (the member's username per D3, the
 * order date, the click counts and the first link) are greyed with "Waiting on
 * the server", never hidden or invented. Release and Keep join it in slice 2.
 * Escape and the close button close it; focus goes back to the row's View.
 */
export default function HeldPanel({ row, onClose }: Props) {
  return (
    <DetailPanel
      open={row !== null}
      title={row ? `${shopName(row)} · ${payoutText(row)}` : ""}
      meta={
        row ? (
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`Held since ${formatDateTimeLine(row.held_since)}`}
          </span>
        ) : undefined
      }
      density="roomy"
      onClose={onClose}
      closeLabel="Close held conversion"
      recordId={row ? String(row.conversion_id) : undefined}
    >
      {row ? <HeldFacts row={row} /> : null}
    </DetailPanel>
  );
}

function HeldFacts({ row }: { row: HeldConversionRow }) {
  const id = String(row.conversion_id);
  const release = releaseLine(row);
  const partnerCheck = partnerCheckLine(row.flag_reason);
  return (
    <>
      <KeyValueList
        title="Details"
        parts={[
          {
            items: [
              {
                label: "Conversion ID",
                value: id,
                mono: true,
                copy: { text: id, label: `Copy conversion ID ${id}` },
              },
              { label: "Shop", value: shopName(row) },
              {
                label: "Member",
                value: row.member_ref || EMPTY_VALUE,
                mono: true,
              },
              { label: "Payout", value: payoutText(row) },
              { label: "Why held", value: reasonWords(row.flag_reason) },
            ],
          },
        ]}
      />
      <StateBlock variant="waiting">
        <KeyValueList
          parts={[
            {
              items: [
                { label: "Username", value: EMPTY_VALUE },
                { label: "Ordered", value: EMPTY_VALUE },
              ],
            },
          ]}
        />
      </StateBlock>
      <DetailPanelSection title="Click proof">
        <p className="text-ggc-body text-ggc-ink m-0">
          {evidenceWords(row.evidence)}
        </p>
        <StateBlock variant="waiting">
          <KeyValueList
            parts={[
              {
                items: [
                  { label: "Clicks on this shop", value: EMPTY_VALUE },
                  { label: "Other clicks", value: EMPTY_VALUE },
                  { label: "First link", value: EMPTY_VALUE },
                ],
              },
            ]}
          />
        </StateBlock>
      </DetailPanelSection>
      <KeyValueList
        title="What the partner says"
        parts={[
          {
            items: [
              {
                label: "Partner reported",
                value: partnerStatusWords(row.original_conversion_status),
              },
              {
                label: "If released",
                value: `${release.text}. ${release.sub}.`,
              },
            ],
          },
        ]}
      />
      {partnerCheck ? <Notice tone="rule">{partnerCheck}</Notice> : null}
    </>
  );
}
