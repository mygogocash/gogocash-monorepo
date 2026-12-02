# Replay a recordings PR on a merge with current main before passing it

- Lesson: Replay a recordings-only PR's real-MongoDB spec on a merge with current main before calling it ready, because a main change that gives a provider in the booted module a new dependency breaks the spec at boot while PR CI stays green (`test:ci` skips `*.mongo.spec.ts`). Add the module that supplies the dependency to the spec's `modules` list, and leave every fixture unchanged.
- Why: #7381 replayed 8/8 at its head but failed 8/8 at boot once merged with main, after #7335 made `AuthAdminGuard` need `AdminGuardAccountsPort` (provided by `AdminGuardAccountsModule`) and `PolicyModule` lists the guard as a provider. The fix was two lines in the spec and no fixture change.
- Source: #7381 (#6462 Part 13, PR A), fix round 1
