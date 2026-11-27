# Prove regenerated-count PRs by fresh regeneration, not the cheaper merge check

- Lesson: When an update round regenerates `docs/migration` totals or counts, verify the new count files with a fresh regeneration or byte compare rather than relying on the cheaper merge check alone.
- Why: The cheaper merge check excludes `docs/migration`, so for a PR whose own changes are all generated counts it compares nothing and still passes.
- Source: #7069 (`notes/lessons-inbox.md`)
