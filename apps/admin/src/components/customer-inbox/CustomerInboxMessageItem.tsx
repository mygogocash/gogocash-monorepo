"use client";

import Link from "next/link";
import type { SupportChannel } from "@gogocash/contracts";

import type { CustomerInboxMessage } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/dateFormat";

import {
  CONTEXT_TYPE_LABELS,
  DELIVERY_KIND_LABELS,
  MESSAGE_KIND_LABELS,
  OUTCOME_LABELS,
  TOPIC_LABELS,
  deliveryStateLabel,
  formatContextAmount,
  messageAuthorLabel,
  messageKind,
} from "./customerInboxModel";

/**
 * One message in the staff thread view.
 *
 * Member text is untrusted (plan T10): it is only ever rendered as a React
 * text node — no `dangerouslySetInnerHTML`, no Markdown, and no auto-linking,
 * so a pasted URL stays inert text staff can copy but not click.
 */
export default function CustomerInboxMessageItem({
  message,
  channel,
  userHref,
}: {
  message: CustomerInboxMessage;
  channel: SupportChannel;
  userHref: string | null;
}) {
  const kind = messageKind(message);
  const author = messageAuthorLabel(message, channel);
  const when = formatDateTime(message.createdAt);

  if (kind === "system" || kind === "auto_reply" || kind === "csat_prompt") {
    return (
      <li className="px-2 py-1 text-center" data-kind={kind}>
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          <span className="font-medium">{MESSAGE_KIND_LABELS[kind]}</span>
          {" · "}
          {when}
        </p>
        <p className="text-head-sm break-words whitespace-pre-wrap text-gray-600 dark:text-gray-400">
          {message.body}
        </p>
      </li>
    );
  }

  if (kind === "context" && message.context) {
    const { context } = message;
    const snapshot = context.snapshot;
    const amount = formatContextAmount(snapshot);
    return (
      <li data-kind={kind}>
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-white/[0.02]">
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {author} attached a record · {when}
          </p>
          <p className="text-head-sm font-medium text-gray-900 dark:text-white">
            {CONTEXT_TYPE_LABELS[context.type] ?? context.type}
          </p>
          <dl className="text-head-sm-desc mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-gray-600 dark:text-gray-400">
            {snapshot?.shop_name ? (
              <>
                <dt>Shop</dt>
                <dd className="break-words">{snapshot.shop_name}</dd>
              </>
            ) : null}
            <dt>Status</dt>
            <dd>{snapshot?.source_status ?? "Not recorded"}</dd>
            {amount ? (
              <>
                <dt>Amount</dt>
                <dd>{amount}</dd>
              </>
            ) : null}
            {snapshot?.occurred_at ? (
              <>
                <dt>Date</dt>
                <dd>{formatDate(snapshot.occurred_at)}</dd>
              </>
            ) : null}
            <dt>Record id</dt>
            <dd className="break-all">{context.refId}</dd>
          </dl>
          {userHref ? (
            <Link
              href={userHref}
              className="text-head-sm-desc text-brand-500 dark:text-brand-400 mt-2 inline-block font-medium hover:underline"
            >
              Open user page
            </Link>
          ) : null}
        </div>
      </li>
    );
  }

  if (kind === "topic" || kind === "self_serve_outcome") {
    const summary =
      kind === "topic"
        ? `${MESSAGE_KIND_LABELS.topic}: ${
            message.topic ? TOPIC_LABELS[message.topic] : message.body
          }`
        : message.outcome
          ? OUTCOME_LABELS[message.outcome]
          : message.body;
    return (
      <li data-kind={kind}>
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          {author} · {when}
        </p>
        <p className="text-head-sm inline-block rounded-lg border border-gray-200 bg-gray-50 px-2 py-1 text-gray-900 dark:border-gray-800 dark:bg-white/[0.02] dark:text-white">
          {summary}
        </p>
      </li>
    );
  }

  const deliveryState = deliveryStateLabel(message);
  const deliveryKind =
    message.direction === "outbound" && message.deliveryKind
      ? DELIVERY_KIND_LABELS[message.deliveryKind]
      : null;
  const inbound = message.direction === "inbound";
  return (
    <li data-kind="text">
      <div
        className={
          inbound
            ? "rounded-lg border border-gray-200 bg-gray-50 p-2 dark:border-gray-800 dark:bg-white/[0.02]"
            : "ml-6 rounded-lg border border-gray-200 bg-white p-2 dark:border-gray-800 dark:bg-white/[0.03]"
        }
      >
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          {author} · {when}
          {deliveryKind ? ` · ${deliveryKind}` : ""}
          {deliveryState ? (
            <span
              className={
                message.deliveryState === "failed"
                  ? "font-medium text-red-600 dark:text-red-300"
                  : "font-medium text-amber-700 dark:text-amber-600"
              }
            >
              {` · ${deliveryState}`}
            </span>
          ) : null}
        </p>
        <p className="text-head-sm break-words whitespace-pre-wrap text-gray-900 dark:text-white">
          {message.body}
        </p>
      </div>
    </li>
  );
}
