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

type Props = {
  view: InboxView;
  rows: readonly AdminV2InboxThread[];
  /** The list has not answered yet. */
  loading: boolean;
  /** What the list column says instead of rows: a search refusal or timeout. */
  problem: string | null;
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
  /**
   * More than one page is loaded, so the list no longer polls (an infinite
   * query re-reads every page it holds). The column says so and offers
   * Refresh (review r1, L6).
   */
  paused: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  now: number;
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
  problem,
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
  paused,
  refreshing,
  onRefresh,
  now,
}: Props) {
  const title = viewLabel(view);
  const listRef = useRef<HTMLUListElement>(null);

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
  } else if (problem) {
    body = (
      <p role="alert" className="text-ggc-body text-ggc-danger m-0 px-6 py-2">
        {problem}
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
      <h2 className="text-ggc-card-title text-ggc-ink m-0 px-6 pt-4 pb-2.5 font-bold">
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
      {paused && !loading && !problem ? (
        <div className="text-ggc-caption text-ggc-ink-muted flex flex-wrap items-center gap-x-2 px-6 pb-1">
          <span>This list stops updating while more chats are shown.</span>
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
          (review r2, M1). */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {body}
        {hasMore && !loading && !problem ? (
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
