# Affected-spec planners miss name-based fixture lookups and jest setup files

- Lesson: An import graph does not see every input a spec depends on. Some inputs are reached without an import:
  - A recorded spec reaches its recordings folder by a bare name: `useRecordedApp('<name>')`, `useAdminSlice('<name>')` and the helpers that pass the name on join it to `src/test-support/recorded/`.
  - A spec can load a script outside apps/api by `require(resolve(__dirname, '../../../../scripts/x.cjs'))`.
  - Every spec loads the jest setupFiles and the files under apps/api outside src and test without importing them.
  - A file can read a whole folder, or a file by a computed name, from a path it builds. Map that folder, but never an anchor such as apps/api, its src or test folder, or the repository root: every change is under an anchor, so an anchor node selects every spec that builds such a path. Follow a name bound to an anchor into the paths built from it instead (`join(REPO_ROOT, 'docs', 'x.json')`), or dropping the anchor drops those reads too.

  Check an affected rule on the real tree with a repo-level test whose expected bindings come from the call sites, by rules of its own. Prove the test fails on the old planner, and make it demand the precise reason, because a fallback can make "0 misses" pass for the wrong reason. Keep a safety net that does not depend on reading the binding's form. Take the full list, with the reason, for any input no edge can map.
- Why: #6871's planner matched only the literal path `test-support/recorded/<name>`, and its unit fixture named its folder that way. At the reviewed head:
  - 84 of 147 recordings folders selected no replaying spec;
  - a change to `neutralize-dotenv.ts` (the unit setupFiles) selected 2 of 411 specs, and `apps/api/package.json` selected 0;
  - a change to `scripts/staging-coupon-qa-mongo.cjs` selected 0.

  The fix's own pre-push review then found forms the first fix still dropped when another spec named the same folder: a typed arrow helper, an alias, a shadowed parameter, and `path.join('../test-support/recorded', '<name>')`. A later version that mapped folders made `apps/api/` a node, so every change selected 105 specs through `src/media/local-object-storage.ts`, until anchors were left out. Leaving them out then dropped `join(REPO_ROOT, 'docs', 'x.json')` after `const REPO_ROOT = join(__dirname, '..', '..', '..', '..')`, until the planner followed such names.
- Source: #6871 (#6768 item 1 step (a), fix round 1), 21 Nov 2026
