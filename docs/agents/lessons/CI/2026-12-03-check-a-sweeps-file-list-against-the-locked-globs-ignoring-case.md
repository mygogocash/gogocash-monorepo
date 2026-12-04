# Check a sweep's file list against the locked globs, ignoring case

- Lesson: Before a sweep commits edits across many files (lint comments, renames), match its whole file list against every `founderLocked` or high-tier glob in `scripts/risk-tier.config.json` with case ignored: lowercase the glob and the path, and call `matchGlob` from `scripts/risk-tier.mjs`. When a lint finding is in a locked file, put the exception in the lint config's `overrides` and leave the file unedited.
- Why: #7446 added a purity disable comment to `apps/admin/src/redesign/member/MemberReferralsPage.tsx` while `node scripts/risk-tier.mjs` printed "Founder-locked path hit: no". `matchGlob` is case-sensitive, so `**/*referral*` misses `Referrals` (lesson 2026-11-11, #5710). CodeRabbit's pre-merge check caught it, and the fix moved the file into the `react/purity` override in `apps/admin/.oxlintrc.json`.
- Source: #7446
