# A hotfix update starts from the store branch that has the review fix

- Lesson: A hotfix update based on the previous update commit would have dropped the store review fix from phones that already had it.
- Why: Start from the store branch that contains the review fix. If `EXPO_PUBLIC_ENABLE_REWARDED_ADS` in the production EAS environment is `0`, that update also turns off the iOS launch ATT ask.
- Source: #5122
