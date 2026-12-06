# Exclude all builder logins when allocating review

- Lesson: When selecting a reviewer login, exclude the merge login and every login recorded for a build attempt on the same part.
- Why: The #7270 and #7280 verdicts identified the review seat as both a prior build seat and the merge train's login.
- Source: #7270, #7280
