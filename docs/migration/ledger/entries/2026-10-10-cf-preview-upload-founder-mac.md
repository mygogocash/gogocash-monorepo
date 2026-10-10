---
step_id: cf-preview-upload-founder-mac
environment: preview
plan_digest: none
operator: agent on the founder's machine, with the founder's existing wrangler login
approver: founder
approval_quote: "Go (Recommended)"
approved_at: 2026-10-10
pre_counts: none
post_counts: none
run_id: local
result: PASS
applies_to: preview
data_class: synthetic
---

The first Cloudflare preview upload, 2026-10-10. W-2 found that one Workers
Scripts:Edit token would expose all 27 Workers in the account, including
production Workers and other businesses' sites. The founder therefore chose
to upload from their own machine with the wrangler login already there,
creating no new credential, and approved this upload in chat ("Go").

Source: main 60860cdebe6d40e55f8f4d24326891760d462513. GitHub verified the
commit signature, the hidden-code scan of its tree was clean, provenance was
clean, and main had not moved. These are the same checks as the verify job
of workers-deploy.yml.

Uploaded, each new, with workers_dev off and no route at upload (Cloudflare
created_on, UTC):
- gogocash-admin-synthetic-api-preview, 2026-10-10T01:01:41Z. Secret
  SYNTHETIC_ADMIN_PASSWORD, preview-only and random; the founder's copy is
  in their keychain.
- gogocash-admin-preview, 2026-10-10T01:02:03Z, 4.18 MB compressed (Workers
  Paid). Service binding ADMIN_SYNTHETIC_API. Secrets NEXTAUTH_URL and
  NEXTAUTH_SECRET, both preview-only and random. No API_URL.
- gogocash-gateway-preview, 2026-10-10T01:02:42Z. Vars ORIGIN_BASE (the
  preview API origin) and DEPLOY_REVISION. No CF_EDGE_SECRET yet, so the
  API treats gateway traffic as unverified.

Test hosts: one Worker Custom Domain each for the admin and the gateway, on
throwaway names in the main zone. The preview app and the preview API stay
on Railway.

Results on Cloudflare's edge:
- Admin end to end 10/10:
  - sign-in with the synthetic secret
  - the mock password and a wrong password refused
  - the session carries the fixture role
  - BFF fixtures served as private, no-store
  - 401 without a session
  - the home page renders
  - the recovery path works
  - BFF sign-out is confirmed
  - /api/mock is closed
- Admin cookies are __Host- and __Secure- prefixed, with HttpOnly, Secure
  and SameSite.
- Gateway 7/7:
  - /health and /health/ready are byte-identical to direct calls
  - /app-chrome (TH, VN) is identical after decompression
  - CORS allows and denies the same origins
  - a client without Accept-Encoding gets identity encoding, as direct (the
    local wrangler gzip difference does not occur on the edge)
- Overhead measured from the founder's machine: about p50 +3 ms and p95
  +10 ms.

Open:
- Staff Cloudflare Access on the admin test host (the founder is adding it).
- The customer web Worker, which waits on read access to the scanned image.
- The gateway edge secret.
- Static admin pages send s-maxage=31536000.
- A CI token waits for a preview-only Cloudflare account.

Incident, same day (gateway open proxy, fixed):
- 02:25Z: the security review of the unmerged D2 phase 2 change found that
  the gateway resolved the request path against ORIGIN_BASE as a URL
  reference. A path beginning with two slashes therefore named another
  host. Confirmed on the preview API host and on the gateway test host: the
  gateway fetched an arbitrary host for the caller. No edge secret was
  bound, so no secret left the gateway, but it worked as an open proxy.
- Containment, under the founder's standing rollback approval: the preview
  API Worker Route was deleted, so traffic went straight to Railway again.
  The customer web Worker was checked and is not affected.
- Fix #3433 (merged 33985f073): the target is the origin, with the path
  copied by the URL pathname setter; any other origin is refused. Uploaded
  from the founder's machine as DEPLOY_REVISION 33985f073051. The same
  probes then got the API's own 404, and reads were identical to direct.
- 02:33Z: the route was restored to the fixed Worker. The P2 seven-day
  clock restarts at 02:34Z. The cutover monitor now rolls the route back at
  once if the probe ever leaves the origin again.
