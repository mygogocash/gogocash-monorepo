# Results

## The two runs (15 Nov 2026)

Run from a developer Mac (the Mac Studio, Node v26.13.0, `pg` 8.23.1) against the throwaway project `gogocash-spike` (`summer-wildflower-08153938`, AWS `ap-southeast-1`, PostgreSQL 18.7), branch `production`, the one read-write compute `ep-broad-frost-a1bjfgbw` (0.25 to 8 CU). One run on the pooled connection string, then one on the direct one, never at the same time. Each run: `./run.sh <label>` (see README.md).

| Run    | Writer ran (UTC)     | Accepted restarts (UTC) | Keys acknowledged | Transactions per second |
| ------ | -------------------- | ----------------------- | ----------------: | ----------------------: |
| pooled | 00:57:34 to 01:32:41 | 00:58:14 to 01:32:34    |            15,352 |                    7.29 |
| direct | 01:32:42 to 02:04:28 | 01:33:18 to 02:04:21    |            13,805 |                    7.24 |

A transaction is four round trips (`BEGIN`, `INSERT`, `UPDATE`, `COMMIT`); the median gap between two commits was 128 ms (pooled) and 133 ms (direct), so about 30 ms per round trip from the Mac to Singapore.

## Pass lines

| Pass line (Plan on #6342)                                | pooled                                                    | direct                                             |
| -------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------- |
| 1. The API answered 50 restarts during the write loop    | **pass**: 50 of 50 accepted, 50 requests                  | **pass**: 50 of 50 accepted, 50 requests           |
| 2a. Zero duplicate keys                                  | **pass**: 0 (UNIQUE constraint present)                   | **pass**: 0 (UNIQUE constraint present)            |
| 2b. Zero acknowledged keys missing                       | **pass**: 0 of 15,352; 0 rows not acknowledged            | **pass**: 0 of 13,805; 0 rows not acknowledged     |
| 2c. The total equals the row count (and the sum)         | **pass**: 15,352 = 15,352; 751,325 = 751,325              | **pass**: 13,805 = 13,805; 675,422 = 675,422       |
| Every failed transaction retried with the same key       | **pass**: keys contiguous, writer never gave up           | **pass**: keys contiguous, writer never gave up    |
| 3. Reconnect p95 under 10 s (proposed), maximum reported | **pass**: p50 916 ms, p95 1,433 ms, max 1,453 ms          | **pass**: p50 927 ms, p95 1,410 ms, max 1,481 ms   |
| 3. Write pause per restart (same limit)                  | **pass**: p50 1,004 ms, p95 1,996 ms, max 3,375 ms        | **pass**: p50 1,029 ms, p95 1,632 ms, max 2,221 ms |
| 4. No key and no connection string printed               | **pass**: logs and run files hold labels and numbers only | **pass**: same                                     |
| 5. A guard refuses the `gogocash` project id             | **pass**: unit tests, all three scripts                   | **pass**: same                                     |

Both checkers printed `"verdict","result":"pass"` and exited 0.

After a review the checker gained one more line, `exercised` (at least one key acknowledged, and at least one outage per accepted restart), and a measure with no samples now fails instead of passing. The runs were not repeated for it; read from their run files, both meet it: pooled 15,352 keys and 50 outages for 50 restarts, direct 13,805 keys and 50 outages for 50 restarts.

## What a restart did

| Measure                                                 | pooled                                         | direct                                                 |
| ------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------ |
| Restart requests, status codes                          | 50, all 200 (no 423)                           | 50, all 200 (no 423)                                   |
| Wait for the compute to be ready before a call          | p50 511 ms, max 1,023 ms (one poll each)       | p50 520 ms, max 1,066 ms (one poll each)               |
| Operations one restart started                          | 6, every time                                  | 6, every time                                          |
| Those operations all ended, after the call              | p50 6.8 s, p95 8.1 s, max 8.2 s; all succeeded | p50 7.0 s, p95 8.2 s, max 8.4 s; all succeeded         |
| From the call to the writer's first error               | p50 2.8 s, p95 4.1 s, max 9.2 s (see below)    | p50 2.8 s, p95 4.9 s, max 5.0 s                        |
| Outages (one per restart, none elsewhere)               | 50                                             | 50                                                     |
| Failed attempts per outage                              | 1 each                                         | 1 each                                                 |
| Error seen first                                        | `connection_terminated` 49, `query_timeout` 1  | `57P01` (admin shutdown) 46, `connection_terminated` 4 |
| Statement in flight at the error                        | BEGIN 10, INSERT 16, UPDATE 12, COMMIT 12      | BEGIN 10, INSERT 12, UPDATE 14, COMMIT 14              |
| COMMIT outcome unknown, then the retry found the row    | 0 of 12                                        | **4 of 14**                                            |
| COMMIT outcome unknown, then the retry inserted the row | 12 of 12                                       | 10 of 14                                               |
| Restarts with a write pause of 1 s or more              | 28 of 50                                       | 32 of 50                                               |
| Longest gap between two commits in the whole run        | 43,934 ms (the Mac slept, see below)           | 2,221 ms                                               |

The six operations of every restart, in Neon's operation list: `start_compute` (finished), `prewarm_replica`, `suspend_compute`, `promote_replica`, a second `start_compute` (skipped) and a second `suspend_compute`. So a restart through this API starts a new compute, prewarms it, suspends the old one and promotes the new one, rather than stopping and starting one compute. The connections drop about 3 seconds after the call, and a new connection works about 1 second later.

**The unknown COMMIT, on the direct run.** Four times the connection dropped while `COMMIT` was in flight and the commit had in fact landed. The retry's `INSERT ... ON CONFLICT (key) DO NOTHING` found the row, did not raise the total, and the key was acknowledged once. The totals match, so none of the four was applied twice. This is the case a retried money write must survive (money-write rule, section 5), and here it happened for real, not only in the unit tests. On the pooled run all twelve unknown commits had not landed.

**Errors differ by endpoint.** On the direct endpoint the server said why (`57P01`, "terminating connection due to administrator command"). Through the pooler the connection just closed (`connection_terminated`). A retry rule must treat both as retryable.

## The 44-second gap in the pooled run

At 01:01:37 UTC the writer's commits stopped for 43.9 seconds. The Mac itself went to sleep: its power log shows "Entering Sleep state due to 'Idle Sleep'" at 08:01:35 Bangkok time (01:01:35 UTC), for 32 seconds, and a wake at 08:02:07. In the same window the restarter's timer fired 21.8 seconds late, and Neon lists no operation between the restarts at 01:00:50 and 01:02:12. So the gap was the test machine, not Neon. The writer came back to a stale connection, its `UPDATE` hit the 15-second query timeout at 01:02:21, and it reconnected in 410 ms and committed the same key once.

Restart 6 (01:02:12) fell in that window, so its numbers (9.2 s from the call to the first error, the 410 ms reconnect) are not a clean measure. Its write pause is recorded as 0: the 43.9 s gap began 34.4 s before its call, outside the pause window (1 s before to 20 s after the call). Counting that gap as restart 6's pause gives a pooled write pause of p50 1,010 ms, p95 2,350 ms and max 43,934 ms, still under 10 s on p95. Without restart 6 the pooled reconnect is p50 916 ms, p95 1,433 ms, max 1,453 ms and the write pause p50 1,010 ms, p95 1,996 ms, max 3,375 ms: the same p95 and maximum as recorded. The integrity lines are not affected; the stale connection was one more fault the writer handled. The direct run was made with `caffeinate -is` holding the Mac awake from about 01:35 UTC, and the power log shows no sleep during it. `run.sh` now holds a Mac awake for the whole run.

## What this does not show

- **Reconnect from Railway.** The client was a Mac about 30 ms from Singapore, so each reconnect paid a TCP, TLS and SCRAM handshake at that distance. From Railway (3.7 ms, S0.2a) the reconnect should be shorter, but that was not measured.
- **The API's own driver and pool.** The writer is one `pg` client with its own retry. How the API's pool, its timeouts and its error mapping behave across a restart is for the data-access layer.
- **Restarts Neon starts itself.** Only the restart API was tested. A suspend for scale to zero, a compute update, a platform maintenance or a failure may behave differently; a cold start after scale to zero is S0.2b.
- **Load.** One writer at about 7 transactions per second, on 0.25 to 8 CU.
- **Long transactions.** Each transaction here was four short statements. A longer one gives a restart a wider window to land in.
