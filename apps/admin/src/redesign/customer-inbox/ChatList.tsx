"use client";

import type { AdminV2InboxThread } from "@gogocash/contracts";
import { useRef, type ReactNode } from "react";

import Button from "../ui/Button";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  chatName,
  isUnlinked,
  previewWords,
  rowTime,
  viewLabel,
  type InboxView,
} from "./inboxModel";

/** Why the list no longer polls (see `paused`). */
export type ListPause = "pages" | "search";

type Props = {
  view: InboxView;
  rows: readonly AdminV2InboxThread[];
  /**
   * The list has not answered yet. Its list container is `aria-busy`
   * meanwhile, not the search box or the open chat (review r5, L3).
   */
  loading: boolean;
  /**
   * The list's first read for this view and search failed, so the column
   * says why instead of rows (board 1L). With `retry` it is Could not load
   * with Try again; without (a refusal, or the search's own problem) the
   * server's words alone. The title, the search box and the open chat stay
   * (review r4, M2).
   */
  failure: { words: string; retry: (() => void) | null } | null;
  /** The search box's id, so Clear filters can hand focus back to it. */
  searchId: string;
  searchText: string;
  onSearchText: (text: string) => void;
  /** The search's own problem ("Search with 1 to 100 characters."). */
  searchProblem: string | null;
  searching: boolean;
  openId: string | null;
  onOpen: (threadId: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  /** Reads the next page; settles once it is in. */
  onMore: () => Promise<unknown>;
  /** Why Show more chats did not load, said under the chats (review r4, M1). */
  moreProblem: string | null;
  /**
   * Why the list's last read failed (a poll or Refresh list) while its chats
   * stay on screen (review r4, M1).
   */
  refreshProblem: string | null;
  /**
   * Why the list no longer polls: more than one page is loaded (an infinite
   * query re-reads every page it holds), or the search ran past the server's
   * time cap. The column says so and offers Refresh list (review r1, L6; r4,
   * M1).
   */
  paused: ListPause | null;
  refreshing: boolean;
  onRefresh: () => void;
  now: number;
};

const PAUSED_WORDS: Record<ListPause, string> = {
  pages: "This list stops updating while more chats are shown.",
  search: "This list stops updating until the search changes.",
};

/** The list's words when it has no chat, per view. */
function emptyWords(view: InboxView, searching: boolean): string {
  if (searching) return "No chat matches this search.";
  if (view === "waiting") return "No one is waiting.";
  return "No chats here yet.";
}

function Row({
  thread,
  view,
  open,
  onOpen,
  now,
}: {
  thread: AdminV2InboxThread;
  view: InboxView;
  open: boolean;
  onOpen: (threadId: string) => void;
  now: number;
}) {
  const name = chatName(thread);
  const preview = previewWords(thread);
  const time = rowTime(thread, view, now);
  const waitingClock = view === "waiting";
  const pills: ReactNode[] = [];
  if (thread.following) {
    pills.push(<StatusPill key="following" status="Following" slim />);
  }
  if (thread.alertsMuted) {
    pills.push(<StatusPill key="muted" status="Muted" slim />);
  }
  if (thread.block) {
    pills.push(<StatusPill key="blocked" status="Blocked" slim />);
  }
  return (
    <li>
      <button
        type="button"
        aria-current={open ? "true" : undefined}
        onClick={() => onOpen(thread.id)}
        className={`rounded-ggc-lg font-ggc text-ggc-body text-ggc-ink focus-visible:outline-ggc-focus mx-2 flex w-[calc(100%-1rem)] flex-col gap-0.5 border-0 px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] ${
          open
            ? "bg-ggc-surface shadow-ggc-selected"
            : "hover:bg-ggc-subtle bg-transparent"
        }`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{name}</span>
          {isUnlinked(thread) ? (
            <span className="text-ggc-caption text-ggc-ink-faint whitespace-nowrap">
              Not linked
            </span>
          ) : null}
          {pills}
          <span className="flex-auto" />
          <span
            className={`text-ggc-caption whitespace-nowrap tabular-nums ${
              waitingClock
                ? "text-ggc-warning font-medium"
                : "text-ggc-ink-faint"
            }`}
          >
            {time}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={`flex-auto truncate ${
              thread.unread ? "text-ggc-ink font-bold" : "text-ggc-ink-muted"
            }`}
          >
            {preview || "No message yet"}
          </span>
          {thread.unread ? (
            <span
              className="rounded-ggc-pill bg-ggc-accent size-2 flex-none"
              aria-hidden="true"
            />
          ) : null}
          {thread.unread ? <span className="sr-only">Unread</span> : null}
        </span>
      </button>
    </li>
  );
}

/**
 * The chat list (boards 1A to 1M, left): the lighter grey column with the
 * view's title, the search box and one row per chat. Unread is the message in
 * bold with a green dot, never a bold name (owner, 24 Oct).
 */
export default function ChatList({
  view,
  rows,
  loading,
  failure,
  searchId,
  searchText,
  onSearchText,
  searchProblem,
  searching,
  openId,
  onOpen,
  hasMore,
  loadingMore,
  onMore,
  moreProblem,
  refreshProblem,
  paused,
  refreshing,
  onRefresh,
  now,
}: Props) {
  const title = viewLabel(view);
  const listRef = useRef<HTMLUListElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  // Show more chats stays focusable while it reads (a disabled button drops
  // focus to the page). With the last page in, the button leaves, so focus
  // goes to the first new chat (review r2, L5).
  async function showMore() {
    if (loadingMore) return;
    const before = rows.length;
    await onMore();
    window.setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      const chats =
        listRef.current?.querySelectorAll<HTMLButtonElement>("li > button");
      if (!chats || chats.length === 0) return;
      (chats[before] ?? chats[chats.length - 1])?.focus();
    }, 0);
  }

  let body: ReactNode;
  if (loading) {
    body = (
      <div className="px-4">
        <StateBlock
          variant="loading"
          shape="lines"
          count={6}
          label="Loading chats"
        />
      </div>
    );
  } else if (failure) {
    const retry = failure.retry;
    body = retry ? (
      <div className="px-4">
        <StateBlock
          variant="error"
          what="the chats"
          reason={failure.words}
          onRetry={() => {
            // The board gives way to Loading while the list reads again, so
            // focus goes to the column's title rather than the page (review
            // r5, M1).
            titleRef.current?.focus();
            retry();
          }}
        />
      </div>
    ) : (
      <p role="alert" className="text-ggc-body text-ggc-danger m-0 px-6 py-2">
        {failure.words}
      </p>
    );
  } else if (rows.length === 0) {
    body = (
      <p className="text-ggc-body text-ggc-ink-muted m-0 px-6 py-2">
        {emptyWords(view, searching)}
      </p>
    );
  } else {
    body = (
      <ul
        ref={listRef}
        aria-label={`${title} chats`}
        className="m-0 flex list-none flex-col gap-0.5 p-0"
      >
        {rows.map((thread) => (
          <Row
            key={thread.id}
            thread={thread}
            view={view}
            open={thread.id === openId}
            onOpen={onOpen}
            now={now}
          />
        ))}
      </ul>
    );
  }
  return (
    <div className="bg-ggc-chat-list flex min-h-0 w-[300px] flex-none flex-col gap-0.5 pb-3">
      <h2
        ref={titleRef}
        tabIndex={-1}
        className="text-ggc-card-title text-ggc-ink m-0 px-6 pt-4 pb-2.5 font-bold outline-none"
      >
        {title}
      </h2>
      <div className="px-4 pb-2">
        <FormField
          id={searchId}
          label="Search chats"
          hideLabel
          type="search"
          icon="search"
          placeholder="Search chats"
          value={searchText}
          onChange={(event) => onSearchText(event.target.value)}
          state={searchProblem ? "invalid" : "default"}
          help={searchProblem ?? undefined}
        />
      </div>
      {(paused || refreshProblem) && !loading && !failure ? (
        <div className="text-ggc-caption text-ggc-ink-muted flex flex-wrap items-center gap-x-2 px-6 pb-1">
          {refreshProblem ? (
            <span role="status" className="text-ggc-danger">
              {refreshProblem}
            </span>
          ) : null}
          {paused ? <span>{PAUSED_WORDS[paused]}</span> : null}
          <Button
            variant="text"
            onClick={() => {
              if (!refreshing) onRefresh();
            }}
            // Not `disabled`: focus stays here while it reads (r2 L5).
            aria-disabled={refreshing || undefined}
          >
            {refreshing ? "Refreshing…" : "Refresh list"}
          </Button>
        </div>
      ) : null}
      {/* The chats scroll on their own under the title and the search
          (review r2, M1). Only this list container is busy while the list
          reads: never the search box or the open chat (review r5, L3). */}
      <div
        aria-busy={loading || undefined}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {body}
        {moreProblem && !loading && !failure ? (
          <p
            role="alert"
            className="text-ggc-caption text-ggc-danger m-0 px-6 pt-2"
          >
            {moreProblem}
          </p>
        ) : null}
        {hasMore && !loading && !failure ? (
          <div className="px-6 pt-2">
            <Button
              variant="text"
              onClick={() => void showMore()}
              aria-disabled={loadingMore || undefined}
            >
              {loadingMore ? "Loading more chats…" : "Show more chats"}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
