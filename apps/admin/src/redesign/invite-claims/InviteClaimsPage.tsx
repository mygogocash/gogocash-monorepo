"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getReferralClaims } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ReferralClaim } from "@/types/adminModules";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import { isRefusal } from "../ui/refusal";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames from "../ui/SummaryFrames";
import {
  clearMissed,
  sendListRead,
  useAnswers,
  useHeldClaims,
} from "./claimHolds";
import ClaimReviewPanel, {
  AgePill,
  AlertLine,
  MemberName,
  type ClaimWords,
} from "./ClaimReviewPanel";
import {
  APPROVED_DONE,
  CLAIMS_QUERY_ROOT,
  DECISION_UNKNOWN,
  DECISION_UNKNOWN_AWAY,
  EMPTY_TAB,
  LIST_LINE,
  REJECTED_DONE,
  canDecideClaims,
  claimAge,
  claimCardTitle,
  claimFrames,
  inviterWord,
  isClaimTab,
  isWaiting,
  leftListWords,
  namedBy,
  type ClaimAnswer,
  type ClaimTab,
} from "./inviteClaimsModel";
import { useAddressView } from "../ui/useAddressView";
import {
  inviteClaimCorrection,
  invitePagePatch,
  inviteSizePatch,
  inviteTabPatch,
  parseInvitePageSize,
  parseInviteTab,
} from "./inviteClaimAddress";

const SUBTITLE =
  "Members who say a friend they invited was not counted. Approving sets the inviter on the friend's account, so the inviter earns from the friend's next approved purchases only.";

/**
 * How long the kept lines' region stays empty after the page mounts: a
 * screen reader reads a polite region's words only when they change after the
 * region is on the page.
 */
const KEPT_LINES_DELAY_MS = 100;

/** The kept settled lines' region, named for a screen reader. */
const KEPT_LINES_LABEL = "Answers that came while you were away";

/** The region a settled answer's line goes into while the page shows. */
const ANSWERS_LABEL = "Answers to your decisions";

/** The region the line about a read that closed the open panel goes into. */
const LEFT_LABEL = "Changes to the open claim";

/** The page's line about a decision: settled (green) or refused or failed (red words). */
type Said = {
  /** The claim answered. */
  id: string;
  text: string;
  refused: boolean;
  /**
   * Decided as the answer lands. On: the line takes focus and is read by that
   * alone, so a settled line stays out of the polite region (in it, a screen
   * reader could read it twice). Off: focus stays where it is, and the region
   * reads a settled line.
   */
  focus: boolean;
  n: number;
};

/** The line that says a list read closed the open panel. */
type Left = {
  text: string;
  /** Decided as the panel closes, as for {@link Said}. */
  focus: boolean;
  n: number;
};

/**
 * Marks the page's own answer lines, the ones it moves focus to. Focus on one
 * is where the page put it, not where the admin moved it, and the next answer
 * may replace that line in the same update (#5226 review round 2).
 */
const ANSWER_LINE = { "data-answer-line": "" } as const;

/**
 * Marks the box around this page's own claim panel. Focus in it leaves with
 * the panel; focus in any other dialog, such as the frame's Admin menu
 * drawer, is focus the admin moved (#5226 review round 3).
 */
const CLAIM_PANEL = { "data-claim-panel": "" } as const;

/**
 * Whether the page has lost focus: it is on nothing, on the page body (where
 * a control the last update removed leaves it), or on a control that update
 * turned off, such as the pager's Previous or Next. Chromium moves focus from
 * a control that turns off to the page body only at its next rendering
 * update, so right after the commit it is still on that control (#5226
 * review round 3).
 */
function focusIsLost(): boolean {
  const active = document.activeElement;
  if (active === null || active === document.body) return true;
  return active.matches(":disabled");
}

/**
 * An answer's line takes focus only from the page body, from one of the
 * page's own answer lines, or from any control in its own claim's row (the
 * Review or View button, the Copy user ID buttons): closing the claim's panel
 * hands focus back to the row, and a settled answer can take that row off the
 * list. Focus the admin moved anywhere else, such as another claim's row,
 * stays there (#5226).
 *
 * Read as the answer lands, before the update that shows it: focus on a line
 * that update replaces must count as free, or it falls to the page body.
 */
