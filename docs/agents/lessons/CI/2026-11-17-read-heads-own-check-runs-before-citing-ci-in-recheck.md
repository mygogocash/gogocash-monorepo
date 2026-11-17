# Read the head commit's own check runs before citing CI in a re-check

- Lesson: In a fix-round re-check, read the head SHA's own check runs (`gh api repos/<owner>/<repo>/commits/<sha>/check-runs`) before citing CI results.
- Why: On `#6603` round 3, commit `43325fb44a` had zero check runs and zero statuses 11 hours after push, while an earlier commit (`e285d50f19`) had 28 checks.
- Source: #6603 round 3
