---
name: gogocash-preview-check
description: >
  Check a merged admin redesign page on the PREVIEW admin and attach
  screenshots to its card. Use after a redesign piece merges and is promoted
  to preview, when a card says "Not done: a check on the preview admin with
  the piece on", or when asked for preview screenshots of an admin page.
  Read-only browsing as a dedicated Viewer test admin; refuses production.
---

# Preview check for merged admin redesign pages

The script works in two steps:
- **capture:** sign in to `https://admin-preview.gogocash.co` as the
  dedicated Viewer test admin, open each page and named state, wait for the
  network to settle, mask personal data, and save full-page screenshots
  (1280x800 by default; any widths with `--widths`; the dark theme as well
  with `--dark`) to a run folder. A capture never
  posts.
- **post:** after you have checked that folder, post it as it is to the card.

Scripts: `.claude/skills/gogocash-preview-check/scripts/`
- `preview-check.mjs` is the CLI;
- `preview-check-lib.mjs` holds the pure rules;
- `preview-check-browser.mjs` holds the Playwright guards.

It uses Playwright from the repo's `node_modules` with system Google Chrome,
so there is no new dependency. Founder decision: 2 Nov 2026 (#5307). The
security reviews of rounds 1 and 2 (#5315) are applied.

## What the check relies on

| Fact | Where it comes from |
| --- | --- |
| Preview admin is `https://admin-preview.gogocash.co`, Railway service `gogocash-admin-preview` (`admin-staging.gogocash.co` is an alias of it) | `knowledge/delivery/environments.md` |
| The redesign is on in preview because the service builds with `NEXT_PUBLIC_ADMIN_DESIGN_MIX=all`. It is a Railway variable passed as a Docker build ARG (`apps/admin/Dockerfile`) and inlined at build time, so a page appears only after preview rebuilds with the merge in it | `docs/design/admin-redesign/v2/README.md` sections 11 and 13, `apps/admin/src/config/adminDesignMix.ts` |
| Admin sign-in is email and password only: the NextAuth credentials provider on the admin host. The admin server forwards it to `POST /admin/login` with the `x-admin-forwarder` secret. There is no Google SSO or Firebase for admins, and a direct API login is refused (403 `ADMIN_FORWARDER_REQUIRED`) | `apps/admin/src/app/api/auth/[...nextauth]/route.ts`, `apps/admin/src/lib/adminSignIn.ts`, `apps/api/src/auth/admin-forwarder.guard.ts` |
| A headless password sign-in works through the admin host: `GET /api/auth/csrf`, then `POST /api/auth/callback/credentials` with `json=true`. That is exactly what the sign-in form's `signIn("credentials", { redirect: false })` sends. CI's acceptance check A2b does the same | `scripts/railway-acceptance.sh` (A2b) |
| Cloudflare Access sits in front of every admin host. Without a service token, `/signin` answers 302 to `gogocash.cloudflareaccess.com` (probed 2 Nov 2026). The admin origin also verifies the Access JWT, so the Railway domain is no way around it | `apps/admin/src/lib/cloudflareAccess.ts`, `.depot/workflows/pre-deploy-verify.yml` |
| The API's origin gate covers only `/admin/session/refresh` and `/admin/session/logout`. The NextAuth sign-in never calls them, so the gate does not affect this check | `knowledge/delivery/admin-session-origin.md` |
| The API's role checks are **opt-in per route**. A route without `@Roles` takes any signed-in admin, so a Viewer can still POST some routes (`change-password`, `notifications/read`, `notifications/read-all`, `bff/logout`). The read-only guarantee therefore comes from the script's network allowlist, not from the role | `apps/api/src/admin/roles.guard.ts` |
| Sign-in is rate limited: 5 a minute for each client and email, with a backoff lockout. Never retry in a loop | `apps/api/src/admin/admin.controller.ts` (`login`) |

## Known limit: where the password goes

The manifest check proves the API host that the browser bundle calls
(`NEXT_PUBLIC_API_URL`, baked in at build time). It cannot prove the runtime
`API_URL` the admin server uses for sign-in
(`apps/admin/src/lib/backendProxy.ts`, `apps/admin/src/lib/api.ts`). The admin
has no unauthenticated route that names its upstream. Only forgot-password,
reset-password and accept-invite pass the BFF without a session, and they are
writes.

If preview's runtime `API_URL` were ever pointed at production, the password
would go to production's `/admin/login`. It would fail there, because the
account must never exist on production, and production would record a failed
login. Before a run, nobody but the founder can confirm the runtime variable on
the `gogocash-admin-preview` Railway service.

## When to use it

After a redesign PR merges **and** is promoted to preview (see
`gogocash-promote`). The check closes the card's "Not done: a check on the
preview admin with the piece on".

## One-time setup (founder)

Do these on the Mac that runs the agents. Nothing here goes in the repo.

1. **Create the test admin on preview.**
   - Sign in to `https://admin-preview.gogocash.co` as a Super Admin, open
     Admin users and choose Invite.
   - Use an address you control that is used for nothing else, for example a
     `+preview-check` alias of a team mailbox.
   - Set the role to **Viewer** and the scope to **HQ** (all countries). The
     script refuses any session that is not exactly Viewer, in both the admin
     role and the API role: it signs out and stops.
   - Open the invite email (the link lasts 7 days) and set a long random
     password from your password manager.
   - Create this account on preview only. It must never exist on production.

   What a Viewer cannot check: reads on a higher API floor answer 403. That
   covers Store catalog, Money operations, Partner apps and Sponsors (Admin);
   Transactions (Editor); and Referral program, quest score and media status,
   Brand grouping and Stuck reservations (Super Admin). The run shows these as
   failed `403` calls. Report such a page as "not checkable with the Viewer
   account", not as a defect.
2. **Store the password in the keychain.** In Terminal:

   ```bash
   export PREVIEW_ADMIN_EMAIL='<the test admin email>'
   security add-generic-password -U -s gogocash-preview-admin -a "$PREVIEW_ADMIN_EMAIL" -l "GoGoCash preview test admin" -T "" -w
   ```

   - `-w` is the last option, so `security` asks for the password twice and
     hides it as you type. It never appears on the command line or in shell
     history.
   - `-T ""` matters. By default, the program that creates a keychain item is
     trusted to read it without a prompt. Here that program is
     `/usr/bin/security`, which means any process running as you could read
     the item silently with `security find-generic-password -w`. `-T ""`
     removes that default, so every read asks you first.
   - Add the `export PREVIEW_ADMIN_EMAIL=...` line to `~/.zshrc`. The email is
     not a secret.
3. **Give the check its own Cloudflare Access service token.**
   - In Cloudflare Zero Trust, create a service token named
     `gogocash-preview-check` with a **duration of one year** (`8760h`). You
     own it: note the expiry date, and refresh it before then.
   - On the Access application for `admin-preview.gogocash.co` **only**, add
     a policy with the action Service Auth that includes this token.
   - Do not add it to the `admin.gogocash.co` application, and do not reuse
     the CI token `gogocash-ci-acceptance`: that one also opens production.
   - Store both halves. Each command asks for the value at a hidden prompt:

   ```bash
   security add-generic-password -U -s gogocash-preview-cf-access -a client-id -l "GoGoCash preview Access client id" -T "" -w
   security add-generic-password -U -s gogocash-preview-cf-access -a client-secret -l "GoGoCash preview Access client secret" -T "" -w
   ```
4. **Check it**, without printing a value:

   ```bash
   security find-generic-password -s gogocash-preview-admin -a "$PREVIEW_ADMIN_EMAIL" >/dev/null && echo "password stored"
   security find-generic-password -s gogocash-preview-cf-access -a client-secret >/dev/null && echo "access token stored"
   node .claude/skills/gogocash-preview-check/scripts/preview-check.mjs --page /dashboard
   ```

   With `-T ""`, each run shows a macOS prompt for `/usr/bin/security` on each
   of the three items. The script waits up to 60 seconds for each.
   - **Allow** lets this one read through and asks again next time. This is
     the safe choice.
   - **Always Allow** adds `/usr/bin/security` to the item's trusted list.
     From then on, any process running as you reads it without a prompt, which
     is the same as leaving out `-T ""`. That is acceptable only because the
     account is a Viewer on preview and the token opens only the preview
     Access application.

## Where the credentials live

- **Every credential stays in Node:** the password, the Access token, the
  NextAuth session and any Access cookie.
- **Node talks only to the exact admin origin:** scheme, host and port, here
  `https://admin-preview.gogocash.co`.
  - Any other URL is refused before a byte is sent.
  - The Access token is attached per request, and only to https requests on
    that origin, so it never travels in cleartext.
  - A request or redirect to the admin host over `http://`, or on another
    port, is blocked and counted, and the run fails.
- **Chrome holds none of them.**
  - It gets no stored cookies, and `Set-Cookie` is removed from everything it
    receives.
  - Every request to the admin origin is served from Node. Node's own calls
    never follow redirects automatically:
    - a redirect between pages comes back to Chrome as a fresh navigation,
      which is guarded again;
    - a sub-request redirect is followed by Node only within the admin origin,
      up to 5 hops, with each hop checked by the same request rules;
    - a sub-request redirect to any other origin goes back to Chrome, which
      holds no credential.
- **Chrome resolves only two names:** `media-staging.gogocash.co` (preview's
  catalog media) and `placehold.co`. It runs with `MAP * ~NOTFOUND` plus
  those two `EXCLUDE` entries, and `--no-proxy-server`.
  - The admin host and every production host are unresolvable inside Chrome,
    trailing-dot spellings included.
  - So a request that escapes the route guard, such as a pagehide beacon, a
    keepalive fetch, a shared worker, a WebSocket or a redirect hop, never
    leaves the browser. Chrome does not always report such escapes, so the
    run cannot always count them, but none of them can resolve the admin host
    or carries a credential.
  - An image from any other host shows as broken. The run folder lists it
    under "not loaded (host not on the allowlist)"; that is the allowlist, not
    a defect.

## Run the check (agents)

1. **Confirm the merge is live on preview.**
   - Before it signs in, the run reads `/env-manifest.json`. It refuses
     unless the build is an admin build that calls `api-preview.gogocash.co`
     or `api-staging.gogocash.co`.
   - It prints `Live build: <sha>`.
   - After `git fetch origin`, check
     `git merge-base --is-ancestor <merge-sha> <live-sha>`. If the merge is
     not an ancestor, the piece is not on preview yet: stop and report
     "waiting on promote". Do not promote it yourself unless the card says
     to.
2. **Capture.** It never posts:

   ```bash
   node .claude/skills/gogocash-preview-check/scripts/preview-check.mjs \
     --card 4205 --page /conversion \
     --states "approved=query:status=approved;panel=row:1" \
     --widths 390,768,1024,1280 --dark
   ```

   - `--page` takes one or more routes, repeated or comma-separated.
   - `--states` takes named views, with `;` between them. Each kind can press
     only one kind of control:
     - `query:<k=v>` opens the page with those query parameters (prefer it for
       filters);
     - `click:<exact name>` presses a **tab or link** with that name, never a
       button;
     - `row:<n>` presses the **View or Open** button of data row n, to open
       its side panel. A row without one is reported, and nothing is pressed.
       Below 768px the kit DataTable draws stacked cards in place of rows, and
       row n is then card n: its View or Open in the card's "Actions for ..."
       group. So `panel=row:1` captures the side panel at 390 too.
   - `--widths <list>` takes comma-separated widths (repeatable), each from
     320 to 2560, such as `--widths 390,768,1024,1280`. The list replaces the
     default 1280, so name 1280 if you want it. Each width is captured in the
     order given, with no repeats. A width outside the range is refused.
   - `--mobile` is kept as an alias: it adds 390. Alone it gives 1280 and 390
     as before; beside `--widths` it adds 390 to that list unless it is there.
   - `--dark` captures every page, state and width a second time with the dark
     theme, after the light capture of that width. The theme is set the way the
     admin itself keeps it: the browser's saved `theme` choice (`dark`) on the
     admin origin, which its inline theme script reads before the first paint,
     with the browser's dark color scheme as well. It is a browser-side
     setting only. No request is sent, no write goes out, and the Light / Dark
     toggle is never pressed.
   - Each result also records `drawnTheme`, the theme the page really drew
     (the admin puts `dark` on `<html>`). A shot whose page drew another theme
     than the one asked for is flagged, for example "asked for dark, page drew
     light", so a dark shot is never labelled by the request alone.
   - File names are `NN-<route>[--<state>]-<width>.png` for light and
     `NN-<route>[--<state>]-<width>-dark.png` for dark (for example
     `02-conversion-768-dark.png`). `report.json` gives each result a `width`
     and a `theme`, and `comment.md` has a Theme column and the theme in each
     heading and image text.
   - All of these count toward the 50-screenshot cap of one comment: pages x
     (1 + states) x widths x themes. Four widths in both themes is 8 shots for
     each page and state, so split a larger run.
   - Screenshots, `report.json` and `comment.md` go to
     `.verify-evidence/preview-check/<stamp>-card<n>/` (gitignored), or to
     `--out <dir>`. The folder must be new or empty: a capture never writes
     over screenshots you may already have checked. `report.json` records each
     screenshot's SHA-256. The run prints the exact `--post` command for that
     folder.
3. **Judge every screenshot in that folder.** Open each PNG.
   - **Personal data first.** The mask draws magenta boxes over:
     - emails, IP addresses (IPv4, and IPv6 in full or shortened with `::`),
       and phone, account, member and id numbers;
     - person columns, in English or Thai headers, row headers included, and
       a column or fact headed exactly By, Who, Admin or Friend, or one or two
       words then "by" ("Given by", "Sent by"; not "Sort by", "Search by" or
       "Matched by");
     - the value next to a person label (Name, Account name, Holder, Created
       by, Owner, Member, Email, Phone, IP and others), as in the Withdraw
       "Pay to" list;
     - selects and inputs holding personal data, avatars, and labelled text
       such as `LINE: @id`;
     - name chips next to an initials avatar (letters with their Thai marks,
       digits, `_`, `.`, `-`, or `?`), such as the member drill-down chip
       "Full Name · username", member cells with a "Copy user ID" button
       (also "Copy friend user ID" and the like), and any element marked
       `data-pii`.

     On preview, these are masked whole:
     - every open side panel or dialog, titles included, because a panel title
       often holds a member's name;
     - on a member page, the four places that draw the member's name, or their
       user ID when they have no name, at every width. Each is found by the
       structure that draws it, never by its text:
       - the member hub header (`section[aria-label="Member"]`: full name,
         initials, username), on the hub;
       - the `DrillHeader` chip beside a section page's title: the element
         next to the `h1` that holds an `aria-hidden` initials circle drawn
         as text, then "<name> · <username>". It is masked whatever the
         circle holds: a user ID ("66"), a Thai LINE name ("น้"), a username
         starting with a digit or `_`, "MiniPay 0x…", or an emoji;
       - the whole breadcrumb (`nav[aria-label="Breadcrumb"]`), which ends
         with the member's name ("Users › GoGoCash users › Somchai Jaidee ›
         Login history");
       - every link back to the member's hub (same origin and path, no
         `section`), which is how a section page's back link "← Somchai
         Jaidee" is drawn.

       A member page is one whose address has `/withdraw/<id>` anywhere in
       its path (under a base path, behind a trailing slash, or deeper), or
       one that draws the hub header or a `DrillHeader` chip. When unsure, it
       is treated as a member page, so the mask fails closed;
     - below 768px, the heading of every stacked card the kit DataTable draws
       in place of a row (`li[data-row-key] [data-row-anchor]`). It is the
       row's title, such as "Membership of <name>", "Admin <name>" or "Score
       of <member>", so a name masked in its column at 1280 stays masked at
       390.

     The classic member page (`/withdraw/[id]?classic=1`) is not a redesign
     page: its heading can show the member's name from `?name=`. Do not
     capture it.

     Free text that names a person outside those places is **not** detected.
     Check every shot for anything left unmasked. If you find any, do not post
     the folder; report what leaked and where.
   - If the mask cannot be applied to a page, no screenshot is written. The
     run fails, and the folder cannot be posted.
   - Then compare the page with its board.
   - The table in `comment.md` flags these:
     - landed on `/signin`, `/403` or the Access login;
     - an HTTP error;
     - `Kit no` (the redesign kit is not on the page, so the piece is off or
       the build lacks `all`);
     - uncaught page errors;
     - failed calls;
     - a state that could not be reached;
     - a page that drew another theme than the one asked for;
     - a failed mask.
4. **Post the folder you checked.** Never capture again to post:

   ```bash
   node .claude/skills/gogocash-preview-check/scripts/preview-check.mjs \
     --post .verify-evidence/preview-check/<stamp>-card4205 --card 4205 \
     --verdict pass --note "Matches boards 1A to 1C at both widths."
   ```

   `--post` opens no browser and does not sign in. It works like this:
   - It re-checks the folder's `report.json`: no blocked request and every
     mask applied.
   - It checks each screenshot. Each must be a plain file in that folder (never
     a symlink), a real PNG, and byte for byte the file that was captured: its
     SHA-256 must match `report.json`. A screenshot that changed after your
     check is refused.
   - It writes the verdict into `comment.md`.
   - It confirms that `mygogocash/gogocash-monorepo` is private. The repo is
     fixed and there is no flag to change it.
   - It posts with `gh issue comment <card> --body-file comment.md --attach
     ./<file>.png` (gh 2.103 or later; this also works on a PR number).

## How to report

- **Pass:** the comment with `Preview check: Pass`, a one-line note and the
  screenshots. Tick "a check on the preview admin with the piece on" on the
  card, with the comment link.
- **Defect:** the comment with `Preview check: Defect`, the note naming what
  is wrong and which board it breaks, and the screenshot that shows it. File
  or append a follow-up in the house style (`gogocash-issue-style`). Do not
  fix it inside the check.
- **Fail:** the run prints `FAIL`, writes `Preview check: FAIL` into
  `comment.md` and exits 1, and `--post` refuses the folder. This happens when:
  - the browser tried a write or a production host;
  - a request or redirect went to the admin host over `http://` or on another
    port;
  - Chrome reported a request that escaped to the admin host;
  - a mask failed.

  Report the blocked lines. If a blocked POST is really a read the page needs,
  confirm in `apps/api` that its handler only reads, then add it to
  `READ_POST_PATHS` in `preview-check-lib.mjs` in a reviewed PR.
- **Blocked:** post nothing on the card if the piece is not on preview, the
  manifest is refused, Access refuses, or sign-in fails. Report the blocker
  and the exit code. A page whose data answers `403` to the Viewer is blocked
  by role, not a defect.

Exit codes:
- `0` done;
- `1` the run failed: a write, production or other-scheme request was blocked,
  or a mask failed;
- `2` refused (production, wrong role, a bad manifest, a run folder that is
  not empty, a changed or invalid screenshot at post, a repo not confirmed
  private), or a usage error;
- `3` setup is missing (keychain, Access, browser).

## Safety

Each rule is enforced in code and pinned by `preview-check.test.mjs` and
`preview-check-browser.test.mjs`.

- **Preview only.**
  - The script refuses any production base before it reads the keychain. That
    covers `admin.gogocash.co`, `admin-beta`, the production API and customer
    app hosts, and the `*-production.up.railway.app` domains. It accepts only
    the preview admin (https) or `localhost`.
  - Chrome resolves nothing but the two allowed hosts. A route guard also
    aborts and counts direct requests to production.
  - Node talks only to the exact admin origin, and sends the Access token only
    over https.
  - On preview, the manifest must name the preview API before the password is
    even read. See the known limit above.
  - A local base must name a `-localtest` keychain item, and never reads the
    real preview password.
- **Viewer only.** The admin role and the API role must both be exactly
  `viewer`. Any other session is signed out and the run stops (exit 2).
- **Read-only.** Only browsing; never press Save, Apply or Confirm.
  - The browser may send only GET, HEAD and OPTIONS, plus five read-only POSTs
    on the admin host (`READ_POST_PATHS`). Every other request is aborted,
    whatever the letter case of its method, and counted. Sign-out paths are
    aborted too.
  - `click:` presses only tabs and links; `row:` presses only View or Open.
  - Every `confirm()` is cancelled.
  - The run signs out the way the admin does: it revokes the API session,
    then clears the NextAuth cookie. That happens at the end, after a refusal,
    and after a crash.
- **No secret in output.**
  - Every debug, logging and remote-browser variable is deleted before
    Playwright loads: `DEBUG`, `DEBUG_FILE`, `NODE_DEBUG`, `PWDEBUG`, `PW_*`,
    and `SELENIUM_*`, which would send the browser to another machine.
  - The password comes only from `/usr/bin/security find-generic-password -s
    gogocash-preview-admin -a "$PREVIEW_ADMIN_EMAIL" -w`, through
    `child_process` with no shell. It stays in memory: never argv, logs,
    URLs, the page or a screenshot.
  - Sign-in errors print a known code, never server text.
  - Every printed line is redacted first and cut after. Uncaught errors are
    redacted too.
  - No trace, HAR or video is recorded.
  - Never paste a value into chat, a card or a commit.
- **Personal data.**
  - Screenshots are masked by default.
  - A failed mask writes no screenshot.
  - Only the folder the agent checked is posted, its screenshots verified by
    SHA-256, and only to the private repo.
- **Do not loop sign-in.** A refused sign-in means the account or keychain is
  wrong. Retrying runs into the lockout.

## If a value leaks

If the password, the Access client secret or a session cookie ever shows in
output, a transcript, a comment or a commit, treat both as compromised:
1. Rotate the password (below).
2. Create a new Access service token, swap it into the Service Auth policy,
   and **revoke the old one**.
3. Store the new values with the hidden-prompt commands in setup steps 2 and
   3.
4. Delete the exposed copy: edit or delete the comment, and purge the
   transcript where you can. Deleting the text alone is not remediation.
5. Check Access logs and the admin's Platform activity for use of the test
   account.

## Rotate or disable the account

- **Rotate the password:**
  1. Sign in to the preview admin as the test admin, open Account settings and
     change the password. Or a Super Admin uses Reset password on Admin users.
  2. Delete the old item, then store the new password. Deleting first matters:
     it is not verified that `-U` resets the item's access list to `-T ""`, and
     a new item always starts with the setup's prompt-on-read access.

     ```bash
     security delete-generic-password -s gogocash-preview-admin -a "$PREVIEW_ADMIN_EMAIL"
     security add-generic-password -s gogocash-preview-admin -a "$PREVIEW_ADMIN_EMAIL" -l "GoGoCash preview test admin" -T "" -w
     ```
- **Rotate the Access token** before its one-year expiry, or at once after a
  leak:
  1. Create a new token in Zero Trust and swap it into the Service Auth
     policy.
  2. Delete the two old keychain items (see Disable, step 3), then store both
     halves with the two commands in setup step 3.
  3. Revoke the old token.
- **Disable:**
  1. A Super Admin removes the test admin on Admin users. The API looks the
     account up on every request, so any open session stops at once.
  2. Revoke the Access service token.
  3. Delete the keychain items:

  ```bash
  security delete-generic-password -s gogocash-preview-admin -a "$PREVIEW_ADMIN_EMAIL"
  security delete-generic-password -s gogocash-preview-cf-access -a client-id
  security delete-generic-password -s gogocash-preview-cf-access -a client-secret
  ```

## Change the tool

Prove changes against a LOCAL mock admin, never preview.
- The mock signs `viewer@...` in as a Viewer.
- A local base must use a keychain service whose name ends in `-localtest`.
- On a local base, side panels, the member hub header, stacked card headings
  and a member page's chip, breadcrumb and back link are not masked whole,
  because mock data is fake. The other masking rules still apply.
- Use a **production build**, as preview does. Under `next dev` the page stays
  on "Loading…". The dev client's HMR WebSocket cannot connect, because Chrome
  can neither resolve the admin host nor, from a page served by Node, open a
  local socket.
- `ALLOW_MOCK_ADMIN_PASSWORD=true` lets the mock password work outside dev.
  The `NEXTAUTH_SECRET` below is a throwaway placeholder.

```bash
cd apps/admin && env -u NEXT_PUBLIC_API_URL NEXT_PUBLIC_ADMIN_DESIGN_MIX=all npx next build
env -u NEXT_PUBLIC_API_URL ALLOW_MOCK_ADMIN_PASSWORD=true NEXTAUTH_SECRET=local-placeholder \
  NEXTAUTH_URL=http://localhost:3157 npx next start -p 3157
security add-generic-password -U -s gogocash-preview-check-localtest -a viewer@gogocash.co -w 1234   # mock password, not a secret
PREVIEW_ADMIN_EMAIL=viewer@gogocash.co node .claude/skills/gogocash-preview-check/scripts/preview-check.mjs \
  --base http://localhost:3157 --keychain-service gogocash-preview-check-localtest --page /conversion
node --test .claude/skills/gogocash-preview-check/scripts/
security delete-generic-password -s gogocash-preview-check-localtest -a viewer@gogocash.co
```

The browser tests need Google Chrome and are skipped without it. A local
run's comment says "LOCAL admin, not the preview admin".

## Preview member capture (customer app, for Pixel)

`scripts/preview-member-capture.mjs` signs the dedicated **test member** in on
the customer preview, saves signed-in screenshots, and signs out. It is
separate from the admin check above. Item 121; founder approved 12 Dec 2026
("a Harry worker, on preview only").

```bash
node .claude/skills/gogocash-preview-check/scripts/preview-member-capture.mjs \
  --out ./member-shots --page / --page /wallet
```

`--page` repeats (default `/`); `--width` and `--height` set the viewport
(default 430x932). `--out` must be new or empty: screens are written to a
staging directory beside it and moved into `--out` only after sign-out is
proven, so a failed run leaves nothing partial and two runs never mix. The
only non-read requests that reach the preview API are the terms sheet
(`/pdpa/consent`), the sign-in and its token refresh (`/auth/log-in`,
`/auth/refresh`) and three balance-read POSTs (`ALLOWED_API_WRITES` in
`preview-member-lib.mjs`). Any other write, such as
the locale sync the app fires on every page load, is aborted and printed as
`blocked`; the screens still load without it.

Behind a TLS-inspecting proxy, add `NODE_USE_ENV_PROXY=1`. It prints saved
file paths and a few status lines, never the password.

- **The member.** Display name `pixel-test-member`, email sign-in
  `pixel-test-member@example.com` (a reserved domain, no real person), made
  through the preview app's own email sign-up. No code is sent to anyone.
- **The password** lives only in the login keychain, service
  `gogocash-preview-test-member`, account = the email. The script reads it
  in-process with `/usr/bin/security` (no shell) after the preview checks pass.
  Override the account with `PREVIEW_MEMBER_EMAIL`. Inherited Playwright debug
  and remote-browser settings (`DEBUG`, `DEBUG_FILE`, `PWDEBUG`, `PW_*`,
  `SELENIUM_*`, ...) are removed first and their names printed: Playwright's
  debug log writes a typed value in clear, so `DEBUG=pw:api` in the shell would
  put the password in a file or on stderr.
- **No real member on screen.** Unlike the admin check, this capture masks
  nothing. Instead the login, a `PREVIEW_MEMBER_EMAIL` override included, must
  be on a domain reserved for tests (RFC 2606: `example.com`, `example.net`,
  `example.org`, or a `.test`, `.example`, `.invalid` or `.localhost` name), so
  no real person can own the account. Any other login is refused before the
  network and the keychain.
- **Fails closed.** There is no `--base`. Before the keychain is read, it
  requires: `preview.gogocash.co/env-manifest.json` names
  `https://api-preview.gogocash.co`; that API's `/offer/deployment-proof`
  says `preview`; its `/offer/isolation-attestation` reports Firebase
  `staging` and an isolated gate. The browser aborts every request the page
  makes to a production host (`isProductionHost` in `preview-member-lib.mjs`:
  every host the admin check refuses, the former beta hosts included, plus
  production Firebase Hosting; case and trailing dots ignored). Playwright
  routes only the first request of a redirect, and Chrome follows each hop
  itself, so Chrome is also started with a resolver rule that maps every one
  of those hosts, and any `*-production.up.railway.app` service, to NOTFOUND,
  each with and without a trailing dot, and with no proxy (`memberChromeArgs`
  in `preview-member-lib.mjs`, `productionResolverRules` in
  `preview-check-lib.mjs`). A hop to production then fails with
  `net::ERR_NAME_NOT_RESOLVED`. Unlike the admin check, this is a denylist,
  not an allowlist: the member app loads Firebase and other Google hosts. The
  login and the password are typed only into a form whose own document is
  exactly on `https://preview.gogocash.co` (scheme, host and port), checked
  inside the page in the same step that sets the value (`typeOnPreview`), so
  a page a redirect took off the preview gets nothing. That step runs in an
  isolated world the script creates over the DevTools protocol, not in the
  page's own world: page scripts share the document but none of that world's
  objects, so they cannot change what the check reads or see the value before
  it is in the field. Playwright's `fill()` and `evaluate()` run in the page's
  world and are not used; `fill()` also focuses the field and then inserts the
  text through the page keyboard, so a navigation in between would send the
  text to the new page.
  The browser's own Firebase key is bound to staging too: the
  password goes to Firebase before it reaches the preview API, so every request
  to Firebase Auth is held until its Web API key resolves, through Firebase's
  public project-config answer, to the staging project (number
  `729804769570`, see `apps/admin/docs/FIREBASE_STAGING_INTERNAL_REVIEW.md`).
  Another project's key, or one that cannot be resolved, aborts the request,
  and the run refuses before the password is typed.
- **What a run changes.** The sign-in is a write: it opens a session for the
  member. Each run is a fresh browser, so it accepts the terms sheet again, and
  the log-in links that browser's consent id to the member on the server (an
  account-link identity). A token refresh (`/auth/refresh`) issues a new
  token pair and makes the same link; the web app usually refreshes through
  Firebase, so a short run rarely sends one. Those rows stay after sign-out,
  and the tokens stay valid until they expire: sign-out revokes nothing on the
  server. Every other write is aborted.
