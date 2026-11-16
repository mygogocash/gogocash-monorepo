# A merge during a promote wait restarts the wait

- Lesson: While a production promote waits on preview, do not merge to main. After promote.yml is dispatched, a merge to main is safe.
- Why: images.yml requires the lane SHA to equal origin/<source> (preview SHA must exactly match origin/main), so a merge on 12 Nov 2026 restarted the wait for #6237.
- Source: #6237
