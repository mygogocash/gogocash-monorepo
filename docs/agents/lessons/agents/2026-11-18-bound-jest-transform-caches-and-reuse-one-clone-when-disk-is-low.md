# Give each review clone its own Jest cache or --no-cache, and reuse one clone when disk is low

- Lesson: Run `df -k /System/Volumes/Data` before a review's sweeps or `node_modules` copies, pass `--cacheDirectory` under the clone's folder (and delete it at the end) or `--no-cache`, remove finished copy-on-write clones at once, and with under 5 GiB free reuse a single clone in turn across jobs; prune `$TMPDIR/jest_dx` only when `/tmp/gogocash-heavy/*/owner` is empty.
- Why: Every clone path opens a new Jest transform-cache namespace under `$TMPDIR/jest_dx` (1,990 namespaces, ~43 GiB by morning on 18 Nov) and a `cp -c -R` of `node_modules` still costs 260 MB to 0.8 GiB of APFS metadata and diverges on writes, driving free space on the coordinator's machine down to 132–228 MiB and failing live runs with `ENOSPC`.
- Source: #6780 ([6780-057fb82]), #6783 ([6783-5d68e69], coordinator inbox 18 Nov 2026), #6784 ([6784-963d5eb]), #6785 ([6785-5c3cc59])
