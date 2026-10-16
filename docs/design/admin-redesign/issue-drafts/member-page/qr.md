## What

The member page redesign (Page 3, `/withdraw/[id]`) was approved on 2026-10-14. Its Referrals tab has an Invite card that shows:

- the invite link, with a copy button
- the invite code (6 characters, Crockford Base32, for example `K7M2QX`), with its own copy button
- a QR code of the invite link, with a download button

Today the tab shows one "Invite link" row with one copy button. The code has no line of its own, and there is no QR code or download.

Nothing in the repo makes a QR code today:
- The admin has no QR package.
- The customer app has none either.
- The lockfile has two QR packages, and neither helps. `jsqr` is used by `apps/api` to read PromptPay slip QRs and cannot make one. `toqr` comes in only through `@expo/cli` dev tooling.

The data is already there, so no API change is needed:
- `GET /admin/referrals/user/:userId` returns `user.referral_code`.
- The admin maps it to `referralCode`.
- `appLinks.invite(code)` builds `<NEXT_PUBLIC_APP_URL>/?ref=<code>`.

## Why it matters

- The approved design cannot be built as drawn.
- An admin who needs a scannable invite for a member has to paste the link into an outside QR website. That gives the member's invite link to a third party, and it can encode a mistyped link that credits nobody.
- Copying only the code means selecting part of the link by hand.

## Proposed change

1. Admin only. No API change, no migration, no flag. The tab still needs only the `viewer` role.
2. In `UserReferralsTab`, turn the invite rows into the Invite card: the link with a copy button, the code with a copy button (reuse `CopyButton`), and the QR with a download button.
3. Make the QR in the browser from exactly the `inviteUrl` string the card shows (`appLinks.invite(referralCode)`). No request goes to any server to draw or save it.
4. Main has no QR package, so one has to be added. Pick a small, maintained, permissively licensed encoder with no install scripts and no network calls, and pin it exactly. Do a dependency review in the PR: licence, size, transitive dependencies, advisories. Load it with a dynamic import only when the Referrals tab opens, so the rest of the member page does not grow.
5. The download saves a PNG named `gogocash-invite-<CODE>.png`, for example `gogocash-invite-K7M2QX.png`. Optionally also offer an SVG with the same base name. Use a quiet zone and error correction level M or higher, so a printed copy still scans.
6. Keep the QR dark on white in both light and dark mode, so it scans. Note it for `lint:dark-pairs` if the check flags it.
7. Show no QR and no download when the member has no code yet, matching today's rule that hides the link. Also hide the QR when the link base is not `https`. `appLinks` falls back to `http://localhost:19006` when `NEXT_PUBLIC_APP_URL` is unset, and a printed QR of that link would be dead.
8. Add Vitest tests for the cases below.

## Acceptance criteria

- [ ] The Referrals tab shows the invite link and the invite code on separate lines, each with its own copy button. The code button copies only the code, for example `K7M2QX`.
- [ ] A QR code of the invite link appears on the card. Scanning it with a phone opens the same `/?ref=<code>` link printed on the card.
- [ ] A test proves the QR encodes exactly the string shown as the invite link.
- [ ] Drawing and downloading the QR makes no network request.
- [ ] Download saves a PNG named `gogocash-invite-<CODE>.png`.
- [ ] A member with no referral code shows no link, no code, no QR and no download button.
- [ ] When the app base URL is not `https`, the QR and download are hidden. The text link behaves as today.
- [ ] The QR is dark on white in both light and dark mode.
- [ ] If a package is added, it is pinned exactly, its dependency review is written in the PR, and it loads only when the Referrals tab opens.
- [ ] No change to the API, schema or roles.
- [ ] `npm run lint:ci`, `npm run typecheck` and `npm test` pass in `apps/admin`.

## Where to look

- `apps/admin/src/components/referral/UserReferralsTab.tsx:146-149`: `inviteCode` / `inviteUrl` are built here; blank code means no link.
- `apps/admin/src/components/referral/UserReferralsTab.tsx:226-234`: today's single "Invite link" row and `CopyButton`.
- `apps/admin/src/components/ui/CopyButton.tsx`: the copy button to reuse.
- `apps/admin/src/lib/appLinks.ts:9-11`: `APP_BASE` falls back to `http://localhost:19006`.
- `apps/admin/src/lib/appLinks.ts:27-28`: `appLinks.invite(code)` builds `/?ref=<code>`.
- `apps/admin/src/lib/api/adminModulesApi.ts:927-953`: `getUserReferralSummary` maps `user.referral_code` to `referralCode`.
- `apps/admin/src/components/withdraw/WithdrawDetail.tsx:2155-2156`: where the tab is mounted on `/withdraw/[id]`.
- `apps/admin/package.json:43-65`: admin dependencies, no QR package.
- `apps/api/src/admin/referrals/referrals.controller.ts:146-148`: `GET /admin/referrals/user/:userId`, role `viewer`.
- `apps/api/src/admin/referrals/referrals.service.ts:959-964`: returns `user.referral_code`.
- `apps/api/src/common/referral-code.ts:21-24`: code format, 6 Crockford Base32 characters.
- `apps/app/src/auth/pendingReferral.ts:45`: the app's copy of the code pattern.
- `apps/api/package.json:240` and `apps/api/src/spend/mappers/parse-spend-file.ts:9`: `jsqr`, a decoder only, not reusable here.

## Pre-existing

Not a regression. The admin has never drawn a QR code. The member Referrals tab arrived in PR #2688 (2026-09-13) with the invite link and one copy button. The code row and the QR are new in the design approved on 2026-10-14.

## Related

- #3472: the customer app's new invite page also has a Save QR button. That issue is about counting those shares. It is a different surface (React Native), so no shared code.
- #2819: referral go-live plan. The `?ref=CODE` invite link this QR encodes is live.