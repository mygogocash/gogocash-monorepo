# Closed-beta invite email operator (#1157 / GGC-202)

Template + `EmailService.sendBetaInvite` already ship EN/TH copy corrected for
#1156 reality (invite-only Play closed testing, Android-only, real money /
admin-reviewed withdraw). This runbook is the **superadmin send seam**.

## Endpoint

```http
POST /admin/closed-beta/invite
Authorization: Bearer <superadmin JWT>
Content-Type: application/json
```

```json
{
  "url": "https://play.google.com/apps/testing/co.gogocash.app",
  "appVersion": "0.3.1",
  "dryRun": true,
  "recipients": [
    { "email": "tester@example.com", "locale": "th" },
    { "email": "known@example.com", "locale": "en", "userId": "optional-override" }
  ]
}
```

| Field | Notes |
| --- | --- |
| `url` | https Play closed-testing join / opt-in link only |
| `appVersion` | Chip in the email (e.g. `0.3.1`) |
| `dryRun` | Resolve User ID chips; **do not** call Resend |
| `recipients[].locale` | `en` (default) or `th` |
| `recipients[].userId` | Optional. When omitted we look up `User` by email; unknown → `see Profile after install` |

Max 50 recipients per request. Rate limit: 5 / min / superadmin.

## When to send

Only after:

1. L0-01 production Firebase files are in EAS `production`
2. `eas build --profile production-closed` succeeds
3. `eas submit --profile production-closed --id <BUILD_ID>` lands on Play
   closed-testing track `GoGoCash Alpha`
4. Founder has the real Play opt-in URL

## Dry-run first

```bash
# against production API with a superadmin token
curl -sS -X POST https://api.gogocash.co/admin/closed-beta/invite \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d @cohort.dry-run.json
```

Inspect `results[].userId` before flipping `dryRun` to `false`. Cohort emails
live on GitHub #1156 — do not commit PII into the repo.

## CI note

Operator send path lands on `main` via PR; cohort PII never enters git.
