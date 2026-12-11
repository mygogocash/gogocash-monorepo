import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import type { OutboundReach } from './outbound-call-reach';

/**
 * Scan for outbound calls: places where the API reaches another system
 * (#6345, Stage 0 of the Neon move, plan on #2137).
 *
 * A database switch is the moment an in-flight piece of work can be picked up
 * twice. A call that left the building cannot be rolled back by a
 * transaction, so for each one the freeze plan needs to know what makes a
 * repeat safe. This module finds the calls. The table of what each file does
 * with them, and what guards a repeat, is kept by hand in the table below,
 * because that answer is a judgement about the code and not a pattern.
 */

const API_SRC = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_SRC, '../../..');

/** The ways the API reaches another system, by the text that makes the call. */
export const OUTBOUND_PRIMITIVES: Readonly<Record<string, RegExp>> = {
  // The global, an injected copy (`fetchImpl(`, `deps.fetch(`) or a field.
  fetch:
    /(?<![\w.])fetch\(|\bfetchImpl\(|\.fetch(?:Impl)?\(|\bglobalThis\.fetch\b/g,
  axios:
    /\baxios(?:\.(?:get|post|put|patch|delete|request|head))?(?:<[^>()]*>)?\(/g,
  // A contract method call, or building a provider, wallet or contract. A
  // string that happens to be named `contract` (an address) is not a call.
  chain:
    /\bnew\s+(?:ethers\.)?(?:Contract|JsonRpcProvider|Wallet)\(|\bcontract\.(?!(?:toLowerCase|toUpperCase|trim|startsWith|endsWith|includes|slice|replace|split|match|toString)\()[A-Za-z_]\w*\(/g,
  storage:
    /\bnew\s+(?:Put|Get|Delete|Head|Copy)Object(?:s)?Command\(|\bnew\s+ListObjectsV2Command\(|\bgetSignedUrl\(/g,
  email: /\.emails\.send\(|\bsendMail\(/g,
  stripe: /\bnew\s+Stripe\(|\bstripe\.[A-Za-z_][\w.]*\(/g,
  googleApi: /\bgoogle\.(?:drive|sheets|auth)\b|\bdrive\.files\.[a-z]+\(/g,
  // A file that imports a client for another system can call it, whatever
  // the call looks like. This is the net under the patterns above.
  sdkImport:
    /(?:from\s+|import\(\s*|require\(\s*)['`"](?:axios|ethers|resend|telegraf|nestjs-telegraf|posthog-node|stripe|googleapis|google-auth-library|web-push|expo-server-sdk|jwks-rsa|tesseract\.js|firebase-admin(?:\/[a-z-]+)?|@aws-sdk\/[a-z0-9-]+|@opentelemetry\/exporter-[a-z0-9-]+|(?:node:)?https?|(?:node:)?dns(?:\/promises)?)['`"]/g,
  firebaseAdmin:
    /\b(?:getAuth|getAdminAuth|getSecondaryAdminAuth|getMessaging|getAppCheck)\(\)|\.messaging\(\)|\.verifyIdToken\(|\.sendEachForMulticast\(/g,
};

export type OutboundHits = Record<string, number>;

export function listProductionFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) return listProductionFiles(full);
      if (!full.endsWith('.ts') || full.endsWith('.d.ts')) return [];
      if (full.endsWith('.spec.ts') || full.endsWith('.e2e-spec.ts')) return [];
      if (full.includes(`${path.sep}test-support${path.sep}`)) return [];
      if (full.includes(`${path.sep}testing${path.sep}`)) return [];
      // This scan and its table name the primitives as text.
      if (full.includes(`${path.sep}audit${path.sep}outbound-call-inventory`))
        return [];
      return [full];
    });
}

/** The source with its comments blanked, so a comment never counts. */
export function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

/** The names of calls that run their argument inside a database transaction. */
export const TRANSACTION_OPENER_NAMES = [
  'withTransaction',
  'runInTransaction',
  'inTransaction',
  'inCouponTransaction',
  'runSerializedWithdraw',
  'withIntegrityMutation',
  'withIntegrityMutationWithTx',
  'withPolicyContentMutation',
  'withPolicyContentMutationWithTx',
  'withPolicyCategoryAssignment',
  'withPolicyCategoryAssignmentWithTx',
  'withInvolveCategoryAssignment',
  'withTaskConfigEditFence',
  'transactionWithRetry',
  'withAdminRosterLock',
  'writeWithActivity',
  'clearRows',
  'runInOneUnitWithTx',
  'inOneUnit',
  'executeLifecycle',
] as const;

const TRANSACTION_OPENERS = new RegExp(
  `\\b(?:${TRANSACTION_OPENER_NAMES.join('|')})\\(|\\bstore\\.transaction\\(`,
  'g',
);

/** The text between the bracket at `open` and the bracket that closes it. */
function bracketed(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    else if (source[i] === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i);
    }
  }
  return source.slice(open);
}

/**
 * Files where an outbound primitive is written inside the brackets of a
 * transaction call. It reads the text only: a call made by a method that the
 * transaction calls is not seen. It backs the `inTransaction` column, so that
 * column cannot say "no" while such a call sits in plain sight.
 */
export function scanOutboundCallsInTransactions(
  apiSrc: string = API_SRC,
): string[] {
  const files: string[] = [];
  for (const full of listProductionFiles(apiSrc)) {
    const source = withoutComments(readFileSync(full, 'utf8'));
    let inside = false;
    for (const opener of source.matchAll(TRANSACTION_OPENERS)) {
      const callback = bracketed(source, opener.index + opener[0].length - 1);
      inside = Object.entries(OUTBOUND_PRIMITIVES).some(
        ([name, pattern]) =>
          name !== 'sdkImport' && new RegExp(pattern.source).test(callback),
      );
      if (inside) break;
    }
    if (inside) {
      files.push(path.relative(apiSrc, full).split(path.sep).join('/'));
    }
  }
  return files;
}

/** For each production file that makes an outbound call: how many, by primitive. */
export function scanOutboundCalls(
  apiSrc: string = API_SRC,
): Record<string, OutboundHits> {
  const found: Record<string, OutboundHits> = {};
  for (const full of listProductionFiles(apiSrc)) {
    const source = withoutComments(readFileSync(full, 'utf8'));
    const hits: OutboundHits = {};
    for (const [name, pattern] of Object.entries(OUTBOUND_PRIMITIVES)) {
      const count = source.match(pattern)?.length ?? 0;
      if (count > 0) hits[name] = count;
    }
    if (Object.keys(hits).length > 0) {
      found[path.relative(apiSrc, full).split(path.sep).join('/')] = hits;
    }
  }
  return found;
}

export const OUTBOUND_KINDS = [
  'chain write',
  'chain read',
  'partner read',
  'partner write',
  'payment provider',
  'storage',
  'email',
  'notification',
  'analytics',
  'sign-in provider',
  'tooling',
  'client only',
] as const;

/** How a repeat guard may open. `no key` means a repeat has a real effect. */
export const REPEAT_GUARD_OPENINGS = [
  'read only:',
  'idempotency key:',
  'claimed first:',
  'dedup on our side:',
  'the other system dedups:',
  'no key:',
] as const;

export type OutboundRow = {
  /** How many calls of each primitive the scan finds in the file. */
  hits: OutboundHits;
  kind: (typeof OUTBOUND_KINDS)[number];
  /** The other system and what is asked of it. */
  calls: string;
  /** What makes sending the same call twice safe, or `no key: ...`. */
  repeatGuard: string;
  /**
   * True when a call in this file can run while a database transaction is
   * open: written in the callback, or reached from one through other calls.
   */
  inTransaction: boolean;
  /** For such a row: which transaction reaches it, and what the call is. */
  inTransactionNote?: string;
};

/**
 * Paths the reach scan reports that cannot happen at run time, with the
 * reason, as `transaction file|function|outbound file`. The spec fails when
 * the scan reports a path that is neither marked in the table nor dismissed
 * here, and when a dismissed path is no longer reported.
 */
export const REACH_DISMISSED: Readonly<Record<string, string>> = {
  'quest-task-engine/quest-outbox-consumer.service.ts|drainOne|quest-task-engine/quest-fx-rate.provider.ts':
    'The quote is fetched before the transaction opens (`prefetchOutboxFx`, #6458 Part 2), and the work inside reads a memo of it. The scan matches the memo to the provider because both are typed by the provider interface.',
  ...Object.fromEntries(
    [
      'getSign',
      'create',
      'createBankTransfer',
      'createManualWithdrawRequest',
    ].map((request) => [
      `withdraw/withdraw.service.ts|${request}|utils/helper.ts`,
      "The rates are read before the lock opens (`warmWithdrawRates`, #6458 Part 3), and every rate read inside passes `cacheOnly` with that request's warm-up: `fetchExchangeRates` answers it from the warm-up's tables and returns before any fetch, store read or shared-table read. The scan follows calls by name and cannot see that early return.",
    ]),
  ),
};

/**
 * One row per file that makes an outbound call, kept by hand (read on 14 Nov
 * 2026 at main 7655d268a). The spec fails when a file gains or loses a call,
 * so a new call cannot ship without someone writing down what guards a repeat.
 *
 * How members are paid is stated in `MONEY_STATEMENT` below, which the page
 * prints. In short: an admin pays the bank and manual lanes; the stablecoin
 * lane is a signed authorization, which makes no network call, so no scan
 * for outbound calls shows it.
 */
export const MONEY_STATEMENT = [
  'How members are paid: on the bank and manual lanes an admin sends the money',
  'and the code records it. The code also opens such a withdrawal itself when',
  'an account is closed; an admin still pays it. On the stablecoin lane the',
  'code signs an authorization that the member redeems on chain (`getSign` in',
  '`withdraw/withdraw.service.ts`). It is issued with an expiry of at most 10',
  'minutes; whether the contract refuses it after that is not shown by this',
  'repo. That is a payment the code authorises. It makes no network call, so',
  'it is not a row below. The one on-chain write the code sends is the record',
  'of a withdrawal, and it passes no amount. A customer refund is marked by',
  'an admin and paid outside this code: nothing here calls a refund or a',
  'payout API.',
];
export const OUTBOUND_CALL_TABLE: Readonly<Record<string, OutboundRow>> = {
  'accesstrade/accesstrade-tracking-hop.ts': {
    hits: { axios: 1, sdkImport: 1 },
    kind: 'partner read',
    calls: 'Accesstrade: follows a tracking link one hop',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'accesstrade/accesstrade.service.ts': {
    hits: { axios: 3, sdkImport: 1 },
    kind: 'partner write',
    calls: 'Accesstrade: creates a tracking link; reads reports',
    repeatGuard:
      'dedup on our side: the link row is looked up before the create, which guards one repeat after another; two calls at the same moment can both create a link at the partner',
    inTransaction: false,
  },
  'admin/session/access-jwt.ts': {
    hits: { sdkImport: 1 },
    kind: 'sign-in provider',
    calls: 'Cloudflare Access: reads the signing keys for admin sessions',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'ads/rewarded-ads-ssv-verifier.ts': {
    hits: { fetch: 1 },
    kind: 'partner read',
    calls: 'Google AdMob: reads the public verifier keys',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'analytics/analytics-outbox-consumer.service.ts': {
    hits: { fetch: 1 },
    kind: 'analytics',
    calls: 'PostHog: sends one event from the outbox',
    repeatGuard:
      'no key: the row is leased before the send, but the event carries no id, so a crash after the send repeats one analytics event',
    inTransaction: false,
  },
  'analytics/analytics.service.ts': {
    hits: { sdkImport: 1 },
    kind: 'analytics',
    calls:
      'PostHog and GA4: capture and identify, direct or through the outbox',
    repeatGuard:
      'no key: every event is sent with no id, so a repeat is a second event. The outbox, which queues money events once by a unique insert id, runs only when ANALYTICS_OUTBOX_ENABLED is on, and it is off by default',
    inTransaction: false,
  },
  'analytics/create-posthog-client.ts': {
    hits: { sdkImport: 1 },
    kind: 'client only',
    calls: 'Builds the PostHog client',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'analytics/destinations/ga4-measurement-protocol.ts': {
    hits: { fetch: 1 },
    kind: 'analytics',
    calls: 'Google Analytics 4: posts events',
    repeatGuard: 'no key: a repeat counts a second analytics event',
    inTransaction: false,
  },
  'analytics/logging.ts': {
    hits: { sdkImport: 1 },
    kind: 'analytics',
    calls: 'PostHog: exports log lines',
    repeatGuard: 'no key: a repeat exports a log line twice',
    inTransaction: false,
  },
  'analytics/person-profile-sync.service.ts': {
    hits: { sdkImport: 1 },
    kind: 'analytics',
    calls: 'PostHog: sets person properties',
    repeatGuard: 'the other system dedups: the same properties are set again',
    inTransaction: false,
  },
  'analytics/posthog-person-deletion.service.ts': {
    hits: { fetch: 3 },
    kind: 'analytics',
    calls:
      'PostHog: finds a person, asks for it to be deleted, and reads the status',
    repeatGuard:
      'claimed first: the request row is leased before the call and a lease that still runs is not claimed again, and a repeated delete is the same delete',
    inTransaction: false,
  },
  'analytics/tracing.ts': {
    hits: { sdkImport: 1 },
    kind: 'analytics',
    calls: 'PostHog: exports trace spans',
    repeatGuard: 'no key: a repeat exports a span twice',
    inTransaction: false,
  },
  'audit/api-route-inventory.ts': {
    hits: { fetch: 1 },
    kind: 'tooling',
    calls: 'Our own preview API: reads the route list',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'auth/auth.service.ts': {
    hits: { axios: 3, sdkImport: 2, firebaseAdmin: 2 },
    kind: 'sign-in provider',
    calls:
      'LINE and Firebase: verifies tokens, reads a profile, revokes sessions',
    repeatGuard:
      'the other system dedups: a repeated revoke only moves the revoke time forward; the rest are reads',
    inTransaction: false,
  },
  'auth/firebase-admin.provider.ts': {
    hits: { sdkImport: 2, firebaseAdmin: 10 },
    kind: 'sign-in provider',
    calls:
      'Firebase: builds the admin clients and verifies an id token. Callers reach Firebase through `getAdminAuth()`, `getSecondaryAdminAuth()`, and `resolvePrivilegedSecondaryAdminAuth()`',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'catalog/providers/stripe-commerce-payment.provider.ts': {
    hits: { stripe: 2, sdkImport: 1 },
    kind: 'payment provider',
    calls: 'Stripe: creates a checkout session for an order',
    repeatGuard:
      'idempotency key: the order key is sent as the Stripe idempotency key',
    inTransaction: false,
  },
  'customer-billing/revenuecat-entitlement.provider.ts': {
    hits: { fetch: 1 },
    kind: 'partner read',
    calls: 'RevenueCat: reads a subscriber entitlement',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'customer-billing/stripe-customer-billing.provider.ts': {
    hits: { stripe: 1, sdkImport: 1 },
    kind: 'payment provider',
    calls: 'Stripe: creates checkout and portal sessions; reads customers',
    repeatGuard:
      'idempotency key: a checkout carries a hash of the member, email, price, tier, interval, both return URLs and the app attempt id (the Idempotency-Key header) as the Stripe idempotency key, so a retry gets the first session; the app sends no attempt id yet, and without one no key is sent. Client contract: one new attempt id per tap on the pay button; reuse it only to retry that same request when no answer came (a timeout or network failure); make a new one after any answer from the server, error or success, and after returning from checkout, because Stripe replays the saved answer for a repeated key for at least 24 hours. A portal session carries none on purpose: the link is short lived and a replayed key would return an old one',
    inTransaction: false,
  },
  'email/email.service.ts': {
    hits: { email: 1 },
    kind: 'email',
    calls: 'Resend: sends an email',
    repeatGuard:
      'idempotency key: a key built from the delivery ledger key is sent as Idempotency-Key; a send with no ledger key gets a fresh key and is not guarded',
    inTransaction: true,
    inTransactionNote:
      'Three hooks registered at start-up run inside the transaction whenever it reads an exchange rate, on a successful fetch as well as a failed one. The scan cannot see them. `configureFxRatePersistence` reads the last good rates from the database and the transaction waits for that read; it saves the rates after every live fetch; and when a fetch fails with no recent rates kept, it emails the operators, once per currency per Bangkok day. `configureBotFxOutcomeSink` (only when `BOT_FX_ENABLED` is 1) records every answer and failure of the Bank of Thailand, and emails once an outage is a day old, once per Bangkok day. `configureFallbackFxScreenSink` records every screening of the fallback rates, and emails once a refusal has lasted six hours, once per episode. Apart from that one read, none of this is waited for. Each alert has an occurrence id that the ops alert ledger claims before the send, so it goes out at most once across every server. This is not a read only: the hooks read and write the database outside the transaction session (the last good rates, the health rows of the rate sources, the alert ledger row), so those writes and the email stay when the transaction is rolled back.',
  },
  'email/resend.provider.ts': {
    hits: { sdkImport: 1 },
    kind: 'client only',
    calls: 'Builds the Resend client',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'fx/bot-fx-rates.ts': {
    hits: { fetch: 1 },
    kind: 'partner read',
    calls: 'Bank of Thailand: reads exchange rates',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: true,
    inTransactionNote:
      'Reached through the exchange rate helper (`utils/helper.ts`) from the same transaction: the admin wallet debit. A read: a repeat is safe.',
  },
  'golink/golink-preview.service.ts': {
    hits: { sdkImport: 2 },
    kind: 'partner read',
    calls:
      'A shop page: resolves the host and reads the page for a link preview',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'google-drive/google-drive.service.ts': {
    hits: { googleApi: 2, sdkImport: 1 },
    kind: 'storage',
    calls: 'Google Drive: uploads, shares, reads and deletes a file',
    repeatGuard: 'no key: a repeated upload makes a second file',
    inTransaction: false,
  },
  'impact/impact-tracking-hop.ts': {
    hits: { axios: 1, sdkImport: 1 },
    kind: 'partner read',
    calls: 'Impact: follows a tracking link one hop',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'impact/impact.service.ts': {
    hits: { axios: 2, sdkImport: 1 },
    kind: 'partner read',
    calls: 'Impact: reads actions and contracts',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'involve-xtra/commissions-xtra-sync.service.ts': {
    hits: { axios: 1, sdkImport: 1 },
    kind: 'partner read',
    calls: 'Involve: reads Shopee Xtra shops and campaigns',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'involve/involve-tracking-hop.ts': {
    hits: { axios: 1, sdkImport: 1 },
    kind: 'partner read',
    calls: 'Involve: follows a tracking link one hop',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'involve/involve.service.ts': {
    hits: { axios: 8, sdkImport: 1 },
    kind: 'partner write',
    calls:
      'Involve: creates a tracking link; signs in; reads offers and conversions',
    repeatGuard:
      'claimed first: a reservation row is claimed before the link is created; the reads change nothing',
    inTransaction: false,
  },
  'media/cdn-cache-purge.service.ts': {
    hits: { fetch: 1 },
    kind: 'tooling',
    calls: 'Cloudflare: purges cached URLs',
    repeatGuard: 'the other system dedups: purging a purged URL does nothing',
    inTransaction: false,
  },
  'media/r2-object-storage.service.ts': {
    hits: { storage: 9, sdkImport: 2 },
    kind: 'storage',
    calls: 'R2: puts, gets, lists and deletes objects',
    repeatGuard:
      'no key: an upload builds a fresh key, so a repeat makes a second object. A put at a key the caller chose overwrites the same object',
    inTransaction: false,
  },
  'notification/expo-push.adapter.ts': {
    hits: { sdkImport: 1 },
    kind: 'notification',
    calls: 'Expo push service: sends push notifications to phones',
    repeatGuard:
      'claimed first: a member event claims a delivery row with a unique key; a campaign claims a recipient row; a retry is leased in the push outbox',
    inTransaction: false,
  },
  'notification/web-push.adapter.ts': {
    hits: { sdkImport: 1 },
    kind: 'notification',
    calls: 'Web push services: sends push notifications to browsers',
    repeatGuard:
      'claimed first: a member event claims a delivery row with a unique key; a campaign claims a recipient row; a retry is leased in the push outbox',
    inTransaction: false,
  },
  'ops-alert/external-heartbeat.service.ts': {
    hits: { fetch: 1 },
    kind: 'tooling',
    calls: 'Heartbeat monitor: one ping',
    repeatGuard:
      'the other system dedups: a repeated ping is one more check-in',
    inTransaction: false,
  },
  'optimise/optimise-tracking-hop.ts': {
    hits: { axios: 1, sdkImport: 1 },
    kind: 'partner read',
    calls: 'Optimise: follows a tracking link one hop',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'optimise/optimise.service.ts': {
    hits: { axios: 1, sdkImport: 1 },
    kind: 'partner read',
    calls: 'Optimise: reads campaigns and a deep link',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'partner/chain/evm-chain-receipt-verifier.ts': {
    hits: { chain: 1, sdkImport: 1 },
    kind: 'chain read',
    calls: 'Celo: reads a transaction receipt and the block number',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'play-integrity/play-integrity-decoder.ts': {
    hits: { googleApi: 1, sdkImport: 1 },
    kind: 'sign-in provider',
    calls: 'Google Play Integrity: decodes a token',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'quest-task-engine/quest-fx-rate.provider.ts': {
    hits: { fetch: 1 },
    kind: 'partner read',
    calls: 'Frankfurter: reads an exchange rate',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'share/share-logo.ts': {
    hits: { fetch: 1 },
    kind: 'partner read',
    calls: 'An allowlisted host: reads a shop logo',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'support-inbox/support-provider-client.ts': {
    hits: { fetch: 1 },
    kind: 'notification',
    calls:
      'LINE and Messenger: sends a support message; member LINE notifications use the same push call',
    repeatGuard:
      'no key: a LINE reply cannot carry a retry key (LINE answers 400 to the header on the reply call) and a Messenger send has none that is verified, so a repeat sends a second message; a LINE push carries a stored retry key and treats 409 as delivered, a staff reply claims its row first, and a member notification also claims a delivery row first',
    inTransaction: false,
  },
  'telegram-bot/telegram-auth.controller.ts': {
    hits: { fetch: 1 },
    kind: 'client only',
    calls: 'Serves a login page; the fetch is browser code inside it',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'telegram-bot/telegram-bot.module.ts': {
    hits: { sdkImport: 1 },
    kind: 'notification',
    calls:
      'Telegram: starts the long poller that asks for updates, when a real bot token is set',
    repeatGuard:
      'read only: the poll itself changes nothing; the handlers it feeds reply through `telegram-bot.update.ts`, which has its own row',
    inTransaction: false,
  },
  'telegram-bot/telegram-bot.service.ts': {
    hits: { sdkImport: 2 },
    kind: 'notification',
    calls: 'Telegram: sends login and register messages',
    repeatGuard: 'no key: a repeat sends a second message',
    inTransaction: false,
  },
  'telegram-bot/telegram-bot.update.ts': {
    hits: { sdkImport: 2 },
    kind: 'notification',
    calls: 'Telegram: replies to bot commands',
    repeatGuard: 'no key: a repeat sends a second reply',
    inTransaction: false,
  },
  'user/salt-edge-customer.client.ts': {
    hits: { fetch: 1 },
    kind: 'partner write',
    calls:
      'Salt Edge: deletes the customer of a member whose account is erased (#6834 step 2: the only Salt Edge call left)',
    repeatGuard:
      'the other system dedups: deleting a customer that is already gone answers 404, which the code counts as done',
    inTransaction: false,
  },
  'user/user.service.ts': {
    hits: { firebaseAdmin: 3 },
    kind: 'sign-in provider',
    calls:
      'Firebase: deletes a login when an account is deleted (primary + cutover via resolvePrivilegedSecondaryAdminAuth); reads a user by id and by phone number',
    repeatGuard:
      'the other system dedups: deleting a login that is already gone answers "user not found", which the code counts as done',
    inTransaction: false,
  },
  'utils/helper.ts': {
    hits: { fetch: 2 },
    kind: 'partner read',
    calls: 'Exchange rate sources: reads rates',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: true,
    inTransactionNote:
      'An admin wallet debit (`WalletsService.adjust`, through its `beforeWrite` hook) computes the balance inside its per-member transaction, and the balance needs an exchange rate. When the cached rates are past their time, the rate is fetched there. A read: a repeat is safe. The withdrawal requests read their rates before their lock (#6458 Part 3); see the dismissed paths.',
  },
  'withdraw/cronjob/partner-archive-storage.ts': {
    hits: { storage: 3, sdkImport: 1 },
    kind: 'storage',
    calls: 'R2: writes a partner archive once, and reads it',
    repeatGuard:
      'dedup on our side: the object is written only if absent, and a second write is answered as already stored',
    inTransaction: false,
  },
  'withdraw/withdraw-chain.ts': {
    hits: { sdkImport: 1 },
    kind: 'chain read',
    calls: 'Celo: waits for and reads a receipt; it sends nothing',
    repeatGuard: 'read only: a repeat changes nothing',
    inTransaction: false,
  },
  'withdraw/withdraw.service.ts': {
    hits: { chain: 10, sdkImport: 1 },
    kind: 'chain write',
    calls:
      'Celo: records the conversion ids of a withdrawal on a contract; reads ids and receipts',
    repeatGuard:
      'claimed first: the withdrawal row is claimed from reserved to processing before the send, and an expired claim is never sent again',
    // #6458 Part 1: the signature request reads the recorded conversion ids
    // before its per-member transaction opens and hands them in; the on-chain
    // write and the other chain reads run outside any transaction.
    inTransaction: false,
  },
  'worker-health.ts': {
    hits: { sdkImport: 1 },
    kind: 'tooling',
    calls:
      'None: local HTTP server answering only GET /health for Cloudflare Containers worker readiness probes',
    repeatGuard:
      'read only: answers GET /health locally and makes no outbound call',
    inTransaction: false,
  },
};

const reachKey = (path: {
  transactionFile: string;
  enclosing: string;
  outboundFile: string;
}) => `${path.transactionFile}|${path.enclosing}|${path.outboundFile}`;

/** The list for readers, built from the table. */
export function renderOutboundCallsMarkdown(
  reach: readonly OutboundReach[],
  table: Readonly<Record<string, OutboundRow>> = OUTBOUND_CALL_TABLE,
): string {
  const rows = Object.entries(table).sort(([a], [b]) => (a < b ? -1 : 1));
  const line = ([file, row]: [string, OutboundRow]) =>
    `| \`${file}\` | ${row.kind} | ${row.calls} | ${row.repeatGuard} |`;
  const header = [
    '| File | Kind | What it calls | What makes a repeat safe |',
    '| --- | --- | --- | --- |',
  ];
  const inTransaction = rows.filter(([, row]) => row.inTransaction);
  const noKey = rows.filter(([, row]) => row.repeatGuard.startsWith('no key:'));
  const byKind = OUTBOUND_KINDS.map(
    (kind) =>
      `| ${kind} | ${rows.filter(([, row]) => row.kind === kind).length} |`,
  );
  return [
    '# Outbound calls of the API',
    '',
    'Generated by `npm run audit:outbound-calls -w gogocash-api` from the table',
    'in `apps/api/src/audit/outbound-call-inventory.ts`. Do not edit by hand:',
    'the spec beside the table fails when this file is stale, and when a file',
    'gains or loses an outbound call without its row being updated.',
    '',
    'An outbound call cannot be rolled back by a database transaction. For the',
    'database move (plan on #2137) each one needs an answer to: what happens if',
    'it is sent twice?',
    '',
    ...MONEY_STATEMENT,
    '',
    '## Calls made inside a database transaction',
    '',
    'These calls can run while a database transaction is open. All but one',
    'are reads that the transaction waits for, so a repeat is safe and the',
    'risk for the database move is the time: a slow answer holds the',
    'transaction, and its locks, open. The one that is not a read is an alert',
    'email to the operators (`email/email.service.ts`), started and not',
    'waited for: it cannot be rolled back with the transaction.',
    '',
    '| File | What it calls | How a transaction reaches it |',
    '| --- | --- | --- |',
    ...inTransaction.map(
      ([file, row]) =>
        `| \`${file}\` | ${row.calls} | ${row.inTransactionNote ?? ''} |`,
    ),
    '',
    '### Paths found by the scan',
    '',
    'From `apps/api/src/audit/outbound-call-reach.ts`, which follows calls by',
    'name from the work of each transaction. It can miss a path (a callback',
    'kept in a variable or registered as a hook at start-up, a receiver with',
    'no written type, a bound or destructured method, a hook nested one',
    'object deeper than the argument, a namespace import), so this list is a',
    'floor. A row above with no path below was found by reading the code. It',
    'can also report a path that does not happen: a function is matched by',
    'its name, not by the file it was imported from, and a value typed by an',
    'interface is matched to every class of that interface.',
    '',
    '| Transaction in | Function | Reaches | Through |',
    '| --- | --- | --- | --- |',
    ...reach
      .filter((path) => !REACH_DISMISSED[reachKey(path)])
      .map(
        (path) =>
          `| \`${path.transactionFile}\` | \`${path.enclosing}\` | \`${path.outboundFile}\` (${path.primitive}) | ${path.chain.map((name) => `\`${name}\``).join(' > ') || 'written in the callback'} |`,
      ),
    '',
    ...(reach.some((path) => REACH_DISMISSED[reachKey(path)])
      ? [
          '### Paths the scan reports that do not happen',
          '',
          'The scan matches calls by name, so it can report a path the code',
          'cannot take. Each one is listed here with the reason, and is not',
          'counted above.',
          '',
          '| Transaction in | Function | Reported to reach | Why it does not |',
          '| --- | --- | --- | --- |',
          ...reach
            .filter((path) => REACH_DISMISSED[reachKey(path)])
            .map(
              (path) =>
                `| \`${path.transactionFile}\` | \`${path.enclosing}\` | \`${path.outboundFile}\` | ${REACH_DISMISSED[reachKey(path)]} |`,
            ),
          '',
        ]
      : []),
    `## No key (${noKey.length})`,
    '',
    'A repeat of these has a real effect. None of them moves money. Each is a',
    'candidate for its own ticket; none is changed here.',
    '',
    ...header,
    ...noKey.map(line),
    '',
    '## By kind',
    '',
    '| Kind | Files |',
    '| --- | --- |',
    ...byKind,
    '',
    `## All files (${rows.length})`,
    '',
    ...header,
    ...rows.map(line),
    '',
  ].join('\n');
}

export const OUTBOUND_CALLS_MARKDOWN_PATH = path.join(
  REPO_ROOT,
  'docs/migration/outbound-calls.md',
);
