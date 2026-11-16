# Run Claude reviews on separate Orca accounts to protect the coordinator's 5-hour window

- Lesson: Run at most one Claude review at a time on the coordinator's window, and keep about 5% of it in reserve. Use Sonnet for privacy and sign-in reviews, give money PRs a Gemini first pass, and run Claude reviews on Orca's separate review accounts, never on the coordinator's or another machine's login.
- Why: The coordinator and every Claude delegate on the same login share one 5-hour window. On 16 Nov it ran out at about 17:27 with four big reviews running at once, and all work stopped for about 40 minutes.
- Source: 16 Nov (the founder's rule, recorded on #6338)
