# A repo .coderabbit.yaml replaces the dashboard, so repeat drafts on

- Lesson: When you add or edit `.coderabbit.yaml`, repeat every dashboard setting we rely on in it, above all `reviews.auto_review.drafts: true`, because CodeRabbit then reads the file instead of the dashboard for this repo. Check which file a PR used on the walkthrough's "Run configuration" line.
- Why: Agents open every PR as a draft. Without `drafts: true` in the file, CodeRabbit stops reviewing them silently and the pipeline loses one of its two bot reviewers.
- Source: #7342
