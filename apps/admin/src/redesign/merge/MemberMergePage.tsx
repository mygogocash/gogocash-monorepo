"use client";

import {
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURES,
  ADMIN_V2_MEMBER_MERGE_PICTURE_TYPES,
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  type AdminV2MemberLookupHit,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergePreviewResponse,
  type AdminV2MemberMergeRequest,
  type AdminV2MemberMergeResponse,
} from "@gogocash/contracts";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import Link from "next/link";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import {
  mergeMemberAccounts,
  previewMemberMerge,
} from "@/lib/api/adminV2MemberMergeApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { DrillBlock, DrillHeader } from "../member/MemberDrill";
import { memberLinks, type MemberLinks } from "../member/memberLinks";
import type { MemberChip } from "../member/memberModel";
import { ButtonLink, IconButton } from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import ImageUpload from "../ui/ImageUpload";
import MemberCell from "../ui/MemberCell";
import MemberLookupField from "../ui/MemberLookupField";
import { memberWords } from "../ui/memberWords";
import Notice from "../ui/Notice";
import ProofPhoto from "../ui/ProofPhoto";
import SideBySideCompare, { type CompareRow } from "../ui/SideBySideCompare";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import TickConfirm from "../ui/TickConfirm";

import {
  forgetSessionMergeId,
  isSameMember,
  markMergeAnswered,
  markMergeSent,
  memberMergeEndpointsReady,
  mergeAfter,
  mergeBlockView,
  mergeCellName,
  mergeCompareRows,
  mergeDoneView,
  mergeFactLabels,
  mergePair,
  mergeReasonCheck,
  mergeRefusalSettlesEarlierSend,
  mergeReplayWithheld,
  pictureTypeOf,
  sessionMergeId,
  toMergeRequest,
  unansweredMergeKept,
  type MergeAfterLine,
  type MergeBlockView,
  type MergePicture,
  type MergeSide,
} from "./memberMergeModel";

// The red box the redesign draws for a refusal in the server's words.
const RED_BOX =
  "text-ggc-body text-ggc-danger border-ggc-danger bg-ggc-danger-soft rounded-ggc-lg m-0 border px-3.5 py-2.5";
const LINK =
  "text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus inline-flex items-center gap-1.5 self-start font-bold focus-visible:outline-2 focus-visible:outline-offset-2";
// Board 10A's green "After the merge" box; 10D draws its result in the same.
const GREEN_BOX =
  "border-ggc-accent-tint-line bg-ggc-accent-tint rounded-ggc-xl flex flex-col gap-3 border px-5 py-4";
const COMPARE_LABEL = "Compare the two accounts";
const SHEET_TITLE = "Pick the account to keep";
const CONFIRM_TITLE = "Confirm the merge";
const REASON_LABEL = "Why you are merging";
const MERGE_LABEL = "Merge accounts";
/** Every preview this page reads lives under this key, one entry per pair. */
const PREVIEW_KEY = ["admin", "member-merge", "preview"] as const;
/** Every merge write, app-wide: one at a time, across visits to this page. */
const MERGE_WRITE_KEY = ["admin", "member-merge", "write"] as const;
const STILL_SENDING =
  "A merge you started is still being sent. Wait for it to finish.";

type Props = {
  /** The profile the admin started from. Kept by default. */
  userId: string;
  /** The list the profile was opened from, kept on links to another member. */
  from: string | null;
  heading: string;
  /**
   * The profile member's username (D3, #3667), null when the account has
   * none. Left out, the waiting sheet names the member by `heading`.
   */
  username?: string | null;
  chip: MemberChip;
  links: MemberLinks;
};

/** Board 10D's input: the write's answer, and the closed account's name from the preview. */
type MergeResult = {
  result: AdminV2MemberMergeResponse;
  closedName: string;
};

function isPreviewKey(queryKey: readonly unknown[]): boolean {
  return PREVIEW_KEY.every((part, index) => queryKey[index] === part);
}

/**
 * After a merge every cached read about either member is out of date: the
 * balance, conversions, payout methods and sign-in methods all moved. The
 * app's client never refetches on mount, so the reads nobody is showing are
 * dropped (the next page that needs one reads it fresh), and the ones on
 * screen are read again. The merge preview is not read again: it is a logged
 * personal-data read, and leaving the page drops it.
 */
function forgetMembers(queryClient: QueryClient, ids: readonly string[]) {
  const names = new Set(ids);
  const aboutThem = (queryKey: readonly unknown[]) =>
    !isPreviewKey(queryKey) &&
    queryKey.some((part) => typeof part === "string" && names.has(part));
  queryClient.removeQueries({
    type: "inactive",
    predicate: (query) => aboutThem(query.queryKey),
  });
  void queryClient.invalidateQueries({
    predicate: (query) => aboutThem(query.queryKey),
  });
}

/**
 * Merge two accounts (#4337): page 3 boards 10A to 10D. Find the other
 * account, compare the two side by side, pick the one to keep and read what
 * moves; a blocked pair shows why. Then confirm (a reason, optional pictures
 * and a tick) and merge. Super Admins only (the route sends everyone else to
 * Access denied). On a real API before #4336 nothing is read or written.
 */
