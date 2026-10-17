import {
  supportMessageLengthBand,
  type ChatEntryPoint,
  type SupportChatTopic,
  type SupportMessageFailureCode,
  type SupportSelfServeOutcome,
} from "@gogocash/analytics-schema";

import { trackClientEvent } from "@mobile/analytics/bus";
import type { SupportOutboxPayload } from "@mobile/chat/supportChatResource";

/*
 * Typed producers for the support thread (in-app support chat plan §15).
 * Payloads are enums, booleans and bands only: never the message text, a
 * claim or withdrawal id, a shop name, a path, or the raw `?src=` value.
 * Consent gating is the bus's own.
 */

export function trackSupportChatOpened(args: {
  readonly entryPoint: ChatEntryPoint;
  readonly hasContext: boolean;
}): void {
  trackClientEvent("support_chat_opened", {
    entry_point: args.entryPoint,
    has_context: args.hasContext,
  });
}

/** Characters as the member sees them (code points), matching the API's cap. */
function characterCount(text: string): number {
  return Array.from(text.trim()).length;
}

export function trackSupportMessageSent(args: {
  readonly payload: SupportOutboxPayload;
  readonly isRetry: boolean;
}): void {
  const { payload } = args;
  trackClientEvent("support_message_sent", {
    kind: payload.kind,
    ...(payload.kind === "text"
      ? { length_band: supportMessageLengthBand(characterCount(payload.body)) }
      : {}),
    has_attachment: false,
    is_retry: args.isRetry,
  });
}

export function trackSupportMessageFailed(code: SupportMessageFailureCode): void {
  trackClientEvent("support_message_failed", { error_code: code });
}

export function trackSupportTopicSelected(topic: SupportChatTopic): void {
  trackClientEvent("support_topic_selected", { topic });
}

export function trackSupportSelfServeOutcome(args: {
  readonly topic: SupportChatTopic;
  readonly outcome: SupportSelfServeOutcome;
}): void {
  trackClientEvent("support_self_serve_outcome", {
    topic: args.topic,
    outcome: args.outcome,
  });
}
