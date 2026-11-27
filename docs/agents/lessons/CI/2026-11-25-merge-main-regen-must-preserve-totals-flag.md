# Regenerate generated pages with --totals when the branch uses totals-only mode

- Lesson: When an update round regenerates a generated page (such as `docs/migration/tx-sites.md`), pass `--totals` in `bin/merge-main-regen` whenever the branch's page uses the `--totals` form rather than regenerating in `main`'s non-totals layout.
- Why: `bin/merge-main-regen` took `main`'s `tx-sites.md` and regenerated it without `--totals`, so `#6979`'s totals-only page lost its `--totals` form and its audit spec failed (1 of 529).
- Source: #6979 (update round, `notes/lessons-inbox.md`)