export default function MemberMergePage({
  userId,
  from,
  heading,
  username,
  chip,
  links,
}: Props) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<AdminV2MemberLookupHit | null>(null);
  const [done, setDone] = useState<MergeResult | null>(null);
  // The replay's coded 403 (review L1 on #5694): the server's sentence. The
  // merge went through but its result is withheld, so the page is drawn as
  // after a 201, with no figures.
  const [withheld, setWithheld] = useState<string | null>(null);
  const queryClient = useQueryClient();
  // A preview is good for this visit only. The app's client keeps a read for
  // 30 minutes and never refetches on mount, so without this a return to the
  // page would show an unfreeze, a new freeze or new cashback late. Leaving
  // drops every preview; the next visit reads each pair again.
  useEffect(
    () => () => queryClient.removeQueries({ queryKey: PREVIEW_KEY }),
    [queryClient],
  );
  function onMerged(merged: MergeResult) {
    setDone(merged);
    forgetMembers(queryClient, [
      userId,
      ...(found ? [found.userId] : []),
      merged.result.keptUserId,
      merged.result.closedUserId,
    ]);
  }
  /**
   * The replay's coded 403 (review L1 on #5694): as after a 201, every
   * cached read about either member is out of date, and the compare sheet,
   * the After box and Merge accounts give way to what the server said.
   */
  function onWithheld(message: string, body: AdminV2MemberMergeRequest) {
    setWithheld(message);
    forgetMembers(queryClient, [
      userId,
      ...(found ? [found.userId] : []),
      body.keptUserId,
      body.closedUserId,
    ]);
  }

  // The write lives here, not in the sheet, so nothing that draws the sheet
  // again can drop a write in flight or its Try again.
  // True while a press reads the pair again before the write.
  const [checking, setChecking] = useState(false);
  // Refused writes so far: part of the tick's reset key, so each refusal
  // clears the tick.
  const [refusals, setRefusals] = useState(0);
  // A merge the server may still be doing. Set and read synchronously, so no
  // second POST starts (a double click on Try again, a press from a sheet
  // drawn again) until the first one settles.
  const inFlight = useRef(false);
  const write = useMutation({
    // App-wide: a write still out from an earlier visit to this page (the
    // admin left mid-write and came back) locks this one too.
    mutationKey: MERGE_WRITE_KEY,
    mutationFn: ({ body }: SentInput) => mergeMemberAccounts(body),
    // A failed write is never sent again on its own: Try again is the
    // admin's call, and it sends the same body with the same mergeId.
    retry: false,
    onSuccess: (result, { body, closedName }) => {
      forgetSessionMergeId(body.keptUserId, body.closedUserId);
      onMerged({ result, closedName });
    },
    onError: (error, { body, resend }) => {
      const status = statusOf(error);
      // Nothing is known yet: keep the id, so a repeat is idempotent.
      if (retryable(status)) return;
      // The replay's coded 403 (review L1 on #5671): this id already merged
      // the pair; only its result is withheld. Not "nothing moved": the id
      // stays, so a send of this pair and side replays it, and the pair is
      // answered, so it no longer holds the other side back. The page is
      // drawn as after a 201 (review L1 on #5694).
      if (mergeReplayWithheld(error)) {
        markMergeAnswered(body.keptUserId, body.closedUserId);
        onWithheld(getApiErrorMessage(error), body);
        return;
      }
      setRefusals((count) => count + 1);
      // A send of an id whose earlier send got no answer, refused by a check
      // that can answer before the mergeId lookup (the switch, the role, the
      // body): that says nothing about the earlier send, which may have
      // merged. The id and its "sent with no answer" mark stay, and the page
      // says so (review L2 on #5694).
      if (resend && !mergeRefusalSettlesEarlierSend(error)) return;
      // A refusal is definite (nothing moved): the next press gets a new id.
      forgetSessionMergeId(body.keptUserId, body.closedUserId);
      // The server re-checks at merge time. A 409 means it found a block
      // this page did not show (a wallet frozen meanwhile): read the pair
      // again so it shows as 10C.
      if (status === 409 && found) {
        void queryClient.refetchQueries({
          queryKey: [...PREVIEW_KEY, userId, found.userId],
          exact: true,
        });
      }
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });
  // Merge writes out anywhere in the app, this page's included.
  const writesOut = useIsMutating({ mutationKey: MERGE_WRITE_KEY });
  const failed = write.isError && retryable(statusOf(write.error));
  // While a press checks, a write is out (here or from an earlier visit), or
  // this page's write waits for Try again, what is on screen is what gets
  // sent: the find field, the keep controls, the reason, the pictures and the
  // tick are all locked.
  const busy = checking || write.isPending || failed || writesOut > 0;
  // A write from an earlier visit, not this page's own.
  const elsewhere = writesOut > 0 && !write.isPending;

  /** Synchronous, so it holds within one click and across page visits. */
  function writeOut(): boolean {
    return (
      inFlight.current ||
      queryClient.isMutating({ mutationKey: MERGE_WRITE_KEY }) > 0
    );
  }

  function post(input: WriteInput): boolean {
    if (writeOut()) return false;
    const { keptUserId, closedUserId } = input.body;
    // The same two accounts the other way round have no answer yet: never a
    // second merge beside it (review F1 on #5160).
    if (otherSideUnanswered(keptUserId, closedUserId) !== null) return false;
    inFlight.current = true;
    // This pair and side already went out and got no answer (a Try again,
    // or a press after one): what the refusal of this send means depends on
    // it (review L2 on #5694).
    const resend = unansweredMergeKept(keptUserId, closedUserId) === keptUserId;
    markMergeSent(keptUserId, closedUserId);
    write.mutate({ ...input, resend });
    return true;
  }

  const writer: Writer = {
    busy,
    sending: checking || write.isPending,
    error: write.isError ? write.error : null,
    failed,
    refusals,
    begin: () => {
      if (writeOut()) return false;
      write.reset();
      setChecking(true);
      return true;
    },
    end: () => setChecking(false),
    send: (input) => {
      setChecking(false);
      return post(input);
    },
    // The same body, so the same mergeId: a write the server already did
    // answers `duplicate`, and the money never moves twice.
    tryAgain: () => {
      if (write.variables) post(write.variables);
    },
  };

  function onMemberChange(member: AdminV2MemberLookupHit | null) {
    // While busy the page holds its pair: the field is disabled, and nothing
    // else may draw a new sheet (and a second Merge accounts) under a write.
    if (busy || writeOut()) return;
    write.reset();
    setFound(member);
  }

  const same = found !== null && isSameMember(found.userId, userId);
  const other = same ? null : found;
  return (
    <div className="flex flex-col gap-5">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Merge two accounts"
        chip={chip}
      />
      {done ? (
        <MergedSheet merged={done} from={from} />
      ) : withheld !== null ? (
        <WithheldSheet message={withheld} />
      ) : (
        <>
          <DrillBlock title="Find the other account">
            <div className="flex max-w-[480px] flex-col gap-2">
              <MemberLookupField
                label="Other account"
                value={text}
                onValueChange={setText}
                onMemberChange={onMemberChange}
                frozenNote="Accounts can't be merged while a wallet is frozen."
                disabled={busy}
              />
              {elsewhere ? (
                <p
                  role="status"
                  className="text-ggc-caption text-ggc-ink-muted m-0"
                >
                  {STILL_SENDING}
                </p>
              ) : null}
              {same ? (
                <p role="alert" className={RED_BOX}>
                  {ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE}
                </p>
              ) : null}
            </div>
          </DrillBlock>
          {other ? (
            memberMergeEndpointsReady() ? (
              <PreviewSheet
                key={other.userId}
                userId={userId}
                otherUserId={other.userId}
                from={from}
                writer={writer}
              />
            ) : (
              <WaitingSheet
                ownName={username === undefined ? heading : username}
                userId={userId}
                other={other}
              />
            )
          ) : null}
        </>
      )}
    </div>
  );
}

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

