"use client";

import {
  ADMIN_V2_INBOX_BLOCK_REASON_MAX_LENGTH,
  ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE,
  type AdminV2InboxMessage,
  type AdminV2InboxSendResult,
  type AdminV2InboxThread,
} from "@gogocash/contracts";
import { useMutation } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";

import {
  blockInboxThread,
  getInboxPhotoLink,
  getInboxThread,
  markInboxThreadRead,
  markInboxThreadUnread,
  sendInboxReply,
  setInboxThreadAlerts,
  setInboxThreadFollowing,
  unblockInboxThread,
} from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { latestCustomerMessageId } from "@/lib/supportAiDraftModel";

import { formatDateTimeLine } from "../format";
import Button, { IconButton } from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import type { ToastMessage } from "../ui/Toast";
import AiDraftBox from "./AiDraftBox";
import ChatMenu, { type ChatMenuAction } from "./ChatMenu";
import {
  canBlockChannel,
  chatName,
  composerPlaceholder,
  headerFacts,
  isWithheld,
  messageLine,
  messageTime,
  notesReady,
  pausedUntil,
  photosReady,
  replyProblem,
  requestIdFor,
  writeOutcome,
  type MessageLine,
  type ReplyAttempt,
} from "./inboxModel";
import MemberColumn from "./MemberColumn";
import {
  INBOX_WRITE_KEY,
  useInboxReread,
  useInboxThread,
  useInboxWriting,
  useSavedReplies,
} from "./useInboxData";

type Props = {
  threadId: string;
  mayWrite: boolean;
  /**
   * `GET /admin/members/lookup` admits Support and up only, never a custom
   * role; a writer without it links a chat by User ID.
   */
  mayLookUp: boolean;
  /** `support_chat`: false draws 1M's "Replies in the app are off". */
  chatOn: boolean | null;
  now: number;
  /** The last reply tried in this chat and its key; the page keeps it across chats. */
  attempt: ReplyAttempt | null;
  onAttempt: (attempt: ReplyAttempt | null) => void;
  /**
   * The reply box's words. The page keeps them per chat, as `attempt`, so
   * they outlive this chat being closed and opened again (review r4, M2).
   */
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  onToast: (message: ToastMessage) => void;
};

const NO_MESSAGES: readonly AdminV2InboxMessage[] = [];

const NOT_SENT = "Not sent. Use Try again on the message.";

const NO_SEND_ANSWER =
  "No clear answer came back, so this reply may have been sent. The chat was read again.";

/** Within this of the bottom, the admin is reading the newest message. */
const NEWEST_SLACK_PX = 48;

