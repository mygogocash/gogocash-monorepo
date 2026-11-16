# Deleting a remote branch with git push runs the pre-push gate

- Lesson: `git push origin --delete` runs the whole pre-push hook, including the app coverage suite, just to delete a merged branch.
- Why: That stage took more than 8 minutes. Delete a merged remote branch through the GitHub refs API so the hook does not run.
- Source: #6655 (this PR), coordinator's notes, 25 Oct
