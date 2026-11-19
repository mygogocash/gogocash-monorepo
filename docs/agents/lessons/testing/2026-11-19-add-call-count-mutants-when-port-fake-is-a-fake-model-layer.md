# Add call-count mutants when a port fake is a fake model layer under the real adapter

- Lesson: When a port fake wraps a fake model layer under the real adapter (such as `referral-digests`), mutate the adapter once expecting both contract files to fail, and separately add call-count mutants (e.g., per-row reads or dropped `Promise.all` reads) pinned by services-over-fake or command-counting specs.
- Why: Treating the fake as a second adapter either duplicates work or misses call-count regressions that contracts cannot observe.
- Source: #6796 (6796-3b0e751-firstpass)