function focusIsFree(claimId: string): boolean {
  if (focusIsLost()) return true;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  if (active.dataset.answerLine !== undefined) return true;
  return rowClaimId(active) === claimId;
}

/**
 * The claim of the list row that holds `active`, read from the row's Review
 * or View button, or null when `active` is in no claim's row. A table row and
 * a stacked card below 768px (#5707) both carry `data-row-key`; only the
 * table row has `role="row"`, so the card is found by its key.
 */
function rowClaimId(active: Element): string | null {
  const row = active.closest("[data-row-key]");
  const button = row?.querySelector<HTMLElement>("[data-claim-id]");
  return button?.dataset.claimId ?? null;
}

/**
 * Whether focus leaves with a panel a list read closes: it is in this page's
 * panel, nowhere, or in a row the same read takes off the list, the closed
 * claim's own row included. The claim's own button left the list with it, so
 * focus has no opener to go back to, and the line about the close takes it.
 * Focus the admin moved anywhere the read keeps, another dialog included,
 * stays there. Read only as the read closes the panel, before the update that
 * removes those rows, which never happens on the server: no panel is open
 * there. The same update can take away more than these, such as the whole
 * table when the tab empties, so the page checks again after it.
 */
function focusLeavesWithPanel(rows: readonly ReferralClaim[]): boolean {
  const active = document.activeElement;
  if (active === null || focusIsLost()) return true;
  if (active.closest("[data-claim-panel]") !== null) return true;
  const rowId = rowClaimId(active);
  return rowId !== null && !rows.some((row) => row.id === rowId);
}

/**
 * Invite claims, redesign page 47 (#4236), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=invite-claims on /invite-claims.
 *
 * Boards: 1A the list (Waiting, Approved and Rejected frames with each tab's
 * total, oldest first, the age amber after 3 days); 1B Review in a 440px
 * panel; 1C Reject with a reason; 1D a refusal in words; 1E nothing waiting;
 * 1F loading; 1G could not load. Same data as the classic page:
 * GET /admin/referral-claims (viewer) and POST
 * /admin/referral-claims/:id/decide (Admin and Super admin); the API stays
 * the enforcement. Nothing here pays anyone.
 */
