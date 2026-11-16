# Risk-tier matchGlob is case-sensitive

- Lesson: `scripts/risk-tier.mjs` `matchGlob` is case-sensitive, so a pattern like `**/*referral*` does not match `MemberReferralsPage.tsx` and `--founder-locked` still prints ok.
- Why: A locked path can pass the printed check while the file is in the diff. Check locked paths by hand, case-insensitively.
- Source: #5710
