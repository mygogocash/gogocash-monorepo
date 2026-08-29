"use client";

import { useCallback, useEffect, useState } from "react";
import { usePermissions } from "@/hooks/usePermissions";
import apiClient, {
  type CustomerInboxThread,
  type CustomerInboxThreadDetail,
} from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

export default function CustomerInboxPanel() {
  const { can } = usePermissions();
  const canSend = can("inbox:manage");
  const [threads, setThreads] = useState<CustomerInboxThread[]>([]);
  const [active, setActive] = useState<CustomerInboxThreadDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [linkUserId, setLinkUserId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async () => {
    const rows = await apiClient.listCustomerInbox();
    setThreads(rows);
  }, []);

  // Inlined rather than calling `loadList()`: that helper's setState is what
  // `react-hooks/set-state-in-effect` refuses. Same async-IIFE-with-cancel
  // flag as MarketAvailabilityPanel.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = await apiClient.listCustomerInbox();
        if (!cancelled) setThreads(rows);
      } catch (err: unknown) {
        if (!cancelled) setError(getApiErrorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function openThread(id: string) {
    setError(null);
    try {
      const detail = await apiClient.getCustomerInboxThread(id);
      setActive(detail);
      setDraft("");
      setLinkUserId("");
    } catch (err) {
      setError(getApiErrorMessage(err));
    }
  }

  async function link() {
    if (!active || !canSend) return;
    setBusy(true);
    setError(null);
    try {
      const detail = await apiClient.linkCustomerInboxThread(
        active.thread.id,
        linkUserId.trim(),
      );
      setActive(detail);
      await loadList();
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!active || !canSend) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.sendCustomerInboxReply(active.thread.id, draft);
      await openThread(active.thread.id);
      await loadList();
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(16rem,20rem)_1fr]">
      <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {threads.length === 0 ? (
            <li className="p-4 text-sm text-gray-500">No threads yet.</li>
          ) : (
            threads.map((thread) => (
              <li key={thread.id}>
                <button
                  type="button"
                  onClick={() => void openThread(thread.id)}
                  className="w-full px-4 py-3 text-left text-sm hover:bg-gray-50 dark:hover:bg-white/[0.04]"
                >
                  <div className="font-medium text-gray-900 dark:text-white">
                    {thread.channel === "line_oa" ? "LINE OA" : "Messenger"}
                  </div>
                  <div className="truncate text-gray-500">
                    {thread.channelUserId}
                  </div>
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
      <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
        {error ? (
          <p className="mb-3 text-sm text-red-600" role="alert">
            {error}
          </p>
        ) : null}
        {!active ? (
          <p className="text-sm text-gray-500">Select a thread.</p>
        ) : (
          <>
            <p className="mb-2 text-xs text-gray-500">
              {active.thread.linked
                ? `Linked ${active.thread.linkedHow ?? ""} ${active.thread.gogocashUserId ?? ""}`
                : "Not linked — FAQ only, no wallet numbers"}
              {active.thread.channel === "messenger" &&
              active.thread.messagingWindowEndsAt
                ? ` · Messenger window until ${active.thread.messagingWindowEndsAt}`
                : ""}
            </p>
            {active.snapshot.linked ? (
              <p className="mb-3 text-xs text-gray-500">
                Country {active.snapshot.country ?? "—"} · Open missing orders{" "}
                {active.snapshot.openMissingOrders} · Last conversion{" "}
                {active.snapshot.lastConversion?.status || "none"}
              </p>
            ) : null}
            {canSend && !active.thread.linked ? (
              <div className="mb-3 flex gap-2">
                <input
                  className="flex-1 rounded-lg border border-gray-200 px-2 py-1 text-sm dark:border-gray-600 dark:bg-transparent"
                  placeholder="GoGoCash user id"
                  value={linkUserId}
                  onChange={(event) => setLinkUserId(event.target.value)}
                />
                <button
                  type="button"
                  disabled={busy || !linkUserId.trim()}
                  onClick={() => void link()}
                  className="rounded-lg border border-gray-300 px-3 py-1 text-sm dark:border-gray-600"
                >
                  Link
                </button>
              </div>
            ) : null}
            <div className="mb-4 max-h-80 space-y-2 overflow-y-auto">
              {active.messages.map((message) => (
                <div
                  key={message.id}
                  className={
                    message.direction === "inbound"
                      ? "rounded-lg bg-gray-50 p-2 text-sm dark:bg-white/[0.04]"
                      : "rounded-lg bg-gray-100 p-2 text-sm dark:bg-white/[0.06]"
                  }
                >
                  <div className="text-xs text-gray-400">
                    {message.direction}
                  </div>
                  <div className="whitespace-pre-wrap text-gray-900 dark:text-white">
                    {message.body}
                  </div>
                </div>
              ))}
            </div>
            {canSend ? (
              <>
                <textarea
                  className="mb-3 w-full rounded-lg border border-gray-200 p-2 text-sm dark:border-gray-600 dark:bg-transparent"
                  rows={4}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="Type a reply. Agent drafts land here in a later slice."
                />
                <button
                  type="button"
                  disabled={busy || !draft.trim()}
                  onClick={() => void send()}
                  className="rounded-lg bg-gray-900 px-3 py-2 text-sm text-white disabled:opacity-50 dark:bg-white dark:text-gray-900"
                >
                  Send
                </button>
              </>
            ) : (
              <p className="text-sm text-gray-500">Read-only.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