export default function InviteClaimsPage() {
  const { apiRole } = usePermissions();
  const canDecide = canDecideClaims(apiRole);
  const queryClient = useQueryClient();
  const [clock, setClock] = useState(() => Date.now());
  const address = useAddressView();
  const tab = parseInviteTab(address.params);
  const pageSize = parseInvitePageSize(address.params);
  // The last page that still has claims, held until the address catches up.
  // The write happens after this render, so a panel closed by the emptied
  // page stays closed when the list steps back.
  const [pageHold, setPageHold] = useState<number | null>(null);
  const page = pageHold ?? address.page;
  if (pageHold !== null && address.page === pageHold) setPageHold(null);
  const [selected, setSelected] = useState<ReferralClaim | null>(null);
  // Set when this visit closes the claim, until the address names another.
  // A click's first render still has the address from before the click, and
  // the panel stays up on that render. State, adjusted while rendering when
  // the address changes: a ref read here fails the react-hooks/refs gate.
  const [suppressOpen, setSuppressOpen] = useState(false);
  const [shownOpen, setShownOpen] = useState<string | null>(address.openId);
  if (address.openId !== shownOpen) {
    setShownOpen(address.openId);
    if (address.openId === null && shownOpen !== null) {
      setSuppressOpen(true);
      if (selected) setSelected(null);
    } else if (address.openId !== null) {
      setSuppressOpen(false);
    }
  }
  // An open claim the settled list cannot show. Remembered with the close,
  // then dropped after the commit: the address must not change during render.
  const [dropId, setDropId] = useState<string | null>(null);
  if (dropId !== null && address.openId !== dropId) setDropId(null);
  // The open panel's claim, for an answer that lands after its panel closed
  // or another claim's panel opened.
  const openId = useRef<string | null>(null);
  useEffect(() => {
    openId.current = selected?.id ?? null;
  }, [selected]);
  const { replace, openRecord, closeRecord, dropRecord } = address;
  useEffect(() => {
    const patch = inviteClaimCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);
  useEffect(() => {
    if (pageHold === null) return;
    replace(invitePagePatch(pageHold));
  }, [pageHold, replace]);
  useEffect(() => {
    if (dropId === null) return;
    dropRecord(dropId);
  }, [dropId, dropRecord]);
  const [said, setSaid] = useState<Said | null>(null);
  const [words, setWords] = useState<ClaimWords | null>(null);
  // Claims held after an answer (#5226). The decision itself holds them, in a
  // store kept per query client, so opening, closing or a remount of the
  // page never clears them; a newer answer for the claim replaces its hold.
  const held = useHeldClaims(queryClient);
  // The latest no-clear-answer line for a claim whose panel was not open.
  const [unsure, setUnsure] = useState<{
    id: string;
    /** Decided as the answer lands, as for {@link Said}. */
    focus: boolean;
    n: number;
  } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const unsureRef = useRef<HTMLParagraphElement>(null);
  const [left, setLeft] = useState<Left | null>(null);
  const leftRef = useRef<HTMLParagraphElement>(null);

  // Where a line goes is decided as its answer or read lands, before the
  // update that shows it, so a line that takes focus never passes through
  // its polite region. That update can also take away the control focus was
  // on, beyond what the decision foresaw: the whole table and its pager when
  // the tab empties, or a pager button it turns off. So each decision is
  // checked again once the update is on the page, before paint: a line that
  // was to take no focus takes it when focus was lost, moving from its region
  // to its focus slot, so it is still read once (#5226 review round 3).
  useLayoutEffect(() => {
    if (said && !said.focus && focusIsLost()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- focus is only known lost once the update is on the page
      setSaid({ ...said, focus: true });
    }
  }, [said]);
  useLayoutEffect(() => {
    if (left && !left.focus && focusIsLost()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- focus is only known lost once the update is on the page
      setLeft({ ...left, focus: true });
    }
  }, [left]);

  // A settled decision closes the panel and its row may leave the list, so
  // focus goes to the message instead, which also reads it out. An answer
  // for another claim leaves an open panel's focus where it is, and one that
  // lands after its panel closed leaves focus the admin moved (decided in
  // `answered`, as the answer lands), unless the page lost focus.
  useEffect(() => {
    if (!said?.focus) return;
    if (said.refused) alertRef.current?.focus();
    else doneRef.current?.focus();
  }, [said]);

  // A no-clear-answer line takes focus as it appears, unless a panel is open
  // or the admin moved focus since its panel closed, and the page still has
  // it. The line is an alert either way, so it needs no slot of its own.
  useEffect(() => {
    if (!unsure) return;
    if (unsure.focus ? focusIsFree(unsure.id) : focusIsLost()) {
      unsureRef.current?.focus();
    }
  }, [unsure]);

  // The kept lines' region mounts empty and takes its words a moment later,
  // so a screen reader reads them; they never take focus (#5226).
  const [keptShown, setKeptShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setKeptShown(true), KEPT_LINES_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  // A read that closed the open panel took focus with it: the line that says
  // so takes it, never the page body (rule 8). Focus the admin moved
  // elsewhere stays there (decided as the panel closes, and checked again
  // after the update above).
  useEffect(() => {
    if (left?.focus) leftRef.current?.focus();
  }, [left]);

  const waitingCount = useClaimCount("pending");
  const approvedCount = useClaimCount("approved");
  const rejectedCount = useClaimCount("rejected");

  const listQ = useQuery({
    queryKey: [...CLAIMS_QUERY_ROOT, "list", tab, page, pageSize],
    // Numbered as it is sent: only a read sent after an answer frees the claim
    // that answer holds, not one sent before it that lands after it.
    queryFn: async () => {
      const sent = sendListRead(queryClient);
      const rows = await getReferralClaims({
        status: tab,
        page: String(page),
        limit: String(pageSize),
      });
      return { ...rows, sent };
    },
    retry: false,
    // Read on every visit: the list feeds the decision (rule 2).
    refetchOnMount: "always",
    // Paging keeps the shown rows until the next page answers; a new tab
    // never shows the last tab's rows.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[4] === tab ? previous : undefined,
  });
  const listRefused = listQ.isError && isRefusal(listQ.error);
  // A Try again that comes back refused takes the button away, so focus goes
  // to the refusal's words, never the page body, as on page 46 (#5363).
  const { ref: refusalRef, retried } = useRefusalFocus(listRefused);

  // Ages count from the latest list read, so a claim that passes 3 days turns
  // amber on the next read. Paging shows the last rows until the next page
  // answers, with no read time yet, so the clock never goes back.
  if (listQ.dataUpdatedAt > clock) setClock(listQ.dataUpdatedAt);

  // A decision can leave the page past the last page with claims: move back to
  // the last page that has any. Set during render, guarded, and never on
  // placeholder data, as MissingConversionsPage does. Never while the page is
  // read again either: an emptied page stays cached, and a fuller count can
  // send Next back to it.
  const lastPage = listQ.data
    ? Math.max(1, Math.ceil(listQ.data.total / pageSize))
    : page;
  if (
    listQ.data &&
    !listQ.isPlaceholderData &&
    !listQ.isFetching &&
    page > lastPage
  ) {
    setPageHold(lastPage);
  }

  // The open panel shows its claim as the list last read it (rule 3), and a
  // read that no longer lists the claim closes the panel, so no panel
  // decides from a row read before an answer. A deep link adopts a claim
  // only from rows this read already sent. One the settled list does not
  // have is dropped, with no "left the list" line, because it was never open
  // here.
  const fromAddress =
    address.openId && listQ.data
      ? (listQ.data.items.find((row) => row.id === address.openId) ?? null)
      : null;
  if (!suppressOpen && selected === null && fromAddress) {
    setSelected(fromAddress);
  }
  const listed =
    selected && listQ.data
      ? listQ.data.items.find((row) => row.id === selected.id)
      : undefined;
  if (selected && listQ.data && !listQ.isPlaceholderData && !listed) {
    if (!suppressOpen) setSuppressOpen(true);
    if (dropId !== selected.id) setDropId(selected.id);
    setSelected(null);
    const focus = focusLeavesWithPanel(listQ.data.items);
    setLeft((previous) => ({
      text: leftListWords(inviterWord(selected)),
      focus,
      n: (previous?.n ?? 0) + 1,
    }));
  } else if (
    address.openId &&
    selected === null &&
    !suppressOpen &&
    listQ.data &&
    !listQ.isPlaceholderData &&
    !listQ.isFetching &&
    fromAddress === null &&
    dropId !== address.openId
  ) {
    setDropId(address.openId);
  }
  // A held claim decides nothing until a list read sent after its answer
  // still lists it: a read sent before the answer keeps it off even when it
  // lands after it, and so does a failed read.
  const openHold = selected ? held[selected.id] : undefined;
  const holdLocked =
    openHold !== undefined &&
    !(
      listed &&
      listQ.data &&
      !listQ.isPlaceholderData &&
      listQ.data.sent > openHold.at
    );
  // A held claim's panel asks for a read sent after the answer when none is
  // running, once per hold, so the claim never waits for a read that is not
  // coming; if that read fails, Try again stays.
  const askFor =
    selected && openHold && holdLocked && !listQ.isFetching
      ? `${selected.id}:${openHold.at}`
      : null;
  const asked = useRef(new Set<string>());
  const { refetch } = listQ;
  useEffect(() => {
    if (askFor === null || asked.current.has(askFor)) return;
    asked.current.add(askFor);
    void refetch();
  }, [askFor, refetch]);

  function pickTab(next: ClaimTab) {
    if (next === tab) return;
    setSuppressOpen(true);
    setPageHold(null);
    setSelected(null);
    setSaid(null);
    setLeft(null);
    clearMissed(queryClient);
    replace(inviteTabPatch(next));
  }

  function open(claim: ReferralClaim) {
    setSuppressOpen(false);
    setSaid(null);
    setLeft(null);
    setWords(null);
    clearMissed(queryClient);
    setSelected(claim);
    openRecord(claim.id);
  }

  function closePanel() {
    setSuppressOpen(true);
    setSelected(null);
    closeRecord();
  }

  function answered(claim: ReferralClaim, answer: ClaimAnswer) {
    const own = openId.current === claim.id;
    // Decided now, so a line that takes focus never goes into the polite
    // region: its own panel closes and hands focus back to the claim's
    // button, which the line takes; with no panel open, only when focus is
    // still free, which it is on an earlier answer's line this one replaces.
    // Another claim's open panel keeps focus, even on this claim's own
    // button; a line decided off still takes focus if the update loses it.
    const focus = own || (openId.current === null && focusIsFree(claim.id));
    // Away from its panel, the line names the claim's inviter.
    const named = (text: string) =>
      own ? text : `Claim from ${inviterWord(claim)}: ${text}`;
    if (answer.kind === "settled") {
      if (own) setSuppressOpen(true);
      setSelected((current) => (current?.id === claim.id ? null : current));
      if (own) closeRecord();
      setSaid((previous) => ({
        id: claim.id,
        text: named(
          answer.outcome === "approved" ? APPROVED_DONE : REJECTED_DONE,
        ),
        refused: false,
        focus,
        n: (previous?.n ?? 0) + 1,
      }));
    } else if (answer.kind === "unknown") {
      if (own) {
        setWords((previous) => ({
          text: DECISION_UNKNOWN,
          n: (previous?.n ?? 0) + 1,
        }));
      } else {
        setUnsure((previous) => ({
          id: claim.id,
          focus,
          n: (previous?.n ?? 0) + 1,
        }));
      }
    } else if (own) {
      setWords((previous) => ({
        text: answer.text,
        n: (previous?.n ?? 0) + 1,
      }));
    } else {
      setSaid((previous) => ({
        id: claim.id,
        text: named(answer.text),
        refused: true,
        focus,
        n: (previous?.n ?? 0) + 1,
      }));
    }
  }

  // Every answer comes here while the page shows, from a decision this mount
  // sent or an earlier one (the admin left and came back while it ran). An
  // answer that landed while no page showed is kept for this visit: its line
  // names the inviter until a claim or a tab is picked (#5226).
  const missed = useAnswers(queryClient, answered);
  const keptDone = missed.filter((line) => !line.refused);
  const keptRefused = missed.filter((line) => line.refused);
  // A line that takes focus is read by it; one that takes none goes into its
  // polite region, so each is read once (#5226 review round 1).
  const settled = said && !said.refused ? said : null;
  const focusDone = settled?.focus ? settled : null;
  const quietDone = settled && !settled.focus ? settled : null;
  const focusLeft = left?.focus ? left : null;
  const quietLeft = left && !left.focus ? left : null;
  // Behind the address on the render a click just set: the panel follows
  // the claim the admin opened. Once the address catches up, it follows the
  // row the list last read.
  const addressBehind = selected !== null && selected.id !== address.openId;
  const panelClaim = suppressOpen
    ? null
    : addressBehind
      ? selected
      : (fromAddress ?? selected);
  const panelRow =
    panelClaim && listQ.data
      ? (listQ.data.items.find((row) => row.id === panelClaim.id) ?? panelClaim)
      : panelClaim;

  let body;
  if (listRefused) {
    // A 403: the server's words, or the plain no-permission line when it
    // carries none, with no Try again, which cannot change a refusal (rule
    // 11). One grey line, as page 46 draws it, never the danger colour of
    // Could not load (#5363).
    body = <RefusalLine ref={refusalRef} error={listQ.error} />;
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="invite claims"
        reason={getApiErrorMessage(listQ.error, "The server did not answer.")}
        onRetry={() => {
          retried();
          void queryClient.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
        }}
      />
    );
  } else if (
    !listQ.data ||
    // A page with no rows while it or the next page is read, as after a
    // decision emptied it: the loading block, never an empty table.
    (listQ.data.items.length === 0 && listQ.isFetching)
  ) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading invite claims"
      />
    );
  } else if (listQ.data.total === 0) {
    body = (
      <StateBlock
        variant="empty"
        title={EMPTY_TAB[tab].title}
        text={EMPTY_TAB[tab].text}
      />
    );
  } else {
    body = (
      <DataTable
        title="Invite claims"
        columns={claimColumns({ canDecide, nowMs: clock, onOpen: open })}
        rows={listQ.data.items}
        rowKey={(claim) => claim.id}
        selectedKey={panelClaim?.id ?? null}
        minWidth={900}
        stacked={{
          title: claimCardTitle,
          facts: ["filed", "inviter", "named", "friend"],
          action: "action",
        }}
        pager={{
          page,
          pageSize,
          total: listQ.data.total,
          onPageChange: (next) => {
            setPageHold(null);
            replace(invitePagePatch(next));
          },
          onPageSizeChange: (size) => {
            setPageHold(null);
            replace(inviteSizePatch(size));
          },
        }}
      />
    );
  }

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Invite claims"
        icon="inbox"
        tile="info"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {said?.refused ? (
        <AlertLine ref={alertRef} text={said.text} answerLine />
      ) : null}
      {/* A settled line that takes focus is read by that focus alone, so it
          stays out of the polite region below, which would read it a second
          time. It has no role of its own either. Its slot is always on the
          page and screen-reader-only while empty, as the region is: drawn as
          a new box instead, Chrome scrolled the focused line under the
          sticky top bar after an own-panel Approve (round 1 screenshots). */}
      <div className={focusDone ? undefined : "sr-only"}>
        {focusDone ? (
          <Notice
            key={focusDone.n}
            ref={doneRef}
            tabIndex={-1}
            tone="confirmation"
            live={false}
            {...ANSWER_LINE}
          >
            {focusDone.text}
          </Notice>
        ) : null}
      </div>
      {/* Always on the page and never display:none, so a screen reader reads
          a settled answer's line that takes no focus: a status region drawn
          with its words is often not read (#5226). Empty, it is
          screen-reader-only and takes no room. Each answer's line is put in
          afresh, so the same words twice are read twice. The line has no
          role and no aria-live: in Chromium either one, "off" included,
          makes the line a live region of its own, and an "off" one is never
          read. A refusal stays an alert. */}
      <div
        role="status"
        aria-label={ANSWERS_LABEL}
        className={quietDone ? undefined : "sr-only"}
      >
        {quietDone ? (
          <Notice key={quietDone.n} tone="confirmation" live={false}>
            {quietDone.text}
          </Notice>
        ) : null}
      </div>
      {keptDone.length > 0 ? (
        // One polite region for the kept settled lines, empty as it mounts;
        // each line inside has no role or aria-live, so the region reads it.
        <div
          role="status"
          aria-label={KEPT_LINES_LABEL}
          className="flex flex-col gap-6"
        >
          {keptShown
            ? keptDone.map((line, index) => (
                <Notice
                  key={`${line.id}:${index}`}
                  tone="confirmation"
                  live={false}
                >
                  {line.text}
                </Notice>
              ))
            : null}
        </div>
      ) : null}
      {keptRefused.map((line, index) => (
        <AlertLine key={`${line.id}:${index}`} text={line.text} />
      ))}
      {Object.entries(held)
        .filter(
          ([id, hold]) => hold.outcome === "unknown" && id !== selected?.id,
        )
        .map(([id, hold]) => (
          <AlertLine
            key={id}
            ref={id === unsure?.id ? unsureRef : undefined}
            text={`Claim from ${hold.name}: ${DECISION_UNKNOWN_AWAY}`}
            answerLine
          />
        ))}
      {/* The line about a read that closed the open panel, when it takes
          focus: read by that focus alone, out of the region below, in a slot
          always on the page like the settled line's. */}
      <div className={focusLeft ? undefined : "sr-only"}>
        {focusLeft ? (
          <p
            key={focusLeft.n}
            ref={leftRef}
            tabIndex={-1}
            className="text-ggc-body text-ggc-ink-muted m-0"
            {...ANSWER_LINE}
          >
            {focusLeft.text}
          </p>
        ) : null}
      </div>
      {/* Always on the page too, for the same reason: the line takes no
          focus when the admin moved it, so only this region reads it. Opening
          a claim empties it, so its words always arrive afresh. */}
      <div
        role="status"
        aria-label={LEFT_LABEL}
        className={quietLeft ? undefined : "sr-only"}
      >
        {quietLeft ? (
          <p key={quietLeft.n} className="text-ggc-body text-ggc-ink-muted m-0">
            {quietLeft.text}
          </p>
        ) : null}
      </div>
      <SummaryFrames
        totals={[]}
        types={claimFrames({
          pending: waitingCount.data?.total,
          approved: approvedCount.data?.total,
          rejected: rejectedCount.data?.total,
        })}
        pressedKey={tab}
        onToggle={(key) => {
          if (isClaimTab(key)) pickTab(key);
        }}
        typeMinWidth={180}
      />
      <section
        aria-labelledby="invite-claims-heading"
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2
            id="invite-claims-heading"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Claims
          </h2>
          {listQ.data ? (
            <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
              {`${listQ.data.items.length} of ${listQ.data.total}`}
            </span>
          ) : null}
        </div>
        <p className="text-ggc-body text-ggc-ink-muted m-0">{LIST_LINE[tab]}</p>
        {body}
      </section>
      <DetailPanelDock>
        {/* Draws no box of its own: it only marks this page's panel. */}
        <div className="contents" {...CLAIM_PANEL}>
          <ClaimReviewPanel
            claim={panelRow}
            canDecide={canDecide}
            nowMs={clock}
            words={words}
            held={
              openHold
                ? { locked: holdLocked, outcome: openHold.outcome }
                : null
            }
            onClose={closePanel}
          />
        </div>
      </DetailPanelDock>
    </div>
  );
}

