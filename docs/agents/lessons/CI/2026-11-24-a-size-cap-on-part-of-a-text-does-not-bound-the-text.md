# A size cap on part of a text does not bound the text

- Lesson: Before stating what one call can cost, cap the whole text that is sent, in bytes, and refuse over the cap. A cap that counts only one part (here the hunks of a diff) leaves the rest unbounded.
- Why: The reviewer capped the diff text at 400 KB, but the cap counted hunks only. The header lines are written from the paths of up to 100 files, and no cap counted them, so the size of the user message had no number and neither had the worst case of a call. A cap on the whole message closed it (`NO VERDICT (incomplete: message size)`): 380 KB for a review on Opus and 156 KB for one on Sonnet since review round 1.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 3, decision 3)
