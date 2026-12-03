"use client";

import { countryLabel } from "@/components/brand/brandPageDisplay";
import Link from "next/link";

import type { UnclaimedRow } from "@/lib/api/moneyOperationsApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import AttachMember, { type AttachBody } from "./AttachMember";
import {
  blockWords,
  claimHref,
  isAnotherProgramme,
  moneyText,
  partnerWords,
  shopName,
} from "./unclaimedModel";

type Props = {
  /** The row open in the panel; null keeps the panel closed. */
  row: UnclaimedRow | null;
  onClose: () => void;
  /** Attach member is offered on this row (`attachOffered`). */
  attachOn: boolean;
  /** Why Attach member is not offered, when it is not and the admin may attach. */
  attachOffWords: string | null;
  onAttached: (id: string, words: string) => void;
  onProblem: (id: string, words: string, inPanel: boolean) => void;
  onUnknown: (
    id: string,
    words: string,
    inPanel: boolean,
    body: AttachBody | null,
  ) => void;
  onListChanged: () => Promise<void>;
  /** The open order's attach that got no clear answer, if any. */
  pending: AttachBody | null;
  /** Where focus goes when a re-read drops the open row and its button. */
  returnFocus: () => HTMLElement | null;
};

/**
 * The side panel for one unclaimed order: its facts, the members' claims
 * that name its order numbers, and Attach member for an admin who may. Escape
 * and the close button close it; focus goes back to the row's button.
 */
export default function UnclaimedPanel({
  row,
  onClose,
  attachOn,
  attachOffWords,
  onAttached,
  onProblem,
  onUnknown,
  onListChanged,
  pending,
  returnFocus,
}: Props) {
  return (
    <DetailPanel
      open={row !== null}
      title={
        row ? `${shopName(row)} · ${moneyText(row.payout, row.currency)}` : ""
      }
      meta={
        row?.held_since ? (
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`Held since ${formatDateTimeLine(row.held_since)}`}
          </span>
        ) : undefined
      }
      density="roomy"
      onClose={onClose}
      closeLabel="Close unclaimed order"
      recordId={row?.conversion_id}
      returnFocus={returnFocus}
    >
      {row ? (
        <>
          <OrderFacts row={row} />
          <ClaimsSection row={row} />
          {attachOn ? (
            // Keyed by row: another row starts a new attach, never one that
            // carries the last row's member, reason, lock or request.
            <AttachMember
              key={row.conversion_id}
              row={row}
              onAttached={(words) => onAttached(row.conversion_id, words)}
              onProblem={(words, inPanel) =>
                onProblem(row.conversion_id, words, inPanel)
              }
              onUnknown={(words, inPanel, body) =>
                onUnknown(row.conversion_id, words, inPanel, body)
              }
              onListChanged={onListChanged}
              pending={pending}
            />
          ) : attachOffWords ? (
            <DetailPanelSection title="Attach a member">
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                {attachOffWords}
              </p>
            </DetailPanelSection>
          ) : null}
        </>
      ) : null}
    </DetailPanel>
  );
}

function OrderFacts({ row }: { row: UnclaimedRow }) {
  return (
    <KeyValueList
      title="Details"
      parts={[
        {
          items: [
            {
              label: "Conversion ID",
              value: row.conversion_id,
              mono: true,
              copy: {
                text: row.conversion_id,
                label: `Copy conversion ID ${row.conversion_id}`,
              },
            },
            { label: "Shop", value: shopName(row) },
            {
              label: "Country",
              value: row.market ? countryLabel(row.market) : EMPTY_VALUE,
            },
            { label: "Status", value: partnerWords(row.partner_status) },
            { label: "Payout", value: moneyText(row.payout, row.currency) },
            {
              label: "Sale amount",
              value: moneyText(row.sale_amount, row.currency),
            },
            {
              label: "Ordered",
              value: row.ordered_at
                ? formatDateTimeLine(row.ordered_at)
                : EMPTY_VALUE,
            },
            {
              label: "Order numbers",
              value:
                row.order_numbers.length > 0
                  ? row.order_numbers.join(" · ")
                  : EMPTY_VALUE,
              mono: row.order_numbers.length > 0,
            },
          ],
        },
      ]}
    />
  );
}

function ClaimsSection({ row }: { row: UnclaimedRow }) {
  return (
    <DetailPanelSection title="Claims">
      {row.claims.length === 0 ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          No missing-order claim names this order.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {row.claims.map((ref) => (
            <li key={ref.claim_id} className="text-ggc-body text-ggc-ink">
              <Link
                href={claimHref(ref)}
                className="text-ggc-accent underline-offset-2 hover:underline"
              >
                {`Claim by …${ref.user_id.slice(-6)}`}
              </Link>
              <span className="text-ggc-ink-muted">
                {` · order ${ref.order_number}`}
                {isAnotherProgramme(ref, row) ? " · another programme" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {row.attach_block ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {`Cannot attach: ${blockWords(row.attach_block)}.`}
        </p>
      ) : null}
    </DetailPanelSection>
  );
}
