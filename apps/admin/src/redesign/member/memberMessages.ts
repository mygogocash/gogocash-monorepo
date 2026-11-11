import {
  ADMIN_V2_MEMBER_MESSAGE_CHANNELS,
  type AdminV2MemberMessage,
  type AdminV2MemberMessageChannel,
  type AdminV2MemberMessageOutcome,
  type AdminV2MemberMessagesQuery,
} from "@gogocash/contracts";

import type { StatusTone } from "../ui/statusTones";

/**
 * #5723 slice 2.4: the member's Messages tab in words, from
 * `GET /admin/members/:userId/messages`. One line per ledger row: the event
 * by the API catalog's name, the channel, one status that reads the email
 * provider's report over our own "sent", and the start of the provider id.
 */

const CHANNEL_WORDS: Readonly<Record<AdminV2MemberMessageChannel, string>> = {
  email: "Email",
  push: "Push",
  line: "LINE",
  in_app: "In-app",
};

/** The Channel filter: All channels, then each channel the API takes. */
export const CHANNEL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "All channels" },
  ...ADMIN_V2_MEMBER_MESSAGE_CHANNELS.map((channel) => ({
    value: channel,
    label: CHANNEL_WORDS[channel],
  })),
];

export type MessageStatus = {
  label: string;
  tone: StatusTone;
  sub: string | null;
};

/** The provider's report on a sent email, most telling first (the contract's order). */
const OUTCOME_STATUS: Readonly<
  Record<AdminV2MemberMessageOutcome, MessageStatus>
> = {
  complained: {
    label: "Marked as spam",
    tone: "danger",
    sub: "Delivered, then reported as spam",
  },
  bounced: {
    label: "Bounced",
    tone: "danger",
    sub: "The address did not take it",
  },
  suppressed: {
    label: "Not delivered",
    tone: "danger",
    sub: "The address is on the provider's suppression list",
  },
  failed: {
    label: "Not delivered",
    tone: "danger",
    sub: "The provider could not send it",
  },
  delivered: { label: "Delivered", tone: "positive", sub: null },
  delayed: {
    label: "Delayed",
    tone: "warning",
    sub: "The provider is still trying",
  },
};

/**
 * Why a failed email was not sent (`EmailProviderErrorKind` on the API).
 * `network`, `provider_error` and `no_message_id` do not prove it was not
 * delivered, so they say it may still have arrived.
 */
const ERROR_KIND_WORDS: Readonly<Record<string, string>> = {
  rate_limited: "The email provider was busy (rate limited)",
  quota_exceeded: "The email quota was used up",
  provider_error: "The email provider had an error; it may still have arrived",
  network: "No answer from the email provider; it may still have arrived",
  rejected: "The email provider refused it",
  not_configured: "Email is not set up on the server",
  no_message_id: "The provider gave no message ID; it may still have arrived",
  internal: "It failed on our side before sending",
};

const FAILED_WORDS: Readonly<
  Partial<Record<AdminV2MemberMessageChannel, string>>
> = {
  push: "No device took it",
  line: "LINE did not take it",
};

/** One status for the row: the provider's report wins over our own outcome. */
export function messageStatus(row: AdminV2MemberMessage): MessageStatus {
  if (row.outcome && OUTCOME_STATUS[row.outcome]) {
    return OUTCOME_STATUS[row.outcome];
  }
  if (row.status === "failed") {
    const kind = row.errorKind?.trim() ?? "";
    return {
      label: "Not sent",
      tone: "danger",
      sub: kind
        ? (ERROR_KIND_WORDS[kind] ?? kind)
        : (FAILED_WORDS[row.channel] ?? null),
    };
  }
  if (row.status === "claimed") {
    return {
      label: "No answer",
      tone: "warning",
      sub: "Sending started; no outcome was recorded",
    };
  }
  return {
    label: "Sent",
    tone: "positive",
    sub: row.channel === "email" ? "No delivery report yet" : null,
  };
}

export type MessageLine = {
  id: string;
  /** The catalog's name, or the stored key when the catalog no longer has it. */
  title: string;
  /** The key under the name; null when the title already is the key. */
  eventKey: string | null;
  channel: string;
  /** When the row was written, ISO, for the kit's DateTimeCell. */
  at: string;
  status: MessageStatus;
  providerId: string | null;
};

/** One table line per row, in the order the API sent them (newest first). */
export function messageLines(
  rows: readonly AdminV2MemberMessage[],
): MessageLine[] {
  return rows.map((row) => {
    const label = row.eventLabel?.trim() ?? "";
    return {
      id: row.id,
      title: label || row.event,
      eventKey: label ? row.event : null,
      channel: CHANNEL_WORDS[row.channel] ?? row.channel,
      at: row.at,
      status: messageStatus(row),
      providerId: row.providerIdShort,
    };
  });
}

/** The read's query; All channels (or anything the API does not take) sends none. */
export function messagesQuery(filter: {
  channel: string;
  page: number;
  limit: number;
}): AdminV2MemberMessagesQuery {
  const channel = (ADMIN_V2_MEMBER_MESSAGE_CHANNELS as readonly string[]).find(
    (value) => value === filter.channel,
  ) as AdminV2MemberMessageChannel | undefined;
  return {
    ...(channel ? { channel } : {}),
    page: filter.page,
    limit: filter.limit,
  };
}
