# Set step mode after the seed helper runs and confirm the recording shows that branch

- Lesson: In a recorded step, set test modes (such as an empty feed or absent dependency) after the seed helper runs, and inspect the recording to confirm the intended path ran.
- Why: In #6907, steps 21 and 23 ("empty guard") recorded a full feed because `seedSyncBaseline()` overwrote `partnerMode` back to `'shopeextra'` after the step set `'empty-shops'`.
- Source: #6907 (6907-0546433.md), 23 Nov 2026
