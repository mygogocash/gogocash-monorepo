/**
 * Consent screen for the hosted Admin MCP.
 *
 * Cloudflare Access proves who the operator is, but not which app they meant
 * to connect. Hosted MCP clients (Claude, ChatGPT) receive the authorization
 * code on their own web origin, so a link someone else started could connect
 * the operator's admin access to that person's chat. Before a code is issued,
 * the operator sees the app, the address that receives access and their own
 * email, and must press Allow on this origin.
 *
 * The pending grant lives in KV for five minutes and is bound to a random
 * value in a `__Host-` cookie, so the Allow form only works in the browser
 * that finished the Access sign-in.
 */

export const CONSENT_PREFIX = "admin-mcp-consent:";
export const CONSENT_TTL_SECONDS = 300;
export const CONSENT_COOKIE = "__Host-admin-mcp-consent";

const CONSENT_ID_PATTERN = /^[a-f0-9]{64}$/;

export type PendingConsent = {
  oauthReqInfo: Record<string, unknown> & {
    clientId: string;
    redirectUri?: string;
    scope: string[];
  };
  accessToken: string;
  email: string;
  csrf: string;
  clientName: string;
};

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function isConsentId(value: unknown): value is string {
  return typeof value === "string" && CONSENT_ID_PATTERN.test(value);
}

/** The host that will receive the authorization code, for display only. */
function redirectHostOf(redirectUri: unknown): string {
  if (typeof redirectUri !== "string") return "unknown";
  try {
    const url = new URL(redirectUri);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.host;
    }
    return `${url.protocol}//${url.host}`;
  } catch {
    return "unknown";
  }
}

/** A short, plain name for the client, never trusted as more than a label. */
export function displayClientName(
  clientName: unknown,
  redirectUri: unknown,
): string {
  const host = redirectHostOf(redirectUri);
  if (host === "chatgpt.com") return "ChatGPT";
  if (host === "claude.ai" || host === "claude.com") return "Claude";
  if (typeof clientName === "string") {
    const trimmed = [...clientName]
      .filter((char) => {
        const code = char.charCodeAt(0);
        return code > 31 && code !== 127;
      })
      .join("")
      .trim();
    if (trimmed) return trimmed.slice(0, 60);
  }
  return "An MCP app";
}

const SCHEME_SOURCE = /^[a-z][a-z0-9+.-]*:$/;

/**
 * CSP `form-action` sources for a page whose form ends in a redirect to
 * `redirectUri`. Browsers check each redirect of a form submission against
 * the submitting page's form-action, so the client's callback origin (or a
 * native app's scheme) must be listed or the code never reaches the client.
 */
function formActionSources(redirectUri: unknown): string {
  const sources = ["'self'"];
  if (typeof redirectUri === "string") {
    try {
      const url = new URL(redirectUri);
      if (url.protocol === "https:" || url.protocol === "http:") {
        sources.push(url.origin);
      } else if (SCHEME_SOURCE.test(url.protocol)) {
        sources.push(url.protocol);
      }
    } catch {
      // Not a URL: only 'self'.
    }
  }
  return sources.join(" ");
}

function securityHeaders(formAction = "'self'"): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
  };
}

/** Clears the consent cookie; send only once a decision used its record. */
export const CLEAR_CONSENT_COOKIE = `${CONSENT_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f4f5f7;color:#1d2433;margin:0;padding:24px}
main{max-width:440px;margin:48px auto;background:#fff;border-radius:16px;padding:28px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 12px}
p{line-height:1.5;margin:0 0 12px}
dl{margin:16px 0;padding:12px 16px;background:#f4f5f7;border-radius:12px}
dt{font-size:12px;color:#5b6475;margin-top:8px}
dd{margin:2px 0 0;font-weight:600;word-break:break-all}
.warn{color:#8a4b00}
.row{display:flex;gap:12px;margin-top:20px}
button{flex:1;font:inherit;font-weight:600;padding:12px;border-radius:10px;border:1px solid #d0d5dd;background:#fff;cursor:pointer}
button.allow{background:#00a86b;border-color:#00a86b;color:#fff}
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

export function consentPageResponse(options: {
  consentId: string;
  csrf: string;
  clientName: string;
  redirectUri: unknown;
  email: string;
}): Response {
  const host = redirectHostOf(options.redirectUri);
  const body = `
<h1>Connect ${escapeHtml(options.clientName)} to GoGoCash admin?</h1>
<p>${escapeHtml(options.clientName)} will be able to use the admin panel as you, with your admin role and markets. It can read admin pages, and it can change data where admin MCP writes are switched on. Payouts, money, admin access and messages to members are not part of this grant.</p>
<dl>
<dt>App</dt><dd>${escapeHtml(options.clientName)}</dd>
<dt>Access goes to</dt><dd>${escapeHtml(host)}</dd>
<dt>Signed in as</dt><dd>${escapeHtml(options.email)}</dd>
</dl>
<p class="warn">Only allow this if you started connecting this app yourself, just now. If someone sent you a link, press Cancel.</p>
<form method="post" action="/consent">
<input type="hidden" name="consent_id" value="${escapeHtml(options.consentId)}">
<input type="hidden" name="csrf" value="${escapeHtml(options.csrf)}">
<div class="row">
<button type="submit" name="decision" value="deny">Cancel</button>
<button type="submit" name="decision" value="allow" class="allow">Allow</button>
</div>
</form>`;
  return new Response(page("Connect to GoGoCash admin", body), {
    status: 200,
    headers: {
      ...securityHeaders(formActionSources(options.redirectUri)),
      "set-cookie": `${CONSENT_COOKIE}=${options.csrf}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${CONSENT_TTL_SECONDS}`,
    },
  });
}

/**
 * A plain message page. The consent cookie is cleared only when asked: a
 * stale tab's refusal must not wipe the cookie a newer tab still needs.
 */
export function messagePageResponse(
  status: number,
  title: string,
  message: string,
  options: { clearConsentCookie?: boolean } = {},
): Response {
  const headers: Record<string, string> = securityHeaders();
  if (options.clearConsentCookie) headers["set-cookie"] = CLEAR_CONSENT_COOKIE;
  return new Response(
    page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`),
    { status, headers },
  );
}

export function cookieValue(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return null;
}

/** Constant-time comparison of two hex strings of the same length. */
export function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
