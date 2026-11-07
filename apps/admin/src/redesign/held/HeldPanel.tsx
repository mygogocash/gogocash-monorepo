"use client";

import type {
  HeldConversionPreview,
  HeldConversionRow,
} from "@/lib/api/moneyOperationsApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import {
  CLICK_PROOF_LABELS,
  MEMBER_NOT_READABLE,
  NO_MEMBER,
  clickProofItems,
  clickProofNotes,
  evidenceWords,
  orderedFact,
  partnerCheckLine,
  partnerStatusWords,
  payoutText,
  reasonWords,
  releaseLine,
  shopName,
} from "./heldModel";
import HeldDecision, { useHeldPreview } from "./HeldDecision";
import type { UnknownDecision } from "./heldModel";

type Props = {
  /** The row open in the panel; null keeps the panel closed. */
  row: HeldConversionRow | null;
  onClose: () => void;
  /**
   * Shows Release and Keep on an open hold. The page sets it for a head-office
   * admin at the API's approver floor (canDecideHeld); a viewer never gets it.
   */
  canDecide?: boolean;
  /** A decision went through: the page shows the words and closes this row's panel. */
  onDecided?: (id: string, message: string) => void;
  /**
   * The server answered that a decision did not go through: the page shows
   * the words once no open panel shows them (#5218).
   */
  onProblem?: (id: string, words: string, inPanel: boolean) => void;
  /**
   * No clear answer came to a decision on row `id` (#5218): the page keeps
   * the "may have been saved" line until it is settled.
   */
  onUnknown?: (
    id: string,
    words: string,
    inPanel: boolean,
    sent: UnknownDecision,
  ) => void;
  /** A decider's preview of row `id` loaded (#5218 r2). */
  onPreviewed?: (id: string, summary: HeldConversionPreview) => void;
  /**
   * The server answered a decide: the page re-reads its list and the classic
   * panel's.
   */
  onListChanged?: () => void;
};

/**
 * Board 1B's side panel (#4202): the kit's 440px roomy DetailPanel with the
 * facts in the board's order, the click proof and what the partner says. The
 * member (D3: the kit's MemberCell), the order date and the click proof come
 * from the server's review facts (#5185). A part whose key the server did not
 * send (an API before #5370) is greyed with "Waiting on the server", never
 * hidden or invented; a null it sent has words. Under the click proof, notes
 * say what its lines cannot (`clickProofNotes`). Release and Keep
 * (HeldDecision) show only for an admin who may decide (`canDecide`) on an
 * open hold; their facts then come from the decision's preview once it loads
 * (#5218). Escape and the close button close it; focus goes back to the row's
 * View or Review.
 */
export default function HeldPanel({
  row,
  onClose,
  canDecide = false,
  onDecided = () => {},
  onProblem = () => {},
  onUnknown = () => {},
  onPreviewed = () => {},
  onListChanged = () => {},
}: Props) {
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
      {row ? (
        canDecide && row.open_hold ? (
          // Keyed by row: switching rows starts a new decision, never one
          // that carries the last row's reason, lock or request (#5218).
          <DecidingFacts
            key={String(row.conversion_id)}
            row={row}
            onDecided={onDecided}
            onProblem={onProblem}
            onUnknown={onUnknown}
            onPreviewed={onPreviewed}
            onListChanged={onListChanged}
          />
        ) : (
          <HeldFacts row={row} />
        )
      ) : null}
    </DetailPanel>
  );
}

/**
 * A decider's panel: the facts and the cards read one preview, so the click
 * proof the tick confirms is the proof the decision acts on (#5218). Until it
 * loads, the facts are the list row's.
 */
function DecidingFacts({
  row,
  onDecided,
  onProblem,
  onUnknown,
  onPreviewed,
  onListChanged,
}: {
  row: HeldConversionRow;
  onDecided: (id: string, message: string) => void;
  onProblem: (id: string, words: string, inPanel: boolean) => void;
  onUnknown: (
    id: string,
    words: string,
    inPanel: boolean,
    sent: UnknownDecision,
  ) => void;
  onPreviewed: (id: string, summary: HeldConversionPreview) => void;
  onListChanged: () => void;
}) {
  const id = String(row.conversion_id);
  const preview = useHeldPreview(id);
  return (
    <>
      <HeldFacts row={preview.data?.summary ?? row} />
      <HeldDecision
        row={row}
        onDecided={(message) => onDecided(id, message)}
        onProblem={(words, inPanel) => onProblem(id, words, inPanel)}
        onUnknown={(words, inPanel, sent) =>
          onUnknown(id, words, inPanel, sent)
        }
        onPreviewed={(summary) => onPreviewed(id, summary)}
        onListChanged={onListChanged}
      />
    </>
  );
}

