/**
 * The page where an admin approves one money, access or outreach call that
 * their AI prepared (actions.ts).
 *
 * GET /approve/<id> sends the admin through Cloudflare Access again; the
 * callback lands here with their verified email. Only the admin who prepared
 * the call may answer it. The page shows the exact call and binds its form to
 * this browser with a `__Host-` cookie, so the Approve has to come from a
 * person on this page.
 */
import {
  loadApproval,
  saveApproval,
  type ApprovalKv,
  type ApprovalRecord,
} from "./actions.js";

import {
  cookieValue,
  escapeHtml,
  messagePageResponse,
  sameSecret,
} from "./consent.js";

/**
 * One cookie per approval (the id's first 16 hex), so opening a second
 * approval in another tab does not break the first one's form.
 */
function approvalCookie(approvalId: string): string {
  return `__Host-admin-mcp-approve-${approvalId.slice(0, 16)}`;
}

/**
 * The page's form token lives beside the approval, never in it: a page load
 * that read the record before someone answered must not write it back.
 */
const PAGE_TOKEN_PREFIX = "admin-mcp-approval-page:";
const PAGE_TOKEN_TTL_SECONDS = 600;

const ACTION_LABELS: Record<string, string> = {
  withdraw_approve: "Approve a withdrawal",
  withdraw_mark_paid: "Mark a withdrawal as paid",
  withdraw_update_request: "Change a withdrawal request's status",
  wallet_adjust: "Credit or debit a member's wallet",
  wallet_freeze: "Freeze or unfreeze a member's wallet",
  fee_rate_update: "Change the fee structure",
  conversion_add: "Add a conversion by hand",
  conversion_update: "Change a conversion",
  points_grant: "Grant points",
  rewards_give: "Give a reward",
  admin_users: "Invite or change an admin",
  admin_roles: "Create or change an admin role",
  admin_access_requests: "Answer an admin access request",
  notification_send: "Send or approve a notification campaign",
  member_message: "Send a message to a member",
  legal_publish: "Publish or withdraw a legal document",
};

function nowSeconds(now: () => number): number {
  return Math.floor(now() / 1000);
}

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return [...buffer].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

function approvalHtml(record: ApprovalRecord, csrf: string, now: number): string {
  const label = ACTION_LABELS[record.action] ?? record.action;
  const minutes = Math.max(1, Math.round((record.expires_at - now) / 60));
  const summary = escapeHtml(JSON.stringify(record.summary, null, 2));
  const body = escapeHtml(JSON.stringify(record.body, null, 2));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Approve: ${escapeHtml(label)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f4f5f7;color:#1d2433;margin:0;padding:24px}
main{max-width:560px;margin:40px auto;background:#fff;border-radius:16px;padding:28px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 12px}
p{line-height:1.5;margin:0 0 12px}
pre{background:#f4f5f7;border-radius:12px;padding:12px;overflow:auto;font-size:13px;white-space:pre-wrap;word-break:break-all}
.warn{color:#8a4b00}
.row{display:flex;gap:12px;margin-top:20px}
button{flex:1;font:inherit;font-weight:600;padding:12px;border-radius:10px;border:1px solid #d0d5dd;background:#fff;cursor:pointer}
button.ok{background:#00a86b;border-color:#00a86b;color:#fff}
</style>
</head>
<body><main>
<h1>${escapeHtml(label)}?</h1>
<p>Your AI assistant asked to make this change in the GoGoCash admin as ${escapeHtml(record.email)}. It runs once, exactly as shown, and only if you press Approve in the next ${minutes} minutes.</p>
<p><strong>${escapeHtml(record.method)} ${escapeHtml(record.path)}</strong></p>
<pre>${summary}</pre>
<p>Data sent:</p>
<pre>${body}</pre>
<p class="warn">If you did not ask your assistant for this, press Reject.</p>
<form method="post" action="/approve">
<input type="hidden" name="approval_id" value="${escapeHtml(record.id)}">
<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
<div class="row">
<button type="submit" name="decision" value="reject">Reject</button>
<button type="submit" name="decision" value="approve" class="ok">Approve</button>
</div>
</form>
</main></body>
</html>`;
}

/** After Access sign-in: show the call to the admin who prepared it. */
export async function approvalPageAfterSignIn(
  kv: ApprovalKv,
  approvalId: string,
  email: string,
  clock: () => number = Date.now,
): Promise<Response> {
  const record = await loadApproval(kv, approvalId);
  const now = nowSeconds(clock);
  if (!record || record.status !== "pending" || record.expires_at <= now) {
    return messagePageResponse(
      404,
      "Nothing to approve",
      "This approval link has expired or was already answered.",
    );
  }
  if (record.email !== email) {
    return messagePageResponse(
      403,
      "Not yours to approve",
      "Only the admin whose assistant asked for this change can approve it.",
    );
  }
  const csrf = randomHex(32);
  await kv.put(`${PAGE_TOKEN_PREFIX}${record.id}`, csrf, {
    expirationTtl: PAGE_TOKEN_TTL_SECONDS,
  });
  return new Response(approvalHtml(record, csrf, now), {
    status: 200,
    headers: {
      ...HEADERS,
      "set-cookie": `${approvalCookie(record.id)}=${csrf}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${PAGE_TOKEN_TTL_SECONDS}`,
    },
  });
}

export async function handleApprovalDecision(
  request: Request,
  kv: ApprovalKv,
  clock: () => number = Date.now,
): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) {
    return messagePageResponse(403, "Not allowed", "This request came from another site.");
  }
  if (!(request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
    return messagePageResponse(415, "Not allowed", "Unsupported form.");
  }
  const raw = await request.text();
  if (raw.length > 4096) {
    return messagePageResponse(413, "Not allowed", "Form too large.");
  }
  const form = new URLSearchParams(raw);
  const record = await loadApproval(kv, form.get("approval_id"));
  const now = nowSeconds(clock);
  if (!record || record.status !== "pending" || record.expires_at <= now) {
    return messagePageResponse(
      400,
      "Nothing to approve",
      "This approval link has expired or was already answered.",
    );
  }
  const csrf = form.get("csrf") ?? "";
  const cookie = cookieValue(request, approvalCookie(record.id)) ?? "";
  const pageToken = await kv.get(`${PAGE_TOKEN_PREFIX}${record.id}`);
  if (!pageToken || !sameSecret(pageToken, csrf) || !sameSecret(pageToken, cookie)) {
    return messagePageResponse(
      403,
      "Not allowed",
      "Answer on the page that opened after you signed in.",
    );
  }
  const approved = form.get("decision") === "approve";
  await saveApproval(
    kv,
    {
      ...record,
      status: approved ? "approved" : "rejected",
      decided_at: now,
    },
    now,
  );
  return messagePageResponse(
    200,
    approved ? "Approved" : "Rejected",
    approved
      ? "Go back to your assistant and tell it to go ahead. The change runs once."
      : "Nothing was changed. You can close this page.",
  );
}
