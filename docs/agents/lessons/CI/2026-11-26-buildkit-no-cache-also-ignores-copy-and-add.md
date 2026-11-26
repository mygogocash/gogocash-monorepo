# BuildKit no-cache also ignores COPY and ADD

- Lesson: Under `--no-cache`, BuildKit v0.35.1's Dockerfile frontend marks `RUN`, `COPY` and `ADD` as ignore-cache. Search every non-test file in that package before saying where the option takes effect. An earlier note that said `RUN` only is out of date.
- Why: #7031's second delta re-check read the v0.35.1 frontend and found COPY and ADD marked the same way as RUN.
- Source: #7031 (`notes/reviews/7031-fd80e72-delta2.md`)
