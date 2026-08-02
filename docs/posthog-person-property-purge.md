# PostHog person property purge (project 214303)

**Status:** ops note only — do **not** call live mutation APIs without founder confirmation.

## Goal

Remove historical person properties that should never have been written:

- `username`
- `name`
- `email`

Target project: **GoGoCash** (`214303`) on `us.posthog.com`.

## HogQL verification (read-only)

Run in PostHog SQL editor (or MCP `execute-sql`) **before and after** any purge:

```sql
SELECT
  countIf(properties.username IS NOT NULL AND properties.username != '') AS with_username,
  countIf(properties.name IS NOT NULL AND properties.name != '') AS with_name,
  countIf(properties.email IS NOT NULL AND properties.email != '') AS with_email
FROM persons
```

Acceptance: all three counts = `0`.

Sample persons still carrying the keys (debug only):

```sql
SELECT
  id,
  properties.username AS username,
  properties.name AS name,
  properties.email AS email
FROM persons
WHERE
  (properties.username IS NOT NULL AND properties.username != '')
  OR (properties.name IS NOT NULL AND properties.name != '')
  OR (properties.email IS NOT NULL AND properties.email != '')
LIMIT 50
```

## Purge path (requires confirmation)

1. Use a **personal** PostHog API key with person write scope (never commit; never put in client env).
2. Prefer PostHog’s person property unset / batch delete tooling for project `214303`.
3. Re-run the verification query until counts are zero.
4. Keep an immutable receipt (who, when, before/after counts).

Client code already avoids writing these keys going forward (`PersonProperties` comments + identify scrubbing). This note is only for historical cleanup.
