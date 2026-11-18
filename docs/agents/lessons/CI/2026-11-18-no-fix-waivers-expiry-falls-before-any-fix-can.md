# A no-fix waiver's expiry falls before any fix can clear min-release-age=7 unless the fix ships at least 7 days before it

- Lesson: A no-fix waiver's expiry falls before any fix can clear min-release-age=7 unless the fix ships at least 7 days before it, so schedule the re-derivation a day before expired_at.
- Why: #6781 expires 2026-11-25T00:00Z with no picomatch fix published on 2026-11-18, so trivy-fs and Images go red again then unless renewed.
- Source: #6781 ([6781-f65abc6])