- **Sign-out.** The web logout currently hangs on "signing out" in a fresh
  browser (`resolveCurrentWebPushDevice` awaits `serviceWorker.ready`, which
  never resolves with no service worker; #9211). The script waits 10 seconds,
  then wipes its own browser context and checks that `/profile` goes to
  `/login`. That ends the browser's session only; it does not revoke the
  server-side one.
- **A wallet error means no fee rate.** Preview had no fee-rate record until
  12 Dec 2026, and while it had none, `/wallet` showed a load error with
  "Withdrawals are temporarily unavailable" for every member: `POST
  /withdraw/check` and `/withdraw/list-check` answer 400 with that message
  when the database has no fee rate (#9212). The wallet loaded in the 12 Dec
  2026 run that proved the resolver and origin guards. If the error comes
  back, it is preview data, not the script, the allowlist or the member; the
  home and profile screens still load, with a dash in their balance fields.
  The run prints `warn: <page> loaded with failed calls, ...` for any page
  whose preview API calls answered 400 or above, so a saved error screen is
  never mistaken for the design.
- **What the images prove.** A published directory comes from one completed
  run: the sign-in was accepted, the app left `/login`, no captured page sent
  the member back to `/login`, and sign-out was proven afterwards. It does not
  prove that each image shows the member view you wanted. Before each shot the
  script waits up to 15 seconds for the app's loading indicator (a
  `role="progressbar"` with no `aria-valuenow`) to go, and prints `warn: <page>
  still showed a loading indicator ...` when one stays. A bar that shows a
  value, such as the guide's credit-score bar, is content and does not hold
  the shot. It cannot wait for an indicator that has not
  rendered yet, and a public route looks the same with or without a session.
  Look at every image before using it; the home image should show the username
  and its initials and nothing else personal.
- **Do not loop.** A refused sign-in means the keychain or the account is
  wrong. Fix that, do not retry.
- **Delete the member** (preview only). Signed in as the member, Profile →
  Account Setting → Request account deletion (type DELETE) schedules the
  30-day anonymizing purge, which also removes the Firebase login. The preview
  isolation attestation reports cron off, so the purge may never run; to
  remove the login now, delete the user in the Firebase console, project
  `gogocash-staging` (Authentication → Users), a console action to ask the
  founder for. Then drop the keychain item:
  `security delete-generic-password -s gogocash-preview-test-member -a pixel-test-member@example.com`.
  (`/account-deletion` on the web is an information page, not the action.)
- **Tests:** `node --test .claude/skills/gogocash-preview-check/scripts/preview-member-lib.test.mjs .claude/skills/gogocash-preview-check/scripts/preview-member-capture.test.mjs`
  (no network and no keychain). Five cases drive a local Chrome or Chromium
  and fail when neither can start, as the capture needs one too: a skipped
  case would let a regression pass. One loads blank pages for the loading
  selector. One starts Chrome as the capture does and checks that no
  production host resolves while every other host reaches a local stand-in
  server. One follows redirects from that server: a hop to production fails to
  resolve, a hop to another host gets nothing typed, and a control Chrome
  without the rule does reach the stand-in, so the case proves the rule and
  not the request guard. One serves the sign-in form on the preview origin and
  on near misses (a trailing dot, another port, `http`, a look-alike host) and
  checks that only the preview origin receives the value. One serves pages
  whose scripts redefine the field's document to claim another origin and
  replace the field's value setter: a page off the preview that claims to be
  on it still gets nothing, and on the preview the value is typed without the
  page's setter seeing it. The second file runs
  the real script on inputs it refuses before the network, the keychain and
  the browser, and checks that the script starts Chrome and types only through
  the guarded helpers. The member login case runs behind a dead local proxy,
  so even a regressed check could not reach the preview.
