# Learn infra teardown runbook (#1029)

Execute **after** the Learn teardown code PR is live in production
(Cookie Settings → `/privacy-center`, Learn Center → GitBook, Learn SSO gone).

## Done (2026-07-27)

- Final mongodump of `gogocash-learn` (gzip archive) + `mongorestore --dryRun` OK
  - Local path: `~/Developer/gogocash-backups/gogocash-learn-final-2026-07-27.archive.gz`
- Temporary Railway TCP proxy for the dump was created then removed
- Orphan Railway service `@gogocash/cms` (`abe69dc5-0e04-421a-becb-0f1411deab8b`) removed
- Landing repo search for `PAYLOAD_URL` returned no hits (Gate 0 clear)

## Blocked until production Gate 1

`curl -sL https://gogocash.co/ | grep -c learn.gogocash.co` must be **0**
(and `llms.txt` must not list Learn pillars). Today prod still serves the old
`llms.txt` / `sameAs` until the customer app redeploys.

### Remaining steps

Railway project `9b10473a-2831-4115-a69d-091e41f0511f`, environment production
`b24540c5-dc62-4585-9285-86485e86a399`.

1. Delete custom domain `learn.gogocash.co`
   (`cbc71693-3b20-49a9-8f82-6cf9a0f7cb36` on service `gogocash-learn-production`)
2. Remove service `gogocash-learn-production` (`1ccc0142-62ee-45d8-a0e3-514b8e15067b`)
3. Confirm the legacy Learn-only Mongo service ID
   `879c4499-7229-41cb-870d-027df0696241` remains absent. The current production
   service inventory contains `MongoDB` (`d545beca-1257-4c2a-8270-3999a83d9dcf`);
   that is the live money-path database and must not be touched.
4. Cloudflare: delete `learn` / `learn-preview` / `preview-learn` CNAMEs + rules
5. Strip stray `EXPO_PUBLIC_LEARN_URL` / `LEARN_SSO_*` from Railway + EAS
6. Remove `learn.gogocash.co/sitemap.xml` from Google Search Console / Bing
7. Confirm `dig learn.gogocash.co` → NXDOMAIN

## Rollback

- Restore archive with `mongorestore --gzip --archive=…` onto a fresh Mongo
- Re-create Railway service + domain only if a temporary Learn host is required
  (not expected)
