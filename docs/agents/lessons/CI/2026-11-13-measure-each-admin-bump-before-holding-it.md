# Measure each admin dependency bump against the perf budget before holding it

- Lesson: When a dependency group turns `Perf budgets · admin` red, build the admin locally with the job's env from `.depot/workflows/perf-budgets.yml` (`npm run build:standalone -w gogocash-admin`, about 20 s), read exact gzip bytes from `measureAdmin` in `scripts/perf-budgets.mjs`, add one bump at a time, and hold only the bumps that move the median or heaviest page.
- Why: On #6188, axios 1.21.0 alone added 2,458 B to every admin page, while swiper (CSS only, never imported) and react-apexcharts (loaded through `next/dynamic`) moved 0 B and next 16.4.5 took 21 B off the median. #6158 had held all four, and a local build reads about 1 KB lighter than CI, so compare deltas, not totals.
- Source: #6188