function HeldFacts({ row }: { row: HeldConversionRow }) {
  const id = String(row.conversion_id);
  const release = releaseLine(row);
  const partnerCheck = partnerCheckLine(row.flag_reason);
  // #5185: grey only a part whose key the server did not send.
  const waiting: KeyValueItem[] = [];
  if (row.user_id === undefined) {
    waiting.push({ label: "Username", value: EMPTY_VALUE });
  }
  if (row.ordered_at === undefined) {
    waiting.push({ label: "Ordered", value: EMPTY_VALUE });
  }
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
              memberItem(row),
              { label: "Payout", value: payoutText(row) },
              { label: "Why held", value: reasonWords(row.flag_reason) },
              ...(row.ordered_at === undefined ? [] : [orderedItem(row)]),
            ],
          },
        ]}
      />
      {waiting.length > 0 ? (
        <StateBlock variant="waiting">
          <KeyValueList parts={[{ items: waiting }]} />
        </StateBlock>
      ) : null}
      <DetailPanelSection title="Click proof">
        <p className="text-ggc-body text-ggc-ink m-0">
          {evidenceWords(row.evidence)}
        </p>
        {row.click_proof === undefined ? (
          <StateBlock variant="waiting">
            <KeyValueList
              parts={[
                {
                  items: CLICK_PROOF_LABELS.map((label) => ({
                    label,
                    value: EMPTY_VALUE,
                  })),
                },
              ]}
            />
          </StateBlock>
        ) : (
          <>
            <KeyValueList
              parts={[
                {
                  items: clickProofItems(
                    row.click_proof,
                    row.source,
                    row.user_id,
                  ),
                },
              ]}
            />
            {clickProofNotes(row).map((note) => (
              <p key={note} className="text-ggc-body text-ggc-ink-muted m-0">
                {note}
              </p>
            ))}
          </>
        )}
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
      {row.kept ? (
        <KeyValueList
          title="Decision so far"
          parts={[
            {
              items: [
                keptValue("Kept by", row.kept.by),
                { label: "Kept on", value: formatDateTimeLine(row.kept.at) },
                // #5218 round 3: the note the row is kept on now, and who
                // changed it last, once a second Keep changed it.
                keptValue(
                  row.kept.note_updated ? "Note" : "Their reason",
                  row.kept.note,
                ),
                ...(row.kept.note_updated
                  ? [
                      {
                        label: "Note changed",
                        value: `${row.kept.note_updated.by?.trim() || "an admin"} · ${formatDateTimeLine(row.kept.note_updated.at)}`,
                      },
                    ]
                  : []),
              ],
            },
          ]}
        />
      ) : null}
    </>
  );
}

/**
 * Board 1B's Member fact (D3, #4348). With the review facts (#5185): the
 * kit's MemberCell, the username over the full user ID, or the ID alone with
 * "Copy user ID"; a row that names no member says so, and a row whose member
 * ID the server could not read, though it counted that ID's clicks, says
 * that. Without them (an API before #5370): the masked reference, as the
 * classic panel shows it.
 */
function memberItem(row: HeldConversionRow): KeyValueItem {
  if (row.user_id === undefined) {
    return {
      label: "Member",
      value: row.member_ref || EMPTY_VALUE,
      mono: true,
    };
  }
  if (!row.user_id) {
    // L2: the server counted links for an ID it could not read as a member.
    const words = row.click_proof ? MEMBER_NOT_READABLE : NO_MEMBER;
    return { label: "Member", value: words, tone: "muted" };
  }
  return {
    label: "Member",
    value: <MemberCell name={row.memberName?.displayName} id={row.user_id} />,
  };
}

/** Board 1B's Ordered fact (#5185), with the note under an Involve time. */
function orderedItem(row: HeldConversionRow): KeyValueItem {
  const fact = orderedFact(row.ordered_at, row.source);
  if (fact.muted) return { label: "Ordered", value: fact.text, tone: "muted" };
  if (!fact.note) return { label: "Ordered", value: fact.text };
  return {
    label: "Ordered",
    value: (
      <span className="flex flex-col gap-0.5">
        <span>{fact.text}</span>
        <span className="text-ggc-caption text-ggc-ink-muted">{fact.note}</span>
      </span>
    ),
  };
}

/** A kept-row fact the server may leave empty: "Not recorded", in muted ink. */
function keptValue(label: string, value: string | null): KeyValueItem {
  const text = value?.trim();
  return text
    ? { label, value: text }
    : { label, value: "Not recorded", tone: "muted" };
}
