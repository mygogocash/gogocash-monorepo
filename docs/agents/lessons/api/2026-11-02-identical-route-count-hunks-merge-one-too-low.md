# Identical route-count hunks merge one too low

- Lesson: After merging main into a route branch, set each count to main's count plus the branch's own additions and run api-route-inventory. Only a comment block conflicts.
- Why: On 2 Nov 2026 identical total: 690 to total: 691 hunks from two route PRs merged with no conflict and stayed one too low. #4906 against #4364 should have been 692. #4908 against #4880, then #4906, went 692 then 693.
- Source: #4906
