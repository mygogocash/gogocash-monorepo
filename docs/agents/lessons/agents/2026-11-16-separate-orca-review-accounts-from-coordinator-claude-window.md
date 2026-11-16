# Run Claude reviews on separate Orca accounts to protect the coordinator's 5-hour window

- Lesson: Run Claude reviews on separate review accounts through Orca rather than the coordinator's or another machine's login; select the account, launch, and verify the session log's profile id before switching accounts again.
- Why: The coordinator and every Claude delegate on the same login share one 5-hour rate window, which ran out around 17:27 on 16 Nov and stalled the coordinator for about 40 minutes.
- Source: 16 Nov (the founder's rule, recorded on #6338)
