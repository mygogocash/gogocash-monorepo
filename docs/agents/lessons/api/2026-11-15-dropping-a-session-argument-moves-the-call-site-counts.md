# Dropping a session argument from a model call moves the generated call-site counts

- Lesson: Any change to whether a model call names a session (adding or removing `{ session }`, renaming the variable) changes "model calls that pass a session" in `docs/migration/call-sites.*` and `docs/migration/stage-1-modules.*`, not only a module move. Run `npm run audit:call-sites -w gogocash-api` and commit the four regenerated files with the change, then run `src/audit` with `--no-cache`.
- Why: In #6564 removing the unused `session` parameter of `ensureUserReferralCode` took the count down by one (466 to 465 on main at `eacd90bfef`) and failed three tests in two `src/audit` suites (the call-site list, its page and the Stage 1 module table) while the util's own specs were green.
- Source: #6564 (`apps/api/src/user/referral-code.util.ts`); the scan is `apps/api/src/audit/call-site-inventory.ts`
