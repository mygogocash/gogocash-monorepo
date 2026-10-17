import { isChatEntryPoint, type ChatEntryPoint } from "@gogocash/analytics-schema";
import {
  SUPPORT_CONTEXT_TYPES,
  type HiddenLiveFeatureState,
  type MemberThreadState,
  type SupportChatMemberMessage,
  type SupportContextType,
} from "@gogocash/contracts";

import type { SupportOutboxEntry } from "@mobile/chat/supportChatResource";
import type { CustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";

/*
 * Links into the member's support thread and the Activity tab's Messages
 * segment (in-app support chat plan §8.2, §10.1, §15; S13). Pure: no React,
 * no network, no runtime import from the app, so the login redirect guard can
 * use it without an import cycle.
 *
 * - Contextual entries open `/wallet/support?src=<entry>&context=<kind>:<id>`.
 * - `?src=` is only ever read back as a `CHAT_ENTRY_POINTS` value: the raw
 *   string never reaches analytics.
 * - A login round trip keeps only these allowlisted, re-validated parameters
 *   on `/wallet` and `/wallet/support`; every other callback still drops its
 *   query (the path alone is the contract). `?context=` is never one of them:
 *   the record id would ride in `/login?callbackUrl=`, which analytics, logs
 *   and the LINE Login `redirect_uri` all see. The route holds it instead
 *   (`supportChatContextHandoff`).
 */

const SUPPORT_THREAD_PATH = "/wallet/support";
const ACTIVITY_HUB_PATH = "/wallet";

const CONTEXT_PATTERN = /^([a-z_]+):([a-f0-9]{24})$/i;
const OBJECT_ID = /^[a-f0-9]{24}$/i;

export type SupportDeepLinkContext = {
  readonly type: SupportContextType;
  /** The claim's or withdrawal's ObjectId, lower-cased. */
  readonly ref_id: string;
};

function firstParam(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

function isSupportContextType(value: string): value is SupportContextType {
  return (SUPPORT_CONTEXT_TYPES as readonly string[]).includes(value);
}

/** `missing_order:<ObjectId>` / `withdrawal:<ObjectId>`, else null. */
export function parseSupportContextParam(value: unknown): SupportDeepLinkContext | null {
  const raw = firstParam(value)?.trim();
  if (!raw) return null;
  const match = CONTEXT_PATTERN.exec(raw);
  if (!match) return null;
  const type = match[1].toLowerCase();
  if (!isSupportContextType(type)) return null;
  return { type, ref_id: match[2].toLowerCase() };
}

function formatSupportContextParam(context: SupportDeepLinkContext): string {
  return `${context.type}:${context.ref_id}`;
}

/** A context for a record id, or null when the id is not an ObjectId. */
export function supportContextFor(
  type: SupportContextType,
  id: string | null | undefined,
): SupportDeepLinkContext | null {
  return typeof id === "string" && OBJECT_ID.test(id)
    ? { type, ref_id: id.toLowerCase() }
    : null;
}

/**
 * A withdrawal row in the Activity list carries `wd-<ObjectId>` (see
 * `walletTransactions`); anything else (an earn row, an index fallback) has
 * no withdrawal to talk about.
 */
export function supportContextForWalletRow(row: {
  readonly id: string;
  readonly kind: string;
}): SupportDeepLinkContext | null {
  if (row.kind !== "withdraw" || !row.id.startsWith("wd-")) return null;
  return supportContextFor("withdrawal", row.id.slice(3));
}

/** The thread, with where the member came from and (optionally) what about. */
export function supportChatHref({
  context = null,
  src,
}: {
  readonly src: ChatEntryPoint;
  readonly context?: SupportDeepLinkContext | null;
}): string {
  const query = [`src=${src}`];
  if (context) query.push(`context=${formatSupportContextParam(context)}`);
  return `${SUPPORT_THREAD_PATH}?${query.join("&")}`;
}

// ── Login round trip ─────────────────────────────────────────────────────

/** Returns the canonical value to keep, or null to drop the parameter. */
type QueryRule = readonly [param: string, accept: (value: string) => string | null];

const keepEntryPoint = (value: string): string | null =>
  isChatEntryPoint(value) ? value : null;

const CALLBACK_QUERY_RULES: Readonly<Record<string, readonly QueryRule[]>> = {
  [ACTIVITY_HUB_PATH]: [
    ["tab", (value) => (value === "messages" ? value : null)],
    ["src", keepEntryPoint],
  ],
  [SUPPORT_THREAD_PATH]: [["src", keepEntryPoint]],
};

function buildAllowedQuery(pathname: string, read: (param: string) => string | undefined): string {
  const rules = CALLBACK_QUERY_RULES[pathname];
  if (!rules) return "";
  const kept: string[] = [];
  for (const [param, accept] of rules) {
    const raw = read(param);
    const value = raw === undefined ? null : accept(raw.trim());
    if (value !== null) kept.push(`${param}=${value}`);
  }
  return kept.length > 0 ? `?${kept.join("&")}` : "";
}

function decodeQueryPart(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/**
 * The allowlisted query of a callback path (`"?a=b&c=d"`, or `""`), for
 * `sanitizeCallbackPath`. `pathname` is the normalized path; `value` is the
 * raw callback, query included. The first occurrence of a parameter wins and
 * every kept value is re-validated, so nothing else survives a login.
 */
export function chatCallbackQuery(pathname: string, value: string): string {
  if (!CALLBACK_QUERY_RULES[pathname]) return "";
  const withoutHash = value.split("#")[0] ?? "";
  const start = withoutHash.indexOf("?");
  if (start < 0) return "";
  const params = new Map<string, string>();
  for (const pair of withoutHash.slice(start + 1).split("&")) {
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const key = decodeQueryPart(pair.slice(0, separator));
    const raw = decodeQueryPart(pair.slice(separator + 1));
    if (key === undefined || raw === undefined || params.has(key)) continue;
    params.set(key, raw);
  }
  return buildAllowedQuery(pathname, (param) => params.get(param));
}

/**
 * Where a route sends a signed-out member back to after login: its path plus
 * its own allowlisted params (from `useLocalSearchParams`). A `?context=` is
 * not among them; hold it with `holdSupportContextForLogin`.
 */
export function chatReturnPath(
  pathname: typeof ACTIVITY_HUB_PATH | typeof SUPPORT_THREAD_PATH,
  params: Readonly<Record<string, unknown>>,
): string {
  return `${pathname}${buildAllowedQuery(pathname, (param) => firstParam(params[param]))}`;
}

// ── Entry gate ───────────────────────────────────────────────────────────

/**
 * Contextual entries (Me, FAQs, claim and withdrawal detail) show only in the
 * v2 shell, with `EXPO_PUBLIC_ENABLE_SUPPORT_CHAT` on and the market's
 * `feature.support_chat` slot live. A slot the market has not answered yet is
 * its compiled default (hidden), so an entry never flashes in and out.
 */
export function resolveSupportChatEntryEnabled({
  feature,
  flagEnabled,
  shellVariant,
}: {
  readonly shellVariant: CustomerShellVariant;
  readonly flagEnabled: boolean;
  readonly feature: HiddenLiveFeatureState | undefined;
}): boolean {
  return shellVariant === "v2" && flagEnabled && feature === "live";
}

// ── Attaching a linked context ───────────────────────────────────────────

function sameContext(
  a: { readonly type: string; readonly ref_id: string },
  b: SupportDeepLinkContext,
): boolean {
  return a.type === b.type && a.ref_id.toLowerCase() === b.ref_id;
}

/**
 * A `?context=` link attaches its card once: not when the same card is still
 * waiting to send, and not when it is already the conversation's newest
 * context on an open thread (a second tap on the same entry). A closed thread,
 * or a newer card about something else, gets it again.
 */
export function shouldAttachLinkedContext({
  items,
  outbox,
  state,
  target,
}: {
  readonly items: readonly SupportChatMemberMessage[];
  readonly outbox: readonly SupportOutboxEntry[];
  readonly state: MemberThreadState | null;
  readonly target: SupportDeepLinkContext;
}): boolean {
  for (const entry of outbox) {
    if (entry.payload.kind === "context" && sameContext(entry.payload.context, target)) {
      return false;
    }
  }
  if (state === "closed") return true;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const context = items[index]?.context;
    if (context) return !sameContext(context, target);
  }
  return true;
}
