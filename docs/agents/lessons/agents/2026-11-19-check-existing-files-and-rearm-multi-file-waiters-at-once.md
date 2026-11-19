# Check expected files before arming a waiter and re-arm remaining paths at once

- Lesson: Before arming a file waiter (`wait-any.sh`), `ls` every expected file and report pre-existing ones at start; whenever a multi-file waiter fires on the first file, re-arm it immediately with every remaining expected path before acting, or use one waiter per expected result.
- Why: A waiter watching only new arrivals missed `#6794` and `#6793` results that landed beforehand for 90 minutes, and after `#6462` Part 6 fired a multi-file waiter, `#6401` Part 11 and `#6466` Part 4 sat unseen until re-armed for all remaining paths.
- Source: #6793, #6794, #6401, #6462, #6466, coordinator notes, 18 Nov 2026
