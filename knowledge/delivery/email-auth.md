---
type: Runbook
title: Email authentication (gogocash.co)
description: Apex SPF must be a single record; Google Workspace DKIM must be authenticating. Duplicate SPF plus DMARC p=reject made LINE reject outbound mail.
tags: [audience:internal, delivery, email, dmarc]
timestamp: 2026-08-27T08:45:00+07:00
---

# Email authentication (gogocash.co)

Outbound Workspace mail (`fronk.kunanon@gogocash.co` and aliases) is judged
by **DMARC `p=reject`**. Receivers that enforce it (LINE / Proofpoint) bounce
`550 5.7.0 DMARC Reject` when SPF is invalid or DKIM is unsigned. Gmail still
delivers internally — a Sent copy is not proof LINE accepted the message.

## Live records (2026-08-27)

- **MX:** Google Workspace (`aspmx.l.google.com` and alts)
- **NS:** Cloudflare (`odin` / `hadlee`)
- **DMARC:** `v=DMARC1; p=reject; rua=mailto:dmarc@gogocash.co`
- **Apex SPF (exactly one TXT):**
  `v=spf1 include:_spf.google.com include:_spf.firebasemail.com include:one.zoho.com ~all`
- **Google DKIM:** `google._domainkey` TXT published; Admin → Apps → Google
  Workspace → Gmail → Authenticate email = **Authenticating email with DKIM**
- **Also present:** `resend._domainkey` (transactional). Do not delete.

Subdomain SPF is allowed and **must stay off the apex**:

- `cio146197.gogocash.co` — Mailgun
- `send.gogocash.co` — Amazon SES

Cloudflare may still warn “duplicate SPF” because it counts those
subdomains. Ignore that warning unless **apex** has more than one `v=spf1`.

## Never two apex SPF records

RFC 7208: multiple `v=spf1` on the same name is a permerror. Combined with
`p=reject`, LINE rejects. That was the 2026-08-11 bounce to
`dl_api_th@linecorp.com`.

## Incident

| Date | What |
| --- | --- |
| 2026-08-11 13:42 +07 | Certified Provider follow-up to `dl_api_th@linecorp.com` bounced `550 5.7.0 DMARC Reject` |
| 2026-08-27 | Merged apex SPF; started Google DKIM |
| 2026-08-27 08:36 +07 | Same follow-up resent (Gmail Forward). **No** new Mailer-Daemon. The 11 Aug bounce remains at the top of the Gmail thread — that is not a new failure. |

Do not resend that thread. Wait for LINE. Linear: GGC-235.
