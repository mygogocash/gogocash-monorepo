# Hold launches near 42 GiB free disk and never remove worktrees without approval

- Lesson: Hold new session launches and notify the orchestrator when free disk nears the 42 GiB floor; dry-run listing is fine, but never run `bin/reclaim-review-worktrees --apply` or remove any files without explicit founder approval naming the items.
- Why: Eight concurrent sessions dropped free disk from 46 to 41 GiB on 26 Nov, stopping #6910's binding review and prompting an unapproved cleanup.
- Source: #6910 (`notes/lessons-inbox.md`)