/**
 * A network error, a timeout, a rate limit or a 5xx clears on its own, so it
 * offers Try again. Anything else under 500 is a refusal in the server's words.
 */
function retryable(status: number | undefined): boolean {
  return (
    status === undefined || status >= 500 || status === 408 || status === 429
  );
}

/**
 * The refusal the write line shows. A copy, so the unanswered note can sit
 * in the same alert as the server's words without changing the error the
 * write still holds (review L2 on #5694).
 */
function refusalForLine(error: unknown, note: string): unknown {
  if (typeof error !== "object" || error === null || !("data" in error)) {
    return error;
  }
  const data = (error as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return error;
  // A record read, not a cast to `{ message }`: the words are copied into
  // the kit's own error, and the page never draws them itself.
  const record = data as Record<string, unknown>;
  const message = record.message;
  const words = typeof message === "string" ? message : "";
  return {
    ...(error as Record<string, unknown>),
    data: {
      ...(data as Record<string, unknown>),
      message: words === "" ? note : `${words} ${note}`,
    },
  };
}

/** The write line's error for one failure. The sheet memoizes the result. */
function writeErrorForLine(next: {
  error: unknown;
  note: string | null;
  blocked: boolean;
  failed: boolean;
}): unknown {
  if (next.blocked || next.error == null) return null;
  if (next.note === null) return next.error;
  return refusalForLine(next.error, next.note);
}

/**
 * The kept account of a merge of these two that went out with no answer yet,
 * when it is not `keptUserId` (review F1 on #5160). After a network error or
 * a timeout the server may still be doing it; this side would go out with its
 * own new id, the other way round, so idempotency could not stop it.
 */
function otherSideUnanswered(
  keptUserId: string,
  closedUserId: string,
): string | null {
  const sentKept = unansweredMergeKept(keptUserId, closedUserId);
  return sentKept !== null && sentKept !== keptUserId ? sentKept : null;
}

/** A merge of the pair went out and got no answer (review F1 on #5160). */
function unansweredText(keptName: string): string {
  return `A merge that keeps ${keptName} was sent and got no answer, so it may still go through. To send it again, keep ${keptName}: it is the same merge, so nothing moves twice.`;
}

/** What the write sends: the body, and the closed account's name for 10D. */
type WriteInput = { body: AdminV2MemberMergeRequest; closedName: string };

/**
 * As it went out: `resend` when this pair and side had already gone out and
 * got no answer, so a refusal of it may say nothing about that earlier send.
 */
type SentInput = WriteInput & { resend: boolean };

/** The page's write, as the sheet sees it (MemberMergePage owns it). */
type Writer = {
  /** A press is checking, the write is out, or it waits for Try again. */
  busy: boolean;
  /** A press is checking or the write is out: "Merging…". */
  sending: boolean;
  /** The last write's error, or null. */
  error: unknown;
  /** The last write failed in a way Try again can fix. */
  failed: boolean;
  /** Refused writes so far, for the tick's reset key. */
  refusals: number;
  /** Starts a press. False while another write is still in flight. */
  begin: () => boolean;
  /** Ends a press that will not write. */
  end: () => void;
  /** False when a merge write is already out anywhere in the app. */
  send: (input: WriteInput) => boolean;
  tryAgain: () => void;
};

/** Why a press stopped before the write. */
type Stop =
  | { kind: "changed" }
  | { kind: "no-id" }
  | { kind: "read-failed"; error: unknown }
  /** The other kept side has no answer yet; `name` is the one it keeps. */
  | { kind: "other-side"; name: string };

// `crypto.randomUUID` exists only in a secure context, so the fix is https.
const NO_ID_MESSAGE =
  "This browser cannot start the merge. Open the admin over https and try again.";

/**
 * The compare sheet and the confirm for one pair. Each preview is a logged
 * personal-data read (`member.merge_preview_viewed`), so it is read once per
 * pair per visit: the key holds both ids; a swap, a radio, focus, reconnect or
 * finding the same pair again reads nothing new; leaving the page drops it
 * (MemberMergePage). These options are set here, not left to the app's
 * defaults. The one deliberate re-read is at the moment of the merge.
 */
function PreviewSheet({
  userId,
  otherUserId,
  from,
  writer,
}: {
  userId: string;
  otherUserId: string;
  from: string | null;
  writer: Writer;
}) {
  const [keep, setKeep] = useState<MergeSide>("member");
  const [reason, setReason] = useState("");
  const [pictures, setPictures] = useState<MergePicture[]>([]);
  // Pictures still being read: Merge accounts waits for them.
  const [reading, setReading] = useState(0);
  // One counter for the sheet's life, so a picture added after the confirm
  // is drawn again never reuses a key.
  const pictureCount = useRef(0);
  // Presses that stopped before the write (no id, a merge already out, a
  // failed re-read, the accounts changed). With the page's refusal count they
  // make the tick's reset key, so each one clears the tick until the admin
  // ticks again.
  const [restarts, setRestarts] = useState(0);
  const [stop, setStop] = useState<Stop | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const query = useQuery({
    queryKey: [...PREVIEW_KEY, userId, otherUserId],
    queryFn: () => previewMemberMerge(userId, otherUserId),
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // One read per press: Try again is the admin's call, never a silent retry.
    retry: false,
  });

  const preview = query.data;
  const sentKept =
    preview === undefined
      ? null
      : unansweredMergeKept(preview.member.userId, preview.other.userId);
  const unansweredName =
    preview === undefined || sentKept === null
      ? null
      : sentKept === preview.member.userId
        ? preview.member.name
        : preview.other.name;
  const writeNote =
    stop === null &&
    writer.error != null &&
    !writer.failed &&
    unansweredName !== null
      ? unansweredText(unansweredName)
      : null;
  const writeBlocked = stop !== null;
  // Same object while this failure stays, so a keystroke does not make the
  // kit announce the line again.
  const writeShown = useMemo(
    () =>
      writeErrorForLine({
        error: writer.error,
        failed: writer.failed,
        blocked: writeBlocked,
        note: writeNote,
      }),
    [writer.error, writer.failed, writeBlocked, writeNote],
  );
  // Only a sheet with nothing to show is replaced by loading or an error. A
  // failed background read (a 409 re-read, any invalidation) never hides
  // "Merging…" or the write's Try again. The line stays mounted across both,
  // and a rate limit does not send the read again on its own.
  if (preview === undefined) {
    const failed = query.isError && !query.isFetching;
    return (
      <DrillBlock title={SHEET_TITLE}>
        {failed ? null : (
          <StateBlock
            variant="loading"
            shape="rows"
            count={6}
            label="Loading the two accounts"
          />
        )}
        <ErrorLine
          op="read"
          about="Could not load the two accounts."
          error={failed ? query.error : null}
          onRetry={() => {
            void query.refetch();
          }}
          onReload={() => {
            void query.refetch();
          }}
        />
      </DrillBlock>
    );
  }
  const block = mergeBlockView(preview);
  const { kept, closed } = mergePair(preview, keep);
  const locked = writer.busy;

  /** Ends a press before the write: says why, and clears the tick. */
  function stopPress(why: Stop | null) {
    setStop(why);
    setRestarts((count) => count + 1);
  }

  async function onMerge() {
    const seen = preview;
    // The other way round has no answer yet: refused before the id and the
    // re-read, so no logged preview read is spent (review F1 on #5160).
    if (otherSideUnanswered(kept.userId, closed.userId) !== null) {
      stopPress({ kind: "other-side", name: closed.name });
      return;
    }
    // The id first (the pair and side can't change from here): without a
    // random id there is no merge, so no logged preview read is spent.
    try {
      sessionMergeId(kept.userId, closed.userId);
    } catch {
      stopPress({ kind: "no-id" });
      return;
    }
    // A merge already out anywhere in the app (another visit to this page).
    if (!writer.begin()) {
      stopPress(null);
      return;
    }
    setStop(null);
    // Read the pair again at the moment of the merge (review L1 on #5141), so
    // a wallet frozen since the compare is caught here and not only by the
    // server. Merge accounts stays locked meanwhile.
    const fresh = await query.refetch();
    if (!alive.current) {
      writer.end();
      return;
    }
    if (!fresh.isSuccess) {
      writer.end();
      stopPress({ kind: "read-failed", error: fresh.error });
      return;
    }
    // A block shows as 10C: no write.
    if (mergeBlockView(fresh.data)) {
      writer.end();
      return;
    }
    // Anything else that changed: the admin confirmed what they saw, so they
    // check the new figures and tick again. Equal answers keep the same
    // object (React Query's structural sharing), so this is a deep compare.
    if (fresh.data !== seen) {
      writer.end();
      stopPress({ kind: "changed" });
      return;
    }
    const pair = mergePair(fresh.data, keep);
    // Again at the send: a merge the other way round may have gone out and
    // ended with no answer during the re-read.
    if (otherSideUnanswered(pair.kept.userId, pair.closed.userId) !== null) {
      writer.end();
      stopPress({ kind: "other-side", name: pair.closed.name });
      return;
    }
    const sent = writer.send({
      body: toMergeRequest({
        keptUserId: pair.kept.userId,
        closedUserId: pair.closed.userId,
        reason,
        mergeId: sessionMergeId(pair.kept.userId, pair.closed.userId),
        pictures,
      }),
      closedName: pair.closed.name,
    });
    if (!sent) stopPress(null);
  }

  function newPictureKey(): string {
    pictureCount.current += 1;
    return `picture-${pictureCount.current}`;
  }

  const check = mergeReasonCheck(reason);
  return (
    <>
      <DrillBlock title={SHEET_TITLE}>
        <MergeCompare
          preview={preview}
          keep={keep}
          onKeep={setKeep}
          locked={locked}
        />
      </DrillBlock>
      {block ? (
        <BlockedBox block={block} from={from} />
      ) : (
        <>
          <AfterBox kept={kept} closed={closed} />
          <ConfirmBlock
            reason={reason}
            onReason={setReason}
            pictures={pictures}
            onPictures={setPictures}
            reading={reading}
            onReading={(change) => setReading((count) => count + change)}
            newPictureKey={newPictureKey}
            locked={locked}
            message={
              <>
                {stop?.kind === "changed" ? (
                  // Announced: the tick just cleared under the admin's focus.
                  <div role="alert">
                    <Notice tone="rule">
                      The two accounts changed since you opened them. Check them
                      again, then tick the box.
                    </Notice>
                  </div>
                ) : null}
                {stop?.kind === "no-id" ? (
                  <p role="alert" className={RED_BOX}>
                    {NO_ID_MESSAGE}
                  </p>
                ) : null}
                {stop?.kind === "other-side" ? (
                  <p role="alert" className={RED_BOX}>
                    {`Nothing was sent. ${unansweredText(stop.name)}`}
                  </p>
                ) : null}
                {stop === null &&
                writer.error === null &&
                unansweredName !== null &&
                !writer.busy ? (
                  // Not while a write is out: "Merging…" says it is on its way.
                  <Notice tone="rule">{unansweredText(unansweredName)}</Notice>
                ) : null}
                <ErrorLine
                  op="read"
                  about="Could not check the two accounts again, so nothing was sent."
                  error={stop?.kind === "read-failed" ? stop.error : null}
                  onRetry={() => {
                    void query.refetch();
                  }}
                />
                <ErrorLine
                  op="write"
                  about="Could not merge the accounts."
                  error={writeShown}
                  // A rate limit keeps the id and the lock, and does not send
                  // the merge again when the wait ends.
                  onRetry={
                    statusOf(writer.error) === 429
                      ? undefined
                      : () => writer.tryAgain()
                  }
                />
              </>
            }
            tick={
              <TickConfirm
                mode="unlocks"
                text={`I checked both accounts belong to ${kept.name}`}
                actionLabel={writer.sending ? "Merging…" : MERGE_LABEL}
                onAction={() => void onMerge()}
                resetKey={`${kept.userId} ${closed.userId} ${writer.refusals} ${restarts}`}
                // A picture still being read would be left out of the body.
                // Locked while any merge is out, so a tick drawn again can't
                // look live under a write.
                disabled={!check.ok || reading > 0 || locked}
              />
            }
          />
        </>
      )}
    </>
  );
}

function KeepRadio({
  group,
  name,
  checked,
  onPick,
  disabled = false,
}: {
  group: string;
  name: string;
  checked: boolean;
  onPick?: () => void;
  disabled?: boolean;
}) {
  return (
    <label className="text-ggc-body text-ggc-ink flex items-center gap-2 font-medium">
      <input
        type="radio"
        name={group}
        checked={checked}
        disabled={disabled}
        onChange={onPick}
        aria-label={`Keep this account: ${name}`}
        className="accent-ggc-accent m-0 size-4 shrink-0"
      />
      Keep this account
    </label>
  );
}

function frozenCell(account: AdminV2MemberMergeAccount, text: string) {
  return account.walletFrozen ? <StatusPill status="Freeze" /> : text;
}

/** Board 10A: both accounts side by side, a keep radio on each, Swap between. */
function MergeCompare({
  preview,
  keep,
  onKeep,
  locked,
}: {
  preview: AdminV2MemberMergePreviewResponse;
  keep: MergeSide;
  onKeep: (side: MergeSide) => void;
  /** The write is out or waiting for Try again: the kept side can't change. */
  locked: boolean;
}) {
  const group = useId();
  const rows: CompareRow[] = mergeCompareRows(preview).map((row) => ({
    label: row.label,
    left:
      row.fact === "walletFrozen"
        ? frozenCell(preview.member, row.left)
        : row.left,
    right:
      row.fact === "walletFrozen"
        ? frozenCell(preview.other, row.right)
        : row.right,
    same: row.same,
  }));
  return (
    <SideBySideCompare
      label={COMPARE_LABEL}
      left={{
        title: (
          <MemberCell
            name={mergeCellName(preview.member.name, preview.member.userId)}
            id={preview.member.userId}
          />
        ),
        action: (
          <KeepRadio
            group={group}
            name={preview.member.name}
            checked={keep === "member"}
            onPick={() => onKeep("member")}
            disabled={locked}
          />
        ),
      }}
      right={{
        title: (
          <MemberCell
            name={mergeCellName(preview.other.name, preview.other.userId)}
            id={preview.other.userId}
          />
        ),
        action: (
          <KeepRadio
            group={group}
            name={preview.other.name}
            checked={keep === "other"}
            onPick={() => onKeep("other")}
            disabled={locked}
          />
        ),
      }}
      between={
        <IconButton
          label="Swap which account to keep"
          icon="swap"
          size={36}
          bordered
          disabled={locked}
          onClick={() => onKeep(keep === "member" ? "other" : "member")}
        />
      }
      rows={rows}
    />
  );
}

/** The label and value rows of the After and Merged boxes. */
function FactLines({ lines }: { lines: readonly MergeAfterLine[] }) {
  return (
    <dl className="m-0 flex flex-col gap-1.5">
      {lines.map((line) => (
        <div
          key={line.label}
          className="text-ggc-body grid min-h-8 grid-cols-[200px_minmax(0,1fr)] items-center gap-3"
        >
          <dt className="text-ggc-ink-muted">{line.label}</dt>
          <dd className="text-ggc-ink m-0 [overflow-wrap:anywhere]">
            {line.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Board 10A's green box: exactly what moves into the kept account, and that
 * the other account closes.
 */
function AfterBox({
  kept,
  closed,
}: {
  kept: AdminV2MemberMergeAccount;
  closed: AdminV2MemberMergeAccount;
}) {
  const headingId = useId();
  const after = mergeAfter(kept, closed);
  return (
    <section aria-labelledby={headingId} className={GREEN_BOX}>
      <h2
        id={headingId}
        className="text-ggc-card-title text-ggc-accent-strong m-0 font-bold"
      >
        After the merge
      </h2>
      <p className="text-ggc-body text-ggc-ink m-0">{after.intro}</p>
      <FactLines lines={after.lines} />
      <p className="text-ggc-body text-ggc-ink m-0 font-bold">{after.closes}</p>
    </section>
  );
}

/**
 * Reads a picked file. Its first bytes decide what it is, not its name: a
 * file renamed to .png is refused (null). Returns the type the bytes show and
 * the data URL (the thumbnail's `src`, and the body's base64).
 */
async function readPicture(
  file: File,
): Promise<Pick<MergePicture, "contentType" | "dataUrl"> | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentType = pictureTypeOf(bytes);
  if (!contentType) return null;
  let binary = "";
  // In slices, so a 1 MB picture never spreads a million arguments at once.
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return { contentType, dataUrl: `data:${contentType};base64,${btoa(binary)}` };
}

/**
 * Optional proof pictures: JPG or PNG, at most 4, 1 MB each. `ImageUpload`
 * refuses a wrong type or size before anything is read, naming the rule; the
 * bytes are checked too. Each picture shows as a 100 × 76 `ProofPhoto`
 * thumbnail with a Remove button. While a picture is read, the sheet holds
 * Merge accounts off (`reading`).
 */
function PictureField({
  pictures,
  onPictures,
  reading,
  onReading,
  newKey,
  disabled,
}: {
  pictures: readonly MergePicture[];
  onPictures: Dispatch<SetStateAction<MergePicture[]>>;
  reading: number;
  onReading: (change: number) => void;
  newKey: () => string;
  disabled: boolean;
}) {
  const [refusal, setRefusal] = useState<string | null>(null);
  // A picture being read counts, so a fifth can't be picked meanwhile.
  const full = pictures.length + reading >= ADMIN_V2_MEMBER_MERGE_MAX_PICTURES;

  function add(file: File) {
    setRefusal(null);
    const key = newKey();
    onReading(1);
    readPicture(file).then(
      (read) => {
        onReading(-1);
        if (!read) {
          // The kit's own words for a wrong type.
          setRefusal(
            `"${file.name}" is not JPG or PNG. Choose a JPG or PNG image.`,
          );
          return;
        }
        onPictures((current) =>
          current.length >= ADMIN_V2_MEMBER_MERGE_MAX_PICTURES
            ? current
            : [...current, { key, fileName: file.name, ...read }],
        );
      },
      () => {
        onReading(-1);
        setRefusal(`"${file.name}" could not be read. Choose it again.`);
      },
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {full ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-ggc-body text-ggc-ink font-medium">
            Pictures
          </span>
          <p className="text-ggc-caption text-ggc-ink-faint m-0">
            {`You added ${ADMIN_V2_MEMBER_MERGE_MAX_PICTURES} pictures, the most a merge takes. Remove one to add another.`}
          </p>
        </div>
      ) : (
        <ImageUpload
          label="Pictures"
          types={ADMIN_V2_MEMBER_MERGE_PICTURE_TYPES}
          maxBytes={ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES}
          hint={`Optional, up to ${ADMIN_V2_MEMBER_MERGE_MAX_PICTURES} pictures.`}
          file={null}
          onFile={add}
          disabled={disabled}
        />
      )}
      {reading > 0 ? (
        <p role="status" className="text-ggc-caption text-ggc-ink-muted m-0">
          {reading === 1
            ? "Reading the picture…"
            : `Reading ${reading} pictures…`}
        </p>
      ) : null}
      {refusal ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {refusal}
        </p>
      ) : null}
      {pictures.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-3 p-0">
          {pictures.map((picture, index) => (
            <li key={picture.key} className="flex items-start gap-1">
              <ProofPhoto
                photos={[
                  {
                    key: picture.key,
                    label: `Picture ${index + 1}`,
                    src: picture.dataUrl,
                    fileName: picture.fileName,
                  },
                ]}
              />
              <IconButton
                label={`Remove picture ${index + 1}`}
                icon="close"
                size={36}
                disabled={disabled}
                onClick={() =>
                  onPictures((current) =>
                    current.filter((item) => item.key !== picture.key),
                  )
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Board 10A's confirm: why the admin is merging (required), optional
 * pictures, any message from the last press, then the tick that unlocks
 * Merge accounts.
 */
function ConfirmBlock({
  reason,
  onReason,
  pictures,
  onPictures,
  reading,
  onReading,
  newPictureKey,
  locked,
  message,
  tick,
}: {
  reason: string;
  onReason: (value: string) => void;
  pictures: readonly MergePicture[];
  onPictures: Dispatch<SetStateAction<MergePicture[]>>;
  reading: number;
  onReading: (change: number) => void;
  newPictureKey: () => string;
  locked: boolean;
  message: ReactNode;
  tick: ReactNode;
}) {
  const check = mergeReasonCheck(reason);
  return (
    <DrillBlock title={CONFIRM_TITLE}>
      <div className="flex max-w-[640px] flex-col gap-4">
        <FormField
          as="textarea"
          label={REASON_LABEL}
          value={reason}
          onChange={(event) => onReason(event.target.value)}
          required
          rows={3}
          disabled={locked}
          state={check.invalid ? "invalid" : "default"}
          help={check.help}
        />
        <PictureField
          pictures={pictures}
          onPictures={onPictures}
          reading={reading}
          onReading={onReading}
          newKey={newPictureKey}
          disabled={locked}
        />
        {message}
        {tick}
      </div>
    </DrillBlock>
  );
}

/**
 * Board 10D's green box: "Accounts merged" and what follows it. Focus moves
 * to the heading on arrival: the button the admin pressed (Merge accounts,
 * or Try again) is gone.
 */
function DoneBox({ children }: { children: ReactNode }) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  return (
    <section aria-labelledby={headingId} className={GREEN_BOX}>
      <h2
        ref={headingRef}
        id={headingId}
        tabIndex={-1}
        className="text-ggc-card-title text-ggc-accent-strong m-0 font-bold"
      >
        Accounts merged
      </h2>
      {children}
    </section>
  );
}

/**
 * Board 10D: the merge is done. What moved, from the write's answer, a way
 * back to the kept account (even when the admin started on the one that
 * closed) and to Platform activity, where the merge is recorded.
 */
function MergedSheet({
  merged,
  from,
}: {
  merged: MergeResult;
  from: string | null;
}) {
  const { result, closedName } = merged;
  const view = mergeDoneView(result, closedName);
  return (
    <DoneBox>
      <p className="text-ggc-body text-ggc-ink m-0">{view.intro}</p>
      {view.again ? (
        <p className="text-ggc-body text-ggc-ink m-0 font-bold">{view.again}</p>
      ) : null}
      <FactLines lines={view.lines} />
      <div className="flex flex-wrap gap-2">
        <ButtonLink
          variant="primary"
          href={memberLinks(result.keptUserId, from, false).hub}
        >
          {`Back to ${result.keptName}`}
        </ButtonLink>
        <ButtonLink variant="secondary" href="/activity">
          Open Platform activity
        </ButtonLink>
      </div>
    </DoneBox>
  );
}

/**
 * The replay's coded 403 (review L1 on #5694): the merge went through, but
 * one of the two accounts is now outside the admin's markets, so the server
 * withheld its result. Drawn as after a 201 (10D) with no figures: the
 * server's sentence as sent, and nothing that could start the merge again.
 */
function WithheldSheet({ message }: { message: string }) {
  return (
    <DoneBox>
      <p className="text-ggc-body text-ggc-ink m-0">{message}</p>
    </DoneBox>
  );
}

/**
 * Board 10C: why Merge accounts stays off. A frozen wallet names who froze
 * it, when, and links to that member; every other block is the server's
 * sentence as sent, in the same red box.
 */
function BlockedBox({
  block,
  from,
}: {
  block: MergeBlockView;
  from: string | null;
}) {
  if (block.kind === "other") {
    return (
      <p role="alert" className={RED_BOX}>
        {block.message}
      </p>
    );
  }
  const { account } = block;
  return (
    <div role="alert" className={`${RED_BOX} flex flex-col gap-1.5`}>
      <p className="m-0 font-bold">{block.message}</p>
      <dl className="m-0 flex flex-col gap-0.5">
        <div className="flex flex-wrap gap-1.5">
          <dt>Frozen by</dt>
          <dd className="m-0">{account.walletFrozenBy ?? EMPTY_VALUE}</dd>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <dt>Frozen on</dt>
          <dd className="m-0">
            {account.walletFrozenAt
              ? formatDateTimeLine(account.walletFrozenAt)
              : EMPTY_VALUE}
          </dd>
        </div>
      </dl>
      <Link
        href={memberLinks(account.userId, from, false).hub}
        className={LINK}
      >
        {`Open ${account.name}`}
      </Link>
    </div>
  );
}

/**
 * A real API before #4336: the sheet and the confirm are drawn greyed with no
 * values, and no preview is asked for and no merge is sent (guideline
 * section 6).
 */
function WaitingSheet({
  ownName,
  userId,
  other,
}: {
  /** The profile member's username, or what stands in for it. */
  ownName: string | null;
  userId: string;
  other: AdminV2MemberLookupHit;
}) {
  const group = useId();
  // D3 (#3667): each cell shows the username, else the user ID alone; a
  // sentence names the member by the username, else the user ID.
  const own = mergeCellName(ownName, userId);
  const ownWords = memberWords(own, userId);
  const otherCell = mergeCellName(other.name.displayName, other.userId);
  const otherWords = memberWords(otherCell, other.userId);
  const rows: CompareRow[] = mergeFactLabels().map((label) => ({
    label,
    left: EMPTY_VALUE,
    right: EMPTY_VALUE,
  }));
  return (
    <>
      <DrillBlock title={SHEET_TITLE}>
        <StateBlock variant="waiting">
          <SideBySideCompare
            label={COMPARE_LABEL}
            left={{
              title: <MemberCell name={own} id={userId} />,
              action: (
                <KeepRadio group={group} name={ownWords} checked disabled />
              ),
            }}
            right={{
              title: <MemberCell name={otherCell} id={other.userId} />,
              action: (
                <KeepRadio
                  group={group}
                  name={otherWords}
                  checked={false}
                  disabled
                />
              ),
            }}
            rows={rows}
          />
        </StateBlock>
      </DrillBlock>
      <DrillBlock title={CONFIRM_TITLE}>
        <StateBlock variant="waiting">
          <div className="flex max-w-[640px] flex-col gap-4">
            <FormField
              as="textarea"
              label={REASON_LABEL}
              value=""
              readOnly
              disabled
              rows={3}
            />
            <TickConfirm
              mode="unlocks"
              text={`I checked both accounts belong to ${ownWords}`}
              actionLabel={MERGE_LABEL}
              onAction={() => undefined}
              resetKey="waiting"
              disabled
            />
          </div>
        </StateBlock>
      </DrillBlock>
    </>
  );
}
