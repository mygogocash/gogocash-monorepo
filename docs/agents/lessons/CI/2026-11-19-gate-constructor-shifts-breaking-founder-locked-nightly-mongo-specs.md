# Gate PRs whose constructor changes break skipped founder-locked nightly MongoDB specs

- Lesson: When a PR changes constructor arguments and breaks a founder-locked `*.mongo.spec.ts` that CI skips (while `founder-lock` passes because the locked file was untouched), ship the founder-approved patch with it or record the patch as an explicit merge gate in the ledger.
- Why: At `#6798` head `06b78362dc`, CI and `founder-lock` stayed green while `withdraw/partner-pull-takeover.mongo.spec.ts` failed 27/27 and would break `.depot/workflows/mongo-recorded-nightly.yml` on `main`.
- Source: #6798 (6798-06b7836-firstpass, 6798-06b7836). See also [a-founder-locked-spec-builds-conversion-ingest-by-position](../testing/2026-11-18-a-founder-locked-spec-builds-conversion-ingest-by-position.md).
