# Retarget stacked pull requests before deleting a merged branch

- Lesson: Before deleting a merged pull request's branch, retarget every open pull request based on that branch onto the merged pull request's base. Deleting the branch closes those pull requests, and a closed pull request cannot be reopened until its base branch exists again.
- Why: #7008's merge closed #7018, the enable pull request stacked on `ci/ci-reviewer-v2`. The branch had to be recreated, #7018 reopened, then retargeted to main.
- Source: #7008, #7018 (`notes/lessons-inbox.md`)