/** One tab's total: the server counts it with the list read. */
function useClaimCount(tab: ClaimTab) {
  return useQuery({
    queryKey: [...CLAIMS_QUERY_ROOT, "count", tab],
    queryFn: () => getReferralClaims({ status: tab, page: "1", limit: "1" }),
    retry: false,
  });
}

function claimColumns({
  canDecide,
  nowMs,
  onOpen,
}: {
  canDecide: boolean;
  nowMs: number;
  onOpen: (claim: ReferralClaim) => void;
}): DataTableColumn<ReferralClaim>[] {
  return [
    {
      key: "filed",
      header: "Filed",
      width: "128px",
      cell: (claim) => {
        const age = isWaiting(claim) ? claimAge(claim.filedAt, nowMs) : null;
        return (
          <span className="flex flex-col items-start gap-1">
            <DateTimeCell value={claim.filedAt} />
            {age ? <AgePill age={age} /> : null}
          </span>
        );
      },
    },
    {
      key: "inviter",
      header: "Inviter",
      width: "204px",
      cell: (claim) => (
        <MemberName name={claim.inviterName} id={claim.inviterId} />
      ),
    },
    {
      key: "named",
      header: "How they named the friend",
      width: "minmax(0, 1.2fr)",
      cell: (claim) => {
        const named = namedBy(claim);
        return (
          <TextCell
            strong
            sub={named.trust ?? undefined}
            foot={claim.masked ? `Detail given: ${claim.masked}` : undefined}
          >
            {named.how}
          </TextCell>
        );
      },
    },
    {
      key: "friend",
      header: "Friend's account",
      width: "minmax(0, 1fr)",
      cell: (claim) =>
        claim.claimantId.trim() === "" ? (
          <StatusPill label="No account found" tone="warning" />
        ) : (
          <MemberName name={claim.claimantName} id={claim.claimantId} />
        ),
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (claim) => {
        const review = canDecide && isWaiting(claim);
        return (
          <Button
            size="sm"
            variant={review ? "primary" : "secondary"}
            aria-label={`${review ? "Review" : "View"} claim from ${inviterWord(claim)}`}
            data-claim-id={claim.id}
            onClick={() => onOpen(claim)}
          >
            {review ? "Review" : "View"}
          </Button>
        );
      },
    },
  ];
}