/** What a flag change says once the server has it. */
function doneWords(action: ChatMenuAction, name: string): string {
  switch (action) {
    case "unread":
      return "Marked as unread";
    case "follow":
      return "Marked as following";
    case "unfollow":
      return "Stopped following";
    case "mute":
      return `Alerts muted for ${name}`;
    case "unmute":
      return `Alerts back on for ${name}`;
    case "block":
      return `Blocked ${name}`;
    case "unblock":
      return `Unblocked ${name}`;
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

async function runAction(
  threadId: string,
  action: ChatMenuAction,
  reason: string,
): Promise<void> {
  switch (action) {
    case "unread":
      await markInboxThreadUnread(threadId);
      return;
    case "follow":
    case "unfollow":
      await setInboxThreadFollowing(threadId, {
        following: action === "follow",
      });
      return;
    case "mute":
    case "unmute":
      await setInboxThreadAlerts(threadId, { muted: action === "mute" });
      return;
    case "block":
      await blockInboxThread(threadId, { reason });
      return;
    case "unblock":
      await unblockInboxThread(threadId);
      return;
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

function PhotoChips({
  threadId,
  line,
}: {
  threadId: string;
  line: Extract<MessageLine, { kind: "bubble" }>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  if (line.photoIds.length === 0) return null;
  const ready = photosReady();
  return (
    <span className="flex flex-col gap-1">
      {line.photoIds.map((photoId, index) => {
        const known = line.photos.some((photo) => photo.id === photoId);
        const label =
          line.photoIds.length > 1 ? `Open photo ${index + 1}` : "Open photo";
        if (!ready || !known) {
          return (
            <StateBlock key={photoId} variant="waiting">
              <Button variant="text" icon="image">
                {label}
              </Button>
            </StateBlock>
          );
        }
        return (
          <Button
            key={photoId}
            variant="text"
            icon="image"
            onClick={async () => {
              setProblem(null);
              try {
                const link = await getInboxPhotoLink(threadId, photoId);
                window.open(link.url, "_blank", "noopener,noreferrer");
              } catch (error) {
                setProblem(
                  `Could not open the photo. ${getApiErrorMessage(error)}`,
                );
              }
            }}
          >
            {label}
          </Button>
        );
      })}
      {problem ? (
        <span role="alert" className="text-ggc-caption text-ggc-danger">
          {problem}
        </span>
      ) : null}
    </span>
  );
}

function Message({
  line,
  threadId,
  now,
  retry,
  busy,
}: {
  line: MessageLine;
  threadId: string;
  now: number;
  /** Try again for this failed reply, when the page holds its key. */
  retry: (() => void) | null;
  /**
   * Another change runs. Try again stays (taking it away would drop focus to
   * the page) and a press waits for that change (review r3, L2).
   */
  busy: boolean;
}) {
  const when = messageTime(line.at, now);
  if (line.kind === "line") {
    return (
      <li className="text-ggc-caption text-ggc-ink-faint text-center">
        {`${line.text} · ${when}`}
      </li>
    );
  }
  if (line.kind === "record") {
    return (
      <li className="flex flex-col items-start gap-1">
        <span className="text-ggc-caption text-ggc-ink-faint">
          {`${line.who} · ${when}`}
        </span>
        <span className="rounded-ggc-lg bg-ggc-subtle text-ggc-body flex max-w-full flex-wrap items-center gap-2 px-3 py-2">
          <span className="text-ggc-ink font-medium">{line.title}</span>
          {line.detail ? (
            <span className="text-ggc-ink-muted">{line.detail}</span>
          ) : null}
        </span>
      </li>
    );
  }
  const team = line.side === "team";
  return (
    <li className={`flex flex-col gap-1 ${team ? "items-end" : "items-start"}`}>
      <span className="text-ggc-caption text-ggc-ink-faint">
        {`${line.who} · ${when}`}
      </span>
      <div
        className={`rounded-ggc-2xl text-ggc-body text-ggc-ink box-border flex max-w-[78%] flex-col gap-1 px-3.5 py-2.5 [overflow-wrap:anywhere] whitespace-pre-wrap ${
          team ? "border-ggc-line bg-ggc-surface border" : "bg-ggc-accent-soft"
        }`}
      >
        {line.text ? <span>{line.text}</span> : null}
        <PhotoChips threadId={threadId} line={line} />
      </div>
      {line.delivery === "failed" ? (
        <span className="text-ggc-caption text-ggc-danger flex items-center gap-2">
          <span className="font-medium">Not sent</span>
          {retry ? (
            <Button
              variant="textStrong"
              onClick={() => {
                if (!busy) retry();
              }}
              aria-disabled={busy || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
              aria-label="Try again: send this reply again"
            >
              Try again
            </Button>
          ) : null}
        </span>
      ) : line.delivery === "sending" ? (
        <span className="text-ggc-caption text-ggc-ink-faint">Sending…</span>
      ) : null}
    </li>
  );
}

/**
 * Older messages, read on request through `before`, and every message the
 * newest page has shown: a new message moves the newest page on, and what
 * leaves it stays in the log until the chat closes (review r1, L1).
 */
function useOlderMessages(
  threadId: string,
  firstBefore: string | null,
  newestMessages: readonly AdminV2InboxMessage[],
) {
  const [older, setOlder] = useState<AdminV2InboxMessage[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The newest page last drawn, and the messages that have left it since the
  // chat opened. Adjusted while rendering (React's "storing information from
  // previous renders"), so no frame draws the log without them.
  const [seen, setSeen] = useState({
    page: newestMessages,
    left: [] as readonly AdminV2InboxMessage[],
  });
  if (seen.page !== newestMessages) {
    const stays = new Set(newestMessages.map((message) => message.id));
    setSeen({
      page: newestMessages,
      left: [
        ...seen.left,
        ...seen.page.filter((message) => !stays.has(message.id)),
      ],
    });
  }
  const next = cursor === undefined ? firstBefore : cursor;
  async function load() {
    // The button stays focusable while it reads, so a second press is
    // ignored here (review r2, L5).
    if (!next || loading) return;
    setLoading(true);
    setProblem(null);
    try {
      const page = await getInboxThread(threadId, { before: next, limit: 50 });
      setOlder((current) => [...page.messages, ...current]);
      setCursor(page.next_before);
    } catch (error) {
      setProblem(`Could not load older messages. ${getApiErrorMessage(error)}`);
    } finally {
      setLoading(false);
    }
  }
  // Once each, oldest first: a message keeps its first place and takes its
  // newest state (a failed reply that sent on Try again).
  const byId = new Map<string, AdminV2InboxMessage>();
  for (const message of [...older, ...seen.left, ...newestMessages]) {
    byId.set(message.id, message);
  }
  return {
    messages: [...byId.values()],
    hasOlder: Boolean(next),
    loading,
    problem,
    load,
  };
}

function Composer({
  draftId,
  draft,
  setDraft,
  thread,
  writing,
  onSend,
  problem,
}: {
  /** The reply box's id, so focus can come back to it after a send. */
  draftId: string;
  /** The reply box's words; the page holds them so Try again can clear them. */
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  thread: AdminV2InboxThread;
  writing: boolean;
  onSend: (text: string) => Promise<boolean>;
  problem: string | null;
}) {
  const tooLong = replyProblem(draft);
  const repliesReady = notesReady();
  const replies = useSavedReplies();
  const [repliesOpen, setRepliesOpen] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (writing || tooLong || !draft.trim()) return;
    const sent = draft;
    const ok = await onSend(sent);
    if (ok) {
      setDraft((current) => (current === sent ? "" : current));
    }
    // The Send button turns off with an empty box: keep focus in the box.
    document.getElementById(draftId)?.focus();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5">
      <FormField
        as="textarea"
        id={draftId}
        label="Reply"
        hideLabel
        rows={2}
        placeholder={composerPlaceholder(thread.channel)}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        state={tooLong ? "invalid" : "default"}
        help={tooLong ?? undefined}
      />
      {repliesReady && repliesOpen ? (
        <ul
          aria-label="Saved replies"
          className="m-0 flex list-none flex-col gap-0.5 p-0"
        >
          {(replies.data?.items ?? []).map((reply) => (
            <li key={reply.id}>
              <Button
                type="button"
                variant="text"
                onClick={() => {
                  setDraft(reply.body);
                  setRepliesOpen(false);
                }}
              >
                {reply.title}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-0.5">
        {repliesReady ? (
          <IconButton
            label="Saved replies"
            icon="doc"
            size={36}
            aria-expanded={repliesOpen}
            onClick={() => setRepliesOpen((open) => !open)}
          />
        ) : (
          <IconButton
            label="Saved replies (waiting on the server)"
            icon="doc"
            size={36}
            disabled
          />
        )}
        <IconButton
          label="Add a photo (waiting on the server)"
          icon="image"
          size={36}
          disabled
        />
        <span className="flex-auto" />
        <Button
          type="submit"
          disabled={Boolean(tooLong) || !draft.trim()}
          // Not `disabled` while another change runs (opening a chat marks it
          // read): focus stays here, and `submit` ignores the press (r3 L2).
          aria-disabled={writing || undefined}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
        >
          Send reply
        </Button>
      </div>
      {problem ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {problem}
        </p>
      ) : null}
    </form>
  );
}

/**
 * One open chat (boards 1A to 1H, 1M): the header with its More menu, the
 * messages, the reply box, and the member column on the right. Opening a chat
 * marks it read (owner, 24 Oct), for admins who can change the inbox.
 */
export default function ChatView({
  threadId,
  mayWrite,
  mayLookUp,
  chatOn,
  now,
  attempt,
  onAttempt,
  draft,
  setDraft,
  onToast,
}: Props) {
  const threadQ = useInboxThread(threadId);
  const reread = useInboxReread();
  const writing = useInboxWriting();
  const [problem, setProblem] = useState<string | null>(null);
  const [sendProblem, setSendProblem] = useState<string | null>(null);
  const [blockOpen, setBlockOpen] = useState(false);
  const [blockProblem, setBlockProblem] = useState<string | null>(null);

  const draftId = useId();
  // The chat's column: one element from Loading to the open chat, so focus
  // that Try again moves here stays while the chat reads (review r5, M1).
  const columnRef = useRef<HTMLElement>(null);

  // A 403 or 404 on a later read: the server no longer shows this chat to
  // the admin. Its messages, the member card and the reply box leave the
  // screen, as on a first read with that answer (review r5, L5).
  const withheld = threadQ.isError && isWithheld(threadQ.error);
  const view = withheld ? undefined : threadQ.data;

  // Opening the chat marks it read, and so does each new member message
  // while it is open (one read per member message, keyed by its time). After
  // "Mark as unread" it stays unread until the chat is opened again. It
  // shares the write key, so More waits for it: a read landing after Mark as
  // unread would undo it (review r1, L7).
  //
  // A read with no clear answer (a timeout, a 5xx) is tried again at the
  // chat's next read, so it does not stay unread for the team while the admin
  // reads it. Only the lists are read again at once: re-reading the chat here
  // would retry straight away, in a loop against a failing server. A refusal
  // (4xx) stays as the server said (review r3, L3), and the chat says why:
  // it stays unread for the team (review r5, L6). No count turns on read or
  // unread, so the counts are not read again (review r4, L3).
  const readFor = useRef<string | null>(null);
  const keepUnread = useRef(false);
  const markRead = useMutation({
    mutationKey: INBOX_WRITE_KEY,
    mutationFn: () => markInboxThreadRead(threadId),
    onSuccess: () => reread({ threadId, counts: false }),
    onError: (error) => {
      const outcome = writeOutcome(error);
      if (outcome.kind === "unknown") readFor.current = null;
      else setProblem(`Could not mark this chat as read. ${outcome.words}`);
      return reread({ counts: false });
    },
  });
  const fresh = threadQ.isFetchedAfterMount ? view : undefined;
  // Each read of the chat, even one the cache keeps as the same object.
  const freshAt = threadQ.dataUpdatedAt;
  const mutateRead = markRead.mutate;
  useEffect(() => {
    if (!mayWrite || !fresh || keepUnread.current) return;
    if (!fresh.thread.unread) return;
    if (readFor.current === fresh.thread.lastInboundAt) return;
    readFor.current = fresh.thread.lastInboundAt;
    mutateRead();
  }, [fresh, freshAt, mayWrite, mutateRead]);

  const flag = useMutation({
    mutationKey: INBOX_WRITE_KEY,
    mutationFn: async ({
      action,
      reason,
    }: {
      action: ChatMenuAction;
      reason: string;
    }) => {
      await runAction(threadId, action, reason);
      await reread({ threadId });
    },
  });

  const send = useMutation({
    mutationKey: INBOX_WRITE_KEY,
    mutationFn: async ({
      text,
      requestId,
    }: {
      text: string;
      requestId: string;
    }): Promise<AdminV2InboxSendResult> => {
      const result = await sendInboxReply(threadId, {
        body: text,
        client_request_id: requestId,
      });
      await reread({ threadId });
      return result;
    },
  });

  const older = useOlderMessages(
    threadId,
    view?.next_before ?? null,
    view?.messages ?? NO_MESSAGES,
  );

  // The messages scroll in their own box (review r2, M1). It opens on the
  // newest message, and follows each new one while the admin is at the
  // newest; an admin who scrolled up to read stays where they are.
  const logRef = useRef<HTMLDivElement>(null);
  const atNewest = useRef(true);
  const newestId = older.messages.at(-1)?.id ?? null;
  useLayoutEffect(() => {
    const box = logRef.current;
    if (!box || !newestId || !atNewest.current) return;
    box.scrollTop = box.scrollHeight;
  }, [newestId]);

  // A reply the server still had in flight keeps its key until it shows as
  // sent; then the same words again are a new reply (review r2, L1).
  const heldId = attempt?.messageId;
  const heldSent =
    Boolean(heldId) &&
    older.messages.some(
      (message) => message.id === heldId && message.deliveryState === "sent",
    );
  useEffect(() => {
    if (heldSent) onAttempt(null);
  }, [heldSent, onAttempt]);

  // Try again gives the board's place to Loading while the chat reads, so
  // focus goes to the chat's column rather than the page (review r5, M1).
  function retryRead() {
    columnRef.current?.focus();
    void threadQ.refetch();
  }

  if (!view) {
    // Loading, or why the chat could not load (its first read, or a later
    // 403 or 404). The column is the same `section` as the open chat's, so
    // React keeps the element, and the focus Try again gave it, from one
    // state to the next.
    const failed = threadQ.isError;
    const words = failed ? getApiErrorMessage(threadQ.error) : "";
    return (
      <>
        <section
          ref={columnRef}
          aria-label="Chat"
          aria-busy={failed ? undefined : true}
          tabIndex={-1}
          className={
            failed
              ? "flex min-w-0 flex-auto flex-col px-7 py-5 outline-none"
              : "border-ggc-line flex min-w-0 flex-auto flex-col gap-5 border-r px-7 py-5 outline-none"
          }
        >
          {!failed ? (
            <StateBlock
              variant="loading"
              shape="lines"
              count={6}
              label="Loading the chat"
            />
          ) : isRefusal(threadQ.error) ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {words}
            </p>
          ) : (
            <StateBlock
              variant="error"
              what="this chat"
              reason={words}
              onRetry={retryRead}
            />
          )}
        </section>
        {failed ? null : (
          <div className="w-[270px] flex-none px-5 py-6">
            <StateBlock
              variant="loading"
              shape="lines"
              count={3}
              label="Loading the member"
            />
          </div>
        )}
      </>
    );
  }

  const thread = view.thread;
  const name = chatName(thread);
  const { facts, waiting } = headerFacts(thread, now);
  const appOff = chatOn === false && thread.channel === "in_app";
  const paused = pausedUntil(thread, now);

  // ChatMenu ignores a pick while any change runs (`busy`), a menu opened
  // before the chat was marked read included (review r2, L2).
  async function pick(action: ChatMenuAction) {
    if (action === "block") {
      setBlockProblem(null);
      setBlockOpen(true);
      return;
    }
    setProblem(null);
    // Set before the call: the re-read after it shows the chat unread, and
    // that read must not mark it read again.
    if (action === "unread") keepUnread.current = true;
    try {
      await flag.mutateAsync({ action, reason: "" });
      onToast({ title: doneWords(action, name) });
    } catch (error) {
      const outcome = writeOutcome(error);
      // A refusal changed nothing; "may have saved" keeps the chat unread.
      if (action === "unread" && outcome.kind === "refused") {
        keepUnread.current = false;
      }
      if (outcome.kind === "unknown") await reread({ threadId });
      setProblem(outcome.words);
    }
  }

  async function confirmBlock(reason: string) {
    if (reason.length > ADMIN_V2_INBOX_BLOCK_REASON_MAX_LENGTH) {
      setBlockProblem(ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE);
      return;
    }
    setBlockProblem(null);
    try {
      await flag.mutateAsync({ action: "block", reason });
      setBlockOpen(false);
      onToast({ title: doneWords("block", name) });
    } catch (error) {
      const outcome = writeOutcome(error);
      if (outcome.kind === "unknown") await reread({ threadId });
      setBlockProblem(outcome.words);
    }
  }

  async function sendReply(text: string): Promise<boolean> {
    const words = text.trim();
    const requestId = requestIdFor(words, attempt);
    onAttempt({ text: words, requestId });
    setSendProblem(null);
    // The admin's own reply takes the log to the newest message.
    atNewest.current = true;
    try {
      const result = await send.mutateAsync({ text: words, requestId });
      if (result.deliveryState === "failed") {
        setSendProblem(NOT_SENT);
        return false;
      }
      // "pending" is a duplicate of a claim still in flight: if that call
      // fails, Try again must reuse this key, so it stays until the message
      // shows as sent (review r2, L1).
      onAttempt(
        result.deliveryState === "sent"
          ? null
          : { text: words, requestId, messageId: result.messageId },
      );
      onToast({
        title: result.deliveryState === "sent" ? "Reply sent" : "Reply sending",
      });
      return true;
    } catch (error) {
      const outcome = writeOutcome(error);
      if (outcome.kind === "unknown") {
        // No clear answer: read the chat again and say what it now shows.
        await reread({ threadId });
        const after = await threadQ.refetch();
        const failedRow = after.data?.messages.some(
          (row) =>
            row.direction === "outbound" &&
            row.deliveryState === "failed" &&
            row.body.trim() === words,
        );
        setSendProblem(failedRow ? NOT_SENT : NO_SEND_ANSWER);
      } else {
        setSendProblem(outcome.words);
      }
      return false;
    }
  }

  // Try again sends the same words with the same key. The failed message
  // then leaves the log, so focus goes to the reply box. Once it went out, the
  // same words still in the box are that reply: Send would deliver it a
  // second time under a new key, so the box empties (review r1, M1).
  async function retryReply(text: string) {
    const ok = await sendReply(text);
    if (ok) {
      setDraft((current) => (current.trim() === text.trim() ? "" : current));
    }
    document.getElementById(draftId)?.focus();
  }

  // With the last older page in, the button leaves: focus goes to the log
  // rather than the page (review r2, L5).
  async function showOlder() {
    await older.load();
    window.setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      logRef.current?.focus();
    }, 0);
  }

  function onLogScroll() {
    const box = logRef.current;
    if (!box) return;
    atNewest.current =
      box.scrollHeight - box.scrollTop - box.clientHeight <= NEWEST_SLACK_PX;
  }

  const lines = older.messages.map((message) => messageLine(message, name));

  return (
    <>
      <section
        ref={columnRef}
        aria-label={`Chat with ${name}`}
        tabIndex={-1}
        className="border-ggc-line bg-ggc-surface flex min-h-0 min-w-0 flex-auto flex-col gap-5 border-r px-7 pt-5 pb-6 outline-none"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-ggc-section-title text-ggc-ink m-0 font-bold [overflow-wrap:anywhere]">
                {name}
              </h2>
              {thread.following ? <StatusPill status="Following" /> : null}
              {thread.block ? <StatusPill status="Blocked" /> : null}
            </div>
            <p className="text-ggc-body text-ggc-ink-faint m-0">
              {facts.join(" · ")}
              {waiting ? (
                <>
                  {" · "}
                  <span className="text-ggc-warning font-medium whitespace-nowrap">
                    {waiting}
                  </span>
                </>
              ) : null}
            </p>
          </div>
          {mayWrite ? (
            <ChatMenu
              name={name}
              following={thread.following}
              alertsMuted={thread.alertsMuted}
              blocked={Boolean(thread.block)}
              canBlock={canBlockChannel(thread)}
              busy={writing}
              onPick={(action) => void pick(action)}
            />
          ) : null}
        </div>
        {problem ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {problem}
          </p>
        ) : null}
        {/* A read of this chat failed (its 10 s poll, or the read after a
            change): the messages below are the last ones read (review r4,
            M1). */}
        {threadQ.isRefetchError ? (
          <p role="status" className="text-ggc-body text-ggc-danger m-0">
            {`Could not refresh this chat. ${getApiErrorMessage(threadQ.error)}`}
          </p>
        ) : null}
        <div className="bg-ggc-line h-px flex-none" />
        {/* The one part that scrolls, so the reply box stays in view under
            it however long the chat grows (review r2, M1). Focusable, so the
            keyboard can scroll it too. */}
        <div
          ref={logRef}
          role="log"
          aria-label="Messages"
          tabIndex={0}
          onScroll={onLogScroll}
          className="focus-visible:outline-ggc-focus -mx-2 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 py-1 focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
        >
          {older.hasOlder ? (
            <div className="flex flex-col items-center gap-1">
              <Button
                variant="text"
                onClick={() => void showOlder()}
                // Not `disabled`: focus stays here while it reads (r2 L5).
                aria-disabled={older.loading || undefined}
              >
                {older.loading
                  ? "Loading older messages…"
                  : "Show older messages"}
              </Button>
              {older.problem ? (
                <span role="alert" className="text-ggc-caption text-ggc-danger">
                  {older.problem}
                </span>
              ) : null}
            </div>
          ) : null}
          <ol className="m-0 flex list-none flex-col gap-4 p-0">
            {lines.length === 0 ? (
              <li className="text-ggc-body text-ggc-ink-muted">
                No messages yet.
              </li>
            ) : (
              lines.map((line) => (
                <Message
                  key={line.id}
                  line={line}
                  threadId={threadId}
                  now={now}
                  retry={
                    mayWrite &&
                    !appOff &&
                    line.kind === "bubble" &&
                    line.delivery === "failed" &&
                    attempt !== null &&
                    attempt.text === line.text.trim()
                      ? () => void retryReply(attempt.text)
                      : null
                  }
                  busy={writing}
                />
              ))
            )}
          </ol>
        </div>
        {thread.block ? (
          <Notice tone="rule">
            {`Blocked by ${thread.block.byLabel} · ${formatDateTimeLine(thread.block.at)}. ${name} can’t send us messages until an admin unblocks them. Reason: ${thread.block.reason}`}
          </Notice>
        ) : null}
        {paused ? (
          <Notice tone="rule">
            {`Member messages in the app are paused until ${formatDateTimeLine(paused)}. ${name} can write again after that.`}
          </Notice>
        ) : null}
        {!mayWrite ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            You can read this chat. Replying needs the Support role or the
            “Reply in customer inbox” permission.
          </p>
        ) : appOff ? (
          <div className="rounded-ggc-xl bg-ggc-subtle flex flex-col gap-0.5 px-4 py-3">
            <span className="text-ggc-body text-ggc-ink font-bold">
              Replies in the app are off
            </span>
            <span className="text-ggc-body text-ggc-ink-muted">
              You can reply once in-app chat is switched back on. The team
              switches it on the server.
            </span>
          </div>
        ) : (
          <>
            <AiDraftBox
              threadId={threadId}
              mayWrite={mayWrite}
              latestCustomerMessageId={latestCustomerMessageId(older.messages)}
              onUse={(text) => {
                setDraft(text);
                document.getElementById(draftId)?.focus();
              }}
            />
            <Composer
              draftId={draftId}
              draft={draft}
              setDraft={setDraft}
              thread={thread}
              writing={writing}
              onSend={sendReply}
              problem={sendProblem}
            />
          </>
        )}
      </section>
      <MemberColumn
        view={view}
        name={name}
        mayWrite={mayWrite}
        mayLookUp={mayLookUp}
        onToast={onToast}
      />
      <ConfirmDialog
        open={blockOpen}
        title={`Block ${name}?`}
        consequence={`${name} can’t send us messages until an admin unblocks them. Their chats stay here.`}
        confirmLabel={`Block ${name}`}
        tone="danger"
        reason={{ required: true, label: "Why are you blocking this member?" }}
        busy={flag.isPending}
        error={blockProblem}
        onConfirm={(reason) => void confirmBlock(reason)}
        onCancel={() => setBlockOpen(false)}
      />
    </>
  );
}
